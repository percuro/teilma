import { describe, expect, it } from 'vitest';
import { task } from '../test/tasks';
import { DEFAULT_RULE } from './recurrence';
import { copyDraft, createBody, draftOf, freshDraft, missing, nextDates, nextInTurn, restarts, ruleOf, updateBody } from './task-draft';

const TODAY = '2026-12-01';

describe('a new task', () => {
  it('is a one-off task for some day, for anyone', () => {
    const draft = { ...freshDraft(TODAY, 3), title: ' Fenster putzen ' };
    expect(createBody(draft)).toEqual({ list_id: 3, title: 'Fenster putzen', note: null, rule: DEFAULT_RULE, due_on: null, assign_mode: 'open' });
  });

  it('repeats on the weekday it is made on, from today', () => {
    const draft = { ...freshDraft(TODAY, 3), title: 'Müll', freq: 'week' as const };
    expect(createBody(draft)).toMatchObject({ rule: { freq: 'week', weekdays: 0b10 }, anchor_on: TODAY });
    expect(nextDates(draft, null)).toEqual(['2026-12-01', '2026-12-08', '2026-12-15']);
  });

  it('counted from when it is done, only the interval goes', () => {
    const draft = { ...freshDraft(TODAY, 3), freq: 'month' as const, interval: 3, base: 'floating' as const, monthMode: 'nth' as const };
    expect(ruleOf(draft)).toEqual({ ...DEFAULT_RULE, freq: 'month', interval: 3, base: 'floating' });
  });

  it('on the last Friday of the month, or a day in a month of the year', () => {
    const monthly = { ...freshDraft(TODAY, 3), freq: 'month' as const, monthMode: 'nth' as const, nth: -1, nthWeekday: 4 };
    expect(ruleOf(monthly)).toMatchObject({ nth: -1, nth_weekday: 4, month_day: null, month: null });
    const yearly = { ...freshDraft(TODAY, 3), freq: 'year' as const, monthDay: 29, month: 2 };
    expect(ruleOf(yearly)).toMatchObject({ month_day: 29, month: 2 });
  });

  it('says what is missing', () => {
    expect(missing({ ...freshDraft(TODAY, 3), assignMode: 'person' })).toBe('assignee_required');
    expect(missing({ ...freshDraft(TODAY, 3), assignMode: 'rotation' })).toBe('rotation_empty');
  });
});

describe('changing a task', () => {
  const weekly = task({ anchor_on: '2026-11-03', rule: { ...DEFAULT_RULE, freq: 'week' } });

  it('sends only what changed: a new title keeps the series', () => {
    const draft = { ...draftOf(weekly, TODAY), title: 'Bad und WC putzen' };
    expect(restarts(draft, weekly)).toBe(false);
    expect(updateBody(draft, weekly)).toEqual({ version: 4, title: 'Bad und WC putzen' });
    expect(nextDates(draft, weekly)).toEqual(['2026-12-01', '2026-12-08', '2026-12-15']);
  });

  it('a new rule starts again from today, not from the day the task was made', () => {
    const draft = { ...draftOf(weekly, TODAY), weekdays: 0b1000 };
    expect(updateBody(draft, weekly)).toEqual({ version: 4, rule: { ...DEFAULT_RULE, freq: 'week', weekdays: 0b1000 }, anchor_on: TODAY });
    expect(nextDates(draft, weekly)[0]).toBe('2026-12-03');
  });

  it('a one-off task for some day', () => {
    const once = task({ rule: DEFAULT_RULE, series_due: '2026-12-04', due_on: '2026-12-04' });
    expect(updateBody({ ...draftOf(once, TODAY), dueOn: '' }, once)).toEqual({ version: 4, clear_due_on: true });
  });

  it('a new order in turns keeps whose turn it is', () => {
    const turns = task({ assign_mode: 'rotation', rotation: [1, 2, 3], rotation_pos: 1, assignee_id: 2 });
    const draft = { ...draftOf(turns, TODAY), rotation: [3, 2, 1] };
    expect(nextInTurn(draft, turns, new Set([1, 2, 3]))).toBe(2);
    expect(updateBody(draft, turns)).toEqual({ version: 4, assign_mode: 'rotation', rotation: [3, 2, 1] });
    const next = { ...draft, nextUserId: 3 };
    expect(updateBody(next, turns)).toMatchObject({ next_user_id: 3 });
  });
});

describe('a copy of a task', () => {
  it('keeps the rule, the people and the note, and starts from today', () => {
    const source = task({ title: 'Bad putzen', note: 'Mittel unter der Spüle', assign_mode: 'rotation', rotation: [1, 2], assignee_id: 1, list_id: 7 });
    const body = createBody(copyDraft(source, TODAY, 7));
    expect(body).toMatchObject({
      list_id: 7,
      title: 'Bad putzen',
      note: 'Mittel unter der Spüle',
      rule: { freq: 'week', weekdays: 0b10 },
      anchor_on: TODAY,
      assign_mode: 'rotation',
      rotation: [1, 2],
    });
  });

  it('moves a one-off date that is past to today, and keeps a later one', () => {
    const once = { rule: DEFAULT_RULE, series_due: null };
    expect(copyDraft(task({ ...once, due_on: '2026-11-20' }), TODAY, 1).dueOn).toBe(TODAY);
    expect(copyDraft(task({ ...once, due_on: '2026-12-24' }), TODAY, 1).dueOn).toBe('2026-12-24');
    expect(copyDraft(task({ ...once, due_on: null }), TODAY, 1).dueOn).toBe('');
  });

  it('goes to the list it is given when the source\'s list is archived', () => {
    expect(copyDraft(task({ list_id: 7 }), TODAY, 2).listId).toBe(2);
  });
});
