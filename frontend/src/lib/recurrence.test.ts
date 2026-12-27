import { describe, expect, it } from 'vitest';
import { todayIn } from './dates';
import { advance, DEFAULT_RULE, dueStatus, firstDue, missedCount, upcoming, type RecurrenceState, type Rule } from './recurrence';

// The backend runs the same file (backend/tests/test_recurrence_cases.py)
const files = import.meta.glob<Fixture>('../../../backend/tests/fixtures/recurrence_cases.json', {
  eager: true,
  import: 'default',
});
const fixture = Object.values(files)[0];

type RuleData = Partial<Rule>;
type StateData = Partial<RecurrenceState>;
interface Fixture {
  slots: { name: string; rule: RuleData; anchor: string; from: string; count: number; expect: string[] }[];
  first_due: { name: string; rule: RuleData; anchor: string; expect: string }[];
  advance: {
    name: string;
    rule: RuleData;
    anchor: string;
    state: StateData;
    action: { kind: 'done' | 'skip' | 'postpone'; on: string; rotate?: boolean };
    expect?: StateData;
    error?: string;
  }[];
  missed: { name: string; rule: RuleData; anchor: string; state: StateData; today: string; expect: number }[];
  status: { name: string; state: StateData; today: string; expect: [string, number] }[];
  today: { name: string; zone: string; now: string; day_end_hour: number; expect: string }[];
}

const rule = (data: RuleData): Rule => ({ ...DEFAULT_RULE, ...data });
const state = (data: StateData): RecurrenceState => ({
  series_due: data.series_due ?? null,
  due_on: data.due_on ?? null,
  last_done_on: data.last_done_on ?? null,
  rotation_pos: data.rotation_pos ?? 0,
  closed: data.closed ?? false,
});

describe('recurrence (shared cases)', () => {
  it('found the cases', () => {
    expect(fixture.slots.length).toBeGreaterThan(10);
  });

  it.each(fixture.slots.map((c) => [c.name, c] as const))('dates: %s', (_, c) => {
    expect(upcoming(rule(c.rule), c.anchor, c.from, c.count)).toEqual(c.expect);
  });

  it.each(fixture.first_due.map((c) => [c.name, c] as const))('first date: %s', (_, c) => {
    expect(firstDue(rule(c.rule), c.anchor)).toBe(c.expect);
  });

  it.each(fixture.advance.map((c) => [c.name, c] as const))('ticking off: %s', (_, c) => {
    const run = () => advance(state(c.state), rule(c.rule), c.anchor, c.action);
    if (c.error) {
      expect(run).toThrow(c.error);
    } else {
      expect(run()).toEqual(state(c.expect!));
    }
  });

  it.each(fixture.missed.map((c) => [c.name, c] as const))('missed: %s', (_, c) => {
    expect(missedCount(rule(c.rule), c.anchor, state(c.state), c.today)).toBe(c.expect);
  });

  it.each(fixture.status.map((c) => [c.name, c] as const))('status: %s', (_, c) => {
    expect(dueStatus(state(c.state), c.today)).toEqual(c.expect);
  });

  it.each(fixture.today.map((c) => [c.name, c] as const))('today: %s', (_, c) => {
    expect(todayIn(c.zone, new Date(c.now), c.day_end_hour)).toBe(c.expect);
  });
});
