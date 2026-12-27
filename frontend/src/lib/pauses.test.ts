import { describe, expect, it } from 'vitest';
import { Absences, type Away, type Waits } from './pauses';
import { advance, DEFAULT_RULE, type RecurrenceState, type Rule } from './recurrence';

// The backend runs the same file (backend/tests/test_pause_cases.py)
const files = import.meta.glob<Fixture>('../../../backend/tests/fixtures/pause_cases.json', { eager: true, import: 'default' });
const fixture = Object.values(files)[0];

type StateData = Partial<RecurrenceState>;
interface Case {
  name: string;
  aways: Away[];
  waits?: { resume_on?: string; people?: number[] };
}
interface Dated extends Case {
  rule: Partial<Rule>;
  anchor: string;
}
interface Fixture {
  rest: (Case & { day: string; expect: { back_on: string; why: string } | null })[];
  shift: (Dated & { day: string; seen_on?: string; expect: string })[];
  shown: (Dated & { state: StateData; expect: { series_due: string | null; due_on: string | null } })[];
  status: (Dated & { state: StateData; today: string; expect: [string, number, string | null] })[];
  missed: (Dated & { state: StateData; today: string; expect: number })[];
  turn: { name: string; order: number[]; pos: number; active: number[]; aways: Away[]; day: string; expect: [number, number] | null }[];
  tick: (Dated & { state: StateData; action: { kind: 'done' | 'skip'; on: string }; expect: StateData; shown_due: string })[];
}

const rule = (data: Partial<Rule>): Rule => ({ ...DEFAULT_RULE, ...data });
const waits = (c: Case): Waits => ({ resume_on: c.waits?.resume_on ?? null, people: c.waits?.people ?? [] });
const state = (data: StateData): RecurrenceState => ({
  series_due: data.series_due ?? null,
  due_on: data.due_on ?? null,
  last_done_on: data.last_done_on ?? null,
  rotation_pos: data.rotation_pos ?? 0,
  closed: data.closed ?? false,
});

describe('pauses and absences (shared cases)', () => {
  it.each(fixture.rest)('rest: $name', (c) => {
    expect(new Absences(c.aways).rest(waits(c), c.day)).toEqual(c.expect);
  });

  it.each(fixture.shift)('shift: $name', (c) => {
    expect(new Absences(c.aways).shift(waits(c), rule(c.rule), c.anchor, c.day, c.seen_on ?? null)).toBe(c.expect);
  });

  it.each(fixture.shown)('shown: $name', (c) => {
    const shown = new Absences(c.aways).shown(waits(c), rule(c.rule), c.anchor, state(c.state));
    expect({ series_due: shown.series_due, due_on: shown.due_on }).toEqual(c.expect);
  });

  it.each(fixture.status)('status: $name', (c) => {
    const absences = new Absences(c.aways);
    const stored = state(c.state);
    const shown = absences.shown(waits(c), rule(c.rule), c.anchor, stored);
    const [status, overdue, rest] = absences.status(waits(c), stored, shown, c.today);
    expect([status, overdue, rest?.back_on ?? null]).toEqual(c.expect);
  });

  it.each(fixture.missed)('missed: $name', (c) => {
    const absences = new Absences(c.aways);
    const shown = absences.shown(waits(c), rule(c.rule), c.anchor, state(c.state));
    expect(absences.missed(waits(c), rule(c.rule), c.anchor, shown, c.today)).toBe(c.expect);
  });

  it.each(fixture.turn)('turn: $name', (c) => {
    expect(new Absences(c.aways).turn(c.order, c.pos, new Set(c.active), c.day)).toEqual(c.expect);
  });

  it.each(fixture.tick)('tick: $name', (c) => {
    const absences = new Absences(c.aways);
    const counted = absences.counted(waits(c), rule(c.rule), c.anchor, state(c.state), c.action.on);
    const after = advance(counted, rule(c.rule), c.anchor, c.action);
    expect({ series_due: after.series_due, due_on: after.due_on, last_done_on: after.last_done_on }).toEqual(c.expect);
    expect(absences.shown(waits(c), rule(c.rule), c.anchor, after).due_on).toBe(c.shown_due);
  });

  it('has cases of every kind', () => {
    for (const kind of ['rest', 'shift', 'shown', 'status', 'missed', 'turn', 'tick'] as const) expect(fixture[kind].length).toBeGreaterThan(2);
  });
});
