import { useEffect, useState, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { errorText } from '../lib/api';
import { photosVersion, queuedPhotos, subscribePhotos } from '../lib/photo-outbox';
import { syncAll } from '../lib/sync';
import { useDrafts } from '../hooks/useDrafts';
import { refreshGroup } from '../hooks/useGroupData';
import { useOnline } from '../hooks/useOnline';
import { useSession } from '../hooks/useSession';
import { useT } from '../i18n';
import { useFeedback } from './feedback-context';

const RETRY_MS = 30_000;

/** Sends what waits when the app starts, comes back online or into view, and every 30 s. */
export function OfflineSync() {
  const me = useSession();
  const t = useT();
  const { toast } = useFeedback();
  const queryClient = useQueryClient();
  const drafts = useDrafts();
  const online = useOnline();
  const photos = useWaitingPhotos(me.id);
  const waiting = drafts.some((d) => !d.error) || photos;

  useEffect(() => {
    if (!waiting || !online) return;
    const run = async () => {
      const { sent, refused, refusedPhotos, groups } = await syncAll(me.id);
      groups.forEach((gid) => void refreshGroup(queryClient, gid));
      if (sent > 0) toast(t.offline.sent(sent));
      if (refused.length > 0) toast(t.offline.failed(refused.length));
      if (refusedPhotos.length > 0) toast(t.receipts.refused(errorText(refusedPhotos[0].error)));
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') void run();
    };
    void run();
    const timer = setInterval(() => void run(), RETRY_MS);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [waiting, online, me.id, queryClient, toast, t]);

  return null;
}

/** Photos of this person wait on the device (looked up again whenever the queue changes). */
function useWaitingPhotos(userId: number): boolean {
  const version = useSyncExternalStore(subscribePhotos, photosVersion, photosVersion);
  const [waiting, setWaiting] = useState(false);
  useEffect(() => {
    let active = true;
    void queuedPhotos().then((all) => {
      if (active) setWaiting(all.some((p) => p.userId === userId));
    });
    return () => {
      active = false;
    };
  }, [version, userId]);
  return waiting;
}
