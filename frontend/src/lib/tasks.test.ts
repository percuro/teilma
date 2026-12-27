import { describe, expect, it } from 'vitest';
import { DEFAULT_RULE } from './recurrence';
import { task } from '../test/tasks';
import { assigneeNow, byDue, currentTurn, initials, listSection, matches, onDay, presenceOf, tickLocally, upgradeBoard } from './tasks';

// Tuesday, 1 December 2026
const TODAY = '2026-12-01';
const ALEX = 1;
const SAM = 2;
const EMMA = 3;

const everyone = new Set([ALEX, SAM, EMMA]);
const here = presenceOf(TODAY, everyone);
const inTurns = task({ assign_mode: 'rotation', rotation: [ALEX, SAM, EMMA], assignee_id: ALEX });

describe('whose turn it is', () => {
  it('skips members who left', () => {
    const turn = currentTurn({ ...inTurns, rotation_pos: 1 }, new Set([ALEX, EMMA]));
    expect(turn).toEqual({ index: 2, userId: EMMA });
    expect(currentTurn(inTurns, new Set())).toBeNull();
  });

  it('is nobody in particular for a person who left', () => {
    expect(assigneeNow(task({ assign_mode: 'person', assignee_id: SAM }), presenceOf(TODAY, new Set([ALEX])))).toBeNull();
  });
});

describe('ticking off on the device', () => {
  it('moves a fixed series on and counts up the version', () => {
    const after = tickLocally(task(), { kind: 'done', on: TODAY, doneBy: null }, here, ALEX);
    expect([after.due_on, after.last_done_on, after.status, after.version]).toEqual(['2026-12-08', TODAY, 'later', 5]);
  });

  it('passes the turn on when whose turn it was gets the credit', () => {
    expect(tickLocally(inTurns, { kind: 'done', on: TODAY, doneBy: null }, here, SAM).assignee_id).toBe(SAM);
  });

  it('leaves the turn when someone else does it for themselves', () => {
    expect(tickLocally(inTurns, { kind: 'done', on: TODAY, doneBy: SAM }, here, SAM).assignee_id).toBe(ALEX);
  });

  it('passes the turn on when a parent ticks it off for the child whose turn it is', () => {
    const emmas = { ...inTurns, rotation_pos: 2, assignee_id: EMMA };
    expect(tickLocally(emmas, { kind: 'done', on: TODAY, doneBy: null }, here, ALEX).assignee_id).toBe(ALEX);
  });

  it('skipping moves the date on, not the turn', () => {
    const after = tickLocally(inTurns, { kind: 'skip', on: TODAY, doneBy: null }, here, ALEX);
    expect([after.due_on, after.assignee_id, after.last_done_on]).toEqual(['2026-12-08', ALEX, null]);
  });

  it('closes a one-off task', () => {
    const once = task({ rule: DEFAULT_RULE, series_due: null, due_on: null, status: 'someday' });
    expect(tickLocally(once, { kind: 'done', on: TODAY, doneBy: null }, here, ALEX).status).toBe('closed');
  });
});

