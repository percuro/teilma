/** Sends what waits on this device: first the new expenses, then the photos (which may belong to one of them). */
import type { ApiError } from './api';
import { drafts, sendExpense, type Draft } from './drafts';
import { sendTimeout } from './outbox';
import { assignDraftPhotos, syncPhotos, type QueuedPhoto } from './photo-outbox';

export interface SyncOutcome {
  sent: number;
  refused: Draft[];
  refusedPhotos: { photo: QueuedPhoto; error: ApiError }[];
  /** Groups with something new, or with something the server refused: then they are not what this device thought */
  groups: Set<number>;
}

export async function syncAll(userId: number): Promise<SyncOutcome> {
  const groups = new Set<number>();
  const { sent, failed } = await drafts.sync(
    userId,
    async (draft) => {
      const entry = await sendExpense(draft.groupId, draft.action, draft.id, sendTimeout());
      // Before the draft leaves the queue: photos whose draft is gone are dropped
      await assignDraftPhotos(draft.id, entry.id);
      return entry;
    },
    (draft) => groups.add(draft.groupId),
  );
  const photos = await syncPhotos(userId);
  photos.sent.forEach((photo) => groups.add(photo.groupId));
  failed.forEach((draft) => groups.add(draft.groupId));
  return { sent, refused: failed, refusedPhotos: photos.failed, groups };
}
