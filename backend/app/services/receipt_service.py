"""Receipt photos of entries. Every member may attach and delete them, like the entries themselves;
the photos of a deleted entry stay with it, in case it is brought back."""

import io
import zipfile
from collections.abc import Iterator
from pathlib import Path

from fastapi import status
from sqlalchemy import select

from app.config import receipts_enabled
from app.errors import AppError
from app.models.entry import KIND_PAYMENT, Entry
from app.models.receipt import MAX_RECEIPTS_PER_ENTRY, RECEIPT_TYPES, Receipt
from app.services import entry_service, idempotency, receipt_store
from app.services.access import GroupContext
from app.services.audit_service import record
from app.services.limits import check_receipt_space
from app.services.receipt_image import InvalidImage, image_size


def require_enabled() -> None:
    if not receipts_enabled():
        raise AppError(status.HTTP_404_NOT_FOUND, "receipts_off", "Receipt photos are turned off on this instance")


def get_receipt(ctx: GroupContext, receipt_id: int) -> Receipt:
    receipt = ctx.db.scalar(select(Receipt).where(Receipt.id == receipt_id, Receipt.group_id == ctx.group.id))
    if receipt is None:
        raise AppError(status.HTTP_404_NOT_FOUND, "receipt_not_found", "Receipt not found")
    return receipt


def add(
    ctx: GroupContext, entry_id: int, data: bytes, content_type: str, key: str | None = None
) -> tuple[Receipt, bool]:
    """Attach a photo; returns the receipt and whether it was created by an earlier request with ``key``."""
    require_enabled()
    if (earlier := idempotency.previous(ctx, key, "receipt")) is not None:
        return idempotency.load(ctx, earlier, get_receipt), True
    entry = entry_service.get_live(ctx, entry_id)
    if content_type not in RECEIPT_TYPES:
        raise AppError(
            status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            "receipt_type",
            "Send a JPEG or WebP image",
            types=list(RECEIPT_TYPES),
        )
    try:
        width, height = image_size(data, content_type)
    except InvalidImage:
        raise AppError(status.HTTP_422_UNPROCESSABLE_CONTENT, "receipt_invalid", "This is not a usable image") from None
    if len(entry.receipts) >= MAX_RECEIPTS_PER_ENTRY:
        raise AppError(
            status.HTTP_409_CONFLICT,
            "receipt_count",
            f"At most {MAX_RECEIPTS_PER_ENTRY} photos per entry",
            max=MAX_RECEIPTS_PER_ENTRY,
        )
    check_receipt_space(ctx.db, ctx.group.id, len(data))
    file = receipt_store.save(ctx.group.id, data, RECEIPT_TYPES[content_type])
    try:
        receipt = Receipt(
            group_id=ctx.group.id,
            entry_id=entry.id,
            file=file,
            content_type=content_type,
            bytes=len(data),
            width=width,
            height=height,
            created_by=ctx.user.id,
        )
        ctx.db.add(receipt)
        ctx.db.flush()
        record(ctx, "receipt", receipt.id, "create", {"entry": entry.id, "title": entry.title})
        new_id = receipt.id
        receipt_id = idempotency.commit(ctx, key, "receipt", new_id)
    except BaseException:
        ctx.db.rollback()
        receipt_store.remove(ctx.group.id, file)
        raise
    if receipt_id != new_id:
        # The same key arrived twice at the same time and the other request won
        receipt_store.remove(ctx.group.id, file)
        return get_receipt(ctx, receipt_id), True
    return receipt, False


def delete(ctx: GroupContext, receipt_id: int) -> None:
    require_enabled()
    receipt = get_receipt(ctx, receipt_id)
    entry = entry_service.get_live(ctx, receipt.entry_id)
    record(ctx, "receipt", receipt.id, "delete", {"entry": entry.id, "title": entry.title})
    receipt_store.remove_after_commit(ctx.db, [(receipt.group_id, receipt.file)])
    ctx.db.delete(receipt)
    ctx.db.commit()


def file_of(ctx: GroupContext, receipt_id: int) -> tuple[Receipt, Path]:
    require_enabled()
    receipt = get_receipt(ctx, receipt_id)
    path = receipt_store.path_of(receipt.group_id, receipt.file)
    if not path.is_file():
        raise AppError(status.HTTP_404_NOT_FOUND, "receipt_not_found", "Receipt not found")
    return receipt, path


# ---------- Download of all photos ----------


class _Sink(io.RawIOBase):
    """A write-only stream collecting what zipfile writes, handed out chunk by chunk."""

    def __init__(self) -> None:
        self._chunks: list[bytes] = []

    def writable(self) -> bool:
        return True

    def write(self, data) -> int:
        self._chunks.append(bytes(data))
        return len(data)

    def take(self) -> bytes:
        data = b"".join(self._chunks)
        self._chunks.clear()
        return data


def zip_entries(ctx: GroupContext) -> list[tuple[str, Path]]:
    """(name in the archive, file) for every photo of the group, oldest entry first; without the
    photos of deleted entries. Names tell date, category and entry: 2026-11-24_groceries_12_1.jpg."""
    require_enabled()
    rows = ctx.db.execute(
        select(Receipt, Entry.date, Entry.kind, Entry.category)
        .join(Entry, Entry.id == Receipt.entry_id)
        .where(Receipt.group_id == ctx.group.id, Entry.deleted_at.is_(None))
        .order_by(Entry.date, Receipt.entry_id, Receipt.id)
    ).all()
    files: list[tuple[str, Path]] = []
    count: dict[int, int] = {}
    for receipt, day, kind, category in rows:
        number = count[receipt.entry_id] = count.get(receipt.entry_id, 0) + 1
        label = kind if kind == KIND_PAYMENT else category
        extension = RECEIPT_TYPES.get(receipt.content_type, "bin")
        name = f"{day.isoformat()}_{label}_{receipt.entry_id}_{number}.{extension}"
        files.append((name, receipt_store.path_of(receipt.group_id, receipt.file)))
    return files


def zip_stream(files: list[tuple[str, Path]]) -> Iterator[bytes]:
    """A ZIP of the files, written while it is sent (photos are not compressed further)."""
    sink = _Sink()
    with zipfile.ZipFile(sink, "w", compression=zipfile.ZIP_STORED) as archive:
        for name, path in files:
            try:
                source = path.open("rb")
            except OSError:
                continue  # removed in the meantime
            with source, archive.open(name, "w", force_zip64=True) as target:
                while chunk := source.read(256 * 1024):
                    target.write(chunk)
                    yield sink.take()
            yield sink.take()
    yield sink.take()
