import { describe, expect, it } from 'vitest';
import { task } from '../test/tasks';
import { DEFAULT_RULE } from './recurrence';
import { presenceOf } from './tasks';
import { comingDates, weekPlan } from './week';

// Tuesday, 1 December 2026
const TODAY = '2026-12-01';
const UNTIL = '2026-12-07';
const ALEX = 1;
const SAM = 2;
const everyone = new Set([ALEX, SAM]);
const here = presenceOf(TODAY, everyone);
const dates = (tasks: { due_on: string | null }[]) => tasks.map((t) => t.due_on);

describe('the dates that follow', () => {
  it('a daily task comes on each of the next days', () => {
    const daily = task({ rule: { ...DEFAULT_RULE, freq: 'day' }, anchor_on: TODAY });
    expect(dates(comingDates(daily, UNTIL, here, ALEX))).toEqual([
      '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07',
    ]);
  });

  it('a weekly task due today comes again only after the week', () => {
    expect(comingDates(task(), UNTIL, here, ALEX)).toEqual([]);
  });

  it('a task on two weekdays shows the second one', () => {
    // Tuesday and Friday
    const twice = task({ rule: { ...DEFAULT_RULE, freq: 'week', weekdays: 0b0010010 } });
    expect(dates(comingDates(twice, UNTIL, here, ALEX))).toEqual(['2026-12-04']);
  });

  it('in turns, each further date names the next person', () => {
    const daily = task({ rule: { ...DEFAULT_RULE, freq: 'day' }, anchor_on: TODAY, assign_mode: 'rotation', rotation: [ALEX, SAM], assignee_id: ALEX });
    expect(comingDates(daily, '2026-12-04', here, ALEX).map((t) => t.assignee_id)).toEqual([SAM, ALEX, SAM]);
  });

  it('an overdue daily task goes on from today, not from the day it was due', () => {
    const late = task({ rule: { ...DEFAULT_RULE, freq: 'day' }, anchor_on: '2026-11-01', series_due: '2026-11-28', due_on: '2026-11-28', status: 'overdue' });
    expect(dates(comingDates(late, '2026-12-03', here, ALEX))).toEqual(['2026-12-02', '2026-12-03']);
  });

  it('counted from when it was done: the interval after each day', () => {
    const floating = task({ rule: { ...DEFAULT_RULE, freq: 'day', interval: 3, base: 'floating' }, anchor_on: TODAY });
    expect(dates(comingDates(floating, UNTIL, here, ALEX))).toEqual(['2026-12-04', '2026-12-07']);
  });

  it('a one-off task, a closed one and one for some day have none', () => {
    const once = { rule: DEFAULT_RULE, series_due: null };
    expect(comingDates(task(once), UNTIL, here, ALEX)).toEqual([]);
    expect(comingDates(task({ closed: true }), UNTIL, here, ALEX)).toEqual([]);
    expect(comingDates(task({ ...once, due_on: null }), UNTIL, here, ALEX)).toEqual([]);
  });
});

describe('the week as a plan', () => {
  const daily = task({ id: 1, title: 'Geschirr', rule: { ...DEFAULT_RULE, freq: 'day' }, anchor_on: TODAY });
  const turns = task({ id: 8, title: 'Tisch', rule: { ...DEFAULT_RULE, freq: 'day' }, anchor_on: TODAY, assign_mode: 'rotation', rotation: [ALEX, SAM], assignee_id: ALEX });
  const twoDays = task({ id: 9, title: 'Blumen', rule: { ...DEFAULT_RULE, freq: 'day', interval: 2 }, anchor_on: TODAY });
  const weekly = task({ id: 2, title: 'Bad' });
  const friday = task({ id: 3, title: 'Einkauf', rule: DEFAULT_RULE, series_due: null, due_on: '2026-12-04', status: 'soon' });
  const late = task({ id: 4, title: 'Pflanzen', rule: DEFAULT_RULE, series_due: null, due_on: '2026-11-29', status: 'overdue' });
  const far = task({ id: 5, title: 'Fenster', rule: DEFAULT_RULE, series_due: null, due_on: '2026-12-20', status: 'later' });
  const plan = weekPlan([daily, turns, twoDays, weekly, friday, late, far, task({ id: 6, closed: true }), task({ id: 7, due_on: null })], here, ALEX);

  it('has seven days from today', () => {
    expect(plan.days.map((d) => d.day)).toEqual(['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07']);
  });

  it('puts what is due on its day, and what is overdue apart', () => {
    expect(plan.overdue.map((t) => t.title)).toEqual(['Pflanzen']);
    expect(plan.days[0].due.map((t) => t.title)).toEqual(['Bad', 'Blumen', 'Geschirr', 'Tisch']);
    expect(plan.days[3].due.map((t) => t.title)).toEqual(['Einkauf']);
    expect(plan.days.flatMap((d) => d.due).some((t) => t.title === 'Fenster')).toBe(false);
  });

  it('shows the further dates of what repeats on the days after', () => {
    expect(plan.days[0].coming).toEqual([]);
    expect(plan.days[2].coming.map((t) => t.title)).toEqual(['Blumen', 'Tisch']);
  });

  it('leaves out what comes every day, unless it is in turns: then each day names its person', () => {
    expect(plan.days.flatMap((d) => d.coming).some((t) => t.title === 'Geschirr')).toBe(false);
    expect(plan.days.slice(1).map((d) => d.coming.find((t) => t.title === 'Tisch')?.assignee_id)).toEqual([SAM, ALEX, SAM, ALEX, SAM, ALEX]);
  });
});

describe('the week with people away', () => {
  it('shows nothing on the days the household is away, and the moved date after', () => {
    const away = presenceOf(TODAY, everyone, [{ user_id: null, from_on: '2026-12-02', to_on: '2026-12-04' }]);
    const daily = task({ id: 1, rule: { ...DEFAULT_RULE, freq: 'day', interval: 2 }, anchor_on: TODAY });
    const plan = weekPlan([daily], away, ALEX);
    expect(plan.days.map((d) => d.due.length + d.coming.length)).toEqual([1, 0, 0, 0, 1, 0, 1]);
  });

  it('what was late before a rest is not listed as overdue while it is paused', () => {
    const away = presenceOf(TODAY, everyone, [{ user_id: null, from_on: '2026-11-30', to_on: '2026-12-02' }]);
    const late = task({ rule: DEFAULT_RULE, series_due: '2026-11-27', due_on: '2026-11-27', status: 'paused' });
    expect(weekPlan([late], away, ALEX).overdue).toEqual([]);
    expect(weekPlan([{ ...late, status: 'overdue' }], presenceOf('2026-12-03', everyone), ALEX).overdue).toHaveLength(1);
  });

  it('names whoever is there on each day of a task in turns', () => {
    const samAway = presenceOf(TODAY, everyone, [{ user_id: SAM, from_on: '2026-12-02', to_on: '2026-12-03' }]);
    const table = task({ rule: { ...DEFAULT_RULE, freq: 'day' }, anchor_on: TODAY, assign_mode: 'rotation', rotation: [ALEX, SAM], assignee_id: ALEX });
    // After Alex's Tuesday: Wednesday and Thursday would be Sam's, who is away, so Alex; on
    // Friday Sam is back and it is Sam's turn, then Alex again
    expect(comingDates(table, '2026-12-05', samAway, ALEX).map((t) => t.assignee_id)).toEqual([ALEX, ALEX, SAM, ALEX]);
  });
});
