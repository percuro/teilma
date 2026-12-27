import { useEffect, useSyncExternalStore } from 'react';
import { useTaskSync } from '../hooks/useBoard';
import { useOnline } from '../hooks/useOnline';
import { useSession } from '../hooks/useSession';
import { allTicks, subscribeTicks } from '../lib/task-outbox';

const RETRY_MS = 20_000;

/**
 * Sends what waits in the queue of ticked tasks when the app starts, comes back online or into
 * view, and every 20 s while something waits. Part of the frame, so the queue empties on any
 * page.
 */
export function OutboxSync() {
  const me = useSession();
  const online = useOnline();
  const sync = useTaskSync();
  const ticks = useSyncExternalStore(subscribeTicks, allTicks, allTicks);
  const waiting = ticks.some((q) => q.userId === me.id && !q.error);

  useEffect(() => {
    if (!waiting || !online) return;
    const run = () => void sync();
    const onVisible = () => {
      if (document.visibilityState === 'visible') run();
    };
    run();
    const timer = setInterval(run, RETRY_MS);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [waiting, online, sync]);

  return null;
}
