import { useState } from 'react';
import { TaskSheetLazy } from '../components/TaskSheetLazy';
import type { Task } from '../lib/types';
import type { useBoard } from './useBoard';
import type { useTicking } from './useTicking';

/** Opens the sheet of a task from a row: ``open`` for the row, ``sheet`` to place on the page. */
export function useTaskSheet(b: ReturnType<typeof useBoard>, ticking: ReturnType<typeof useTicking>) {
  const [openId, setOpenId] = useState<number | null>(null);
  // From the board, so the sheet follows the task; a task deleted elsewhere closes it
  const task = openId === null ? undefined : b.board?.tasks.find((item) => item.id === openId);
  const sheet = task ? <TaskSheetLazy key={task.id} task={task} b={b} ticking={ticking} onClose={() => setOpenId(null)} /> : null;
  return { open: (opened: Task) => setOpenId(opened.id), sheet };
}
