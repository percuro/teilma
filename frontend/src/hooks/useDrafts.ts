import { useMemo, useState, useSyncExternalStore } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ApiError, errorText, isNetworkError } from '../lib/api';
import { drafts, sendExpense, type Draft } from '../lib/drafts';
import { newKey } from '../lib/ids';
import { assignDraftPhotos, queuePhotos, syncPhotos } from '../lib/photo-outbox';
import { uploadReceipt } from '../lib/receipts';
import type { ExpenseWrite } from '../lib/types';
import { useT } from '../i18n';
import { refreshGroup, useGroupId } from './useGroupData';
import { useSession } from './useSession';

/** The signed-in person's waiting expenses, optionally of one group (oldest first). */
export function useDrafts(groupId?: number): Draft[] {
  const me = useSession();
  const all = useSyncExternalStore(drafts.subscribe, drafts.all, drafts.all);
  return useMemo(() => all.filter((d) => d.userId === me.id && (groupId === undefined || d.groupId === groupId)), [all, me.id, groupId]);
}

/**
 * sent / draft: the expense went to the server or stays on this device.
 * The others only with photos: the expense was saved, and its photos wait for a connection
 * (photos-waiting), were refused by the server (photos-refused), or could not
 * be kept on this device without a connection (photos-lost).
 */
export type SaveOutcome = 'sent' | 'draft' | 'photos-waiting' | 'photos-refused' | 'photos-lost';

export interface Saved {
  how: SaveOutcome;
  /** Why a photo was refused */
  photoError?: ApiError;
}

/** A photo picked in a form, sent when the expense is saved. */
export interface PendingPhoto {
  /** Idempotency-Key of the photo */
  key: string;
  blob: Blob;
  /** Object URL for the preview */
  url: string;
}

/**
 * Save a new expense: straight to the server, or – without a connection – on this device until
 * there is one. The key stays the same for the life of the form (or is the draft's id), so an
 * attempt that did arrive is never saved twice. Photos go after the expense; without a connection
 * they wait on this device with it.
 */
export function useExpenseSave(draft: Draft | undefined, photos: PendingPhoto[]) {
  const gid = useGroupId();
  const me = useSession();
  const queryClient = useQueryClient();
  const [key] = useState(() => draft?.id ?? newKey());
  return useMutation({
    // Runs offline too (TanStack would pause it): that is exactly when it keeps a draft
    networkMode: 'always',
    mutationFn: async (body: ExpenseWrite): Promise<Saved> => {
      const queue = (entryId: number | null, draftId: string | null) =>
        queuePhotos(photos.map((p) => ({ key: p.key, userId: me.id, groupId: gid, entryId, draftId, blob: p.blob })));
      const keep = async (): Promise<Saved> => {
        drafts.put(me.id, gid, body, key);
        return { how: (await queue(null, key)) ? 'draft' : 'photos-lost' };
      };
      if (navigator.onLine === false) return keep();
      let entryId: number;
      try {
        entryId = (await sendExpense(gid, body, key)).id;
      } catch (error) {
        if (!isNetworkError(error)) throw error;
        return keep();
      }
      if (draft) {
        await assignDraftPhotos(draft.id, entryId);
        drafts.remove(draft.id);
      }
      const saved: Saved = photos.length > 0 ? await sendPhotos(me.id, gid, entryId, photos, () => queue(entryId, null)) : { how: 'sent' };
      await refreshGroup(queryClient, gid);
      return saved;
    },
  });
}

/** The photos of an expense that was just saved. */
async function sendPhotos(userId: number, gid: number, entryId: number, photos: PendingPhoto[], queue: () => Promise<boolean>): Promise<Saved> {
  if (await queue()) {
    const { sent, failed } = await syncPhotos(userId);
    if (failed.length > 0) return { how: 'photos-refused', photoError: failed[0].error };
    return { how: photos.every((p) => sent.some((s) => s.key === p.key)) ? 'sent' : 'photos-waiting' };
  }
  // This device cannot keep photos: send them straight away
  for (const photo of photos) {
    try {
      await uploadReceipt(gid, entryId, photo.blob, photo.key);
    } catch (error) {
      if (!(error instanceof ApiError) || isNetworkError(error)) return { how: 'photos-lost' };
      return { how: 'photos-refused', photoError: error };
    }
  }
  return { how: 'sent' };
}

/** The short message after saving, by how it went. */
export function useSaveMessage() {
  const t = useT();
  return ({ how, photoError }: Saved): string => {
    if (how === 'photos-refused') return t.receipts.refused(errorText(photoError));
    return how === 'sent' ? t.common.saved : t.offline.saved[how];
  };
}