describe('pauses and absences on the device', () => {
  // The household is away from Wednesday to Sunday
  const holiday = presenceOf(TODAY, everyone, [{ user_id: null, from_on: '2026-12-02', to_on: '2026-12-06' }]);
  const thursdays = task({ anchor_on: '2026-11-05', series_due: '2026-12-03', due_on: '2026-12-03', status: 'soon' });

  it('shows a date in the holiday on the first one after it, and keeps what the server keeps', () => {
    const shown = onDay(thursdays, holiday);
    expect([shown.due_on, shown.stored_due_on, shown.status, shown.rest]).toEqual(['2026-12-10', '2026-12-03', 'later', null]);
  });

  it('pauses what the holiday holds back, while it lasts', () => {
    const during = onDay(thursdays, { ...holiday, today: '2026-12-04' });
    expect([during.status, during.overdue_days, during.rest]).toEqual(['paused', 0, { back_on: '2026-12-07', why: 'household' }]);
  });

  it('a tick before leaving counts for the date in the holiday', () => {
    const after = tickLocally(thursdays, { kind: 'done', on: TODAY, doneBy: null }, holiday, ALEX);
    expect([after.stored_due_on, after.due_on]).toEqual(['2026-12-10', '2026-12-10']);
  });

  it('a tick after the holiday, a little early, counts for the moved date', () => {
    const back = { ...holiday, today: '2026-12-08' };
    const after = tickLocally(onDay(thursdays, back), { kind: 'done', on: '2026-12-08', doneBy: null }, back, ALEX);
    expect([after.stored_due_on, after.due_on]).toEqual(['2026-12-17', '2026-12-17']);
  });

  it('passes over who is away on the day the task is due, and they lose that turn', () => {
    const alexAway = presenceOf(TODAY, everyone, [{ user_id: ALEX, from_on: TODAY, to_on: TODAY }]);
    const shown = onDay(inTurns, alexAway);
    expect([shown.assignee_id, shown.rotation_pos]).toEqual([SAM, 0]);
    const after = tickLocally(shown, { kind: 'done', on: TODAY, doneBy: null }, alexAway, SAM);
    expect([after.rotation_pos, after.assignee_id]).toEqual([2, EMMA]);
  });

  it('a paused task is not overdue, and goes on by itself', () => {
    const lawn = task({ due_on: '2026-11-24', series_due: '2026-11-24', resume_on: '2026-12-15', status: 'overdue' });
    const paused = onDay(lawn, here);
    expect([paused.status, paused.due_on, paused.missed, paused.rest?.why]).toEqual(['paused', '2026-12-15', 0, 'task']);
    const later = onDay(lawn, presenceOf('2026-12-15', everyone));
    expect([later.status, later.due_on, later.rest]).toEqual(['today', '2026-12-15', null]);
  });

  it('reads a board kept by a version before pauses', () => {
    const old: Record<string, unknown> = { ...task() };
    for (const field of ['stored_series_due', 'stored_due_on', 'resume_on', 'rest']) delete old[field];
    const board = upgradeBoard({ today: TODAY, lists: [], tasks: [old as never], recent: [] } as never);
    expect(board.absences).toEqual([]);
    expect([board.tasks[0].stored_due_on, board.tasks[0].stored_series_due, board.tasks[0].resume_on, board.tasks[0].rest]).toEqual(['2026-12-01', '2026-12-01', null, null]);
    const after = tickLocally(board.tasks[0], { kind: 'done', on: TODAY, doneBy: null }, here, ALEX);
    expect(after.due_on).toBe('2026-12-08');
    const current = upgradeBoard(board);
    expect(current).toBe(board);
  });
});

describe('where a task stands', () => {
  it('follows the day the device has', () => {
    const shown = onDay(task({ due_on: '2026-11-29', series_due: '2026-11-29' }), here);
    expect([shown.status, shown.overdue_days]).toEqual(['overdue', 2]);
    const same = task();
    expect(onDay(same, here)).toBe(same);
  });

  it('sorts overdue first, some day and done last', () => {
    const tasks = [
      task({ id: 1, status: 'closed', due_on: '2026-11-30' }),
      task({ id: 2, status: 'someday', due_on: null }),
      task({ id: 3, status: 'soon', due_on: '2026-12-03' }),
      task({ id: 4, status: 'overdue', due_on: '2026-11-20' }),
      task({ id: 5, status: 'today' }),
    ];
    expect(tasks.sort(byDue).map((t) => t.id)).toEqual([4, 5, 3, 2, 1]);
  });
});

it('makes two letters of a name', () => {
  expect([initials('Lena'), initials('Anna Berg'), initials(' émile '), initials('')]).toEqual(['LE', 'AB', 'ÉM', '?']);
});

describe('the parts of a list', () => {
  it('puts overdue, today and soon together as due', () => {
    for (const status of ['overdue', 'today', 'soon'] as const) expect(listSection(task({ status }))).toBe('due');
  });

  it('keeps later, some day and done apart', () => {
    for (const status of ['later', 'someday', 'closed'] as const) expect(listSection(task({ status }))).toBe(status);
  });
});

describe('searching', () => {
  const bins = task({ title: 'Restmüll rausstellen', note: 'Tonne steht im Hof' });

  it('finds words of the title and the note, in any order', () => {
    expect(matches(bins, 'hof rest')).toBe(true);
    expect(matches(bins, 'Tonne')).toBe(true);
    expect(matches(bins, 'Biomüll')).toBe(false);
  });

  it('ignores case and accents', () => {
    expect(matches(bins, 'RESTMULL')).toBe(true);
    expect(matches(task({ title: 'Pflanzen gießen' }), 'giessen')).toBe(true);
  });

  it('finds nothing for an empty search', () => {
    expect(matches(bins, '  ')).toBe(false);
  });
});
