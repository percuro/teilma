import { lazy, Suspense, type ComponentProps } from 'react';
import { loadChunk } from '../app/lazy';

// Only needed after a tap on a task: its own chunk, which the service worker keeps for offline use
const Loaded = lazy(() => loadChunk(() => import('./TaskSheet')).then((m) => ({ default: m.TaskSheet })));

/** The sheet of a task, loaded on the first tap. */
export function TaskSheetLazy(props: ComponentProps<typeof Loaded>) {
  return (
    <Suspense fallback={null}>
      <Loaded {...props} />
    </Suspense>
  );
}
