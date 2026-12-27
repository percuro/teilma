import { useFormat } from '../hooks/useFormat';
import { useT } from '../i18n';
import type { Freq } from '../lib/recurrence';
import { describeRule } from '../lib/rule-text';
import { nextDates, ruleOf, type Draft } from '../lib/task-draft';
import type { Task } from '../lib/types';
import { MinusIcon, PlusIcon } from './Icons';

const FREQS: Freq[] = ['once', 'day', 'week', 'month', 'year'];
const DAYS = Array.from({ length: 31 }, (_, i) => i + 1);

interface Props {
  draft: Draft;
  task: Task | null;
  set: (change: Partial<Draft>) => void;
}

/** How often a task comes: chips for the rhythm, the details it needs, and the rule in plain words. */
export function RuleEditor({ draft, task, set }: Props) {
  const t = useT();
  const format = useFormat();
  const f = t.task;
  const r = t.rule;
  const rule = ruleOf(draft);
  const said = describeRule(rule, draft.anchor, t);
  const dates = nextDates(draft, task);
  const fixed = draft.base === 'fixed';
  const toggleDay = (day: number) => {
    const next = draft.weekdays ^ (1 << day);
    // At least one day stays
    if (next) set({ weekdays: next });
  };

  return (
    <>
      <h2 className="label mt-1">{f.repeat}</h2>
      <div className="chips" role="group" aria-label={f.howOften}>
        {FREQS.map((freq) => (
          <button key={freq} type="button" className="chip" aria-pressed={draft.freq === freq} onClick={() => set({ freq })}>
            {f.freq[freq]}
          </button>
        ))}
      </div>
      {draft.freq === 'once' ? (
        <label className="field">
          <span>{f.dueOn}</span>
          <input type="date" value={draft.dueOn} onChange={(e) => set({ dueOn: e.target.value })} />
          <span className="hint">{f.dueOnHint}</span>
        </label>
      ) : (
        <>
          <div className="repeat-row">
            <span>{f.every}</span>
            <span className="stepper" role="group" aria-label={f.interval}>
              <button type="button" className="button icon" aria-label={f.fewer} disabled={draft.interval <= 1} onClick={() => set({ interval: draft.interval - 1 })}>
                <MinusIcon />
              </button>
              <output aria-live="polite">{draft.interval}</output>
              <button type="button" className="button icon" aria-label={f.more} disabled={draft.interval >= 365} onClick={() => set({ interval: draft.interval + 1 })}>
                <PlusIcon />
              </button>
            </span>
            <span>{r.unit(draft.freq, draft.interval)}</span>
          </div>
          <div className="chips" role="group" aria-label={f.base}>
            <button type="button" className="chip" aria-pressed={fixed} onClick={() => set({ base: 'fixed' })}>
              {f.fixed}
            </button>
            <button type="button" className="chip" aria-pressed={!fixed} onClick={() => set({ base: 'floating' })}>
              {f.floating}
            </button>
          </div>
          {fixed && draft.freq === 'week' && (
            <div className="weekdays chips" role="group" aria-label={f.weekdays}>
              {r.weekdaysShort.map((name, day) => (
                <button key={name} type="button" className="chip toggle" aria-pressed={(draft.weekdays & (1 << day)) !== 0} onClick={() => toggleDay(day)}>
                  <abbr title={r.weekdays[day]}>{name}</abbr>
                </button>
              ))}
            </div>
          )}
          {fixed && (draft.freq === 'month' || draft.freq === 'year') && (
            <>
              <div className="chips" role="group" aria-label={f.monthBy}>
                <button type="button" className="chip" aria-pressed={draft.monthMode === 'day'} onClick={() => set({ monthMode: 'day' })}>
                  {f.byDay}
                </button>
                <button type="button" className="chip" aria-pressed={draft.monthMode === 'nth'} onClick={() => set({ monthMode: 'nth' })}>
                  {f.byNth}
                </button>
              </div>
              <div className="repeat-row">
                {draft.monthMode === 'day' ? (
                  <label className="field">
                    <span>{f.day}</span>
                    <select value={draft.monthDay} onChange={(e) => set({ monthDay: Number(e.target.value) })}>
                      {DAYS.map((d) => (
                        <option key={d} value={d}>{`${d}.`}</option>
                      ))}
                      <option value={-1}>{f.lastDay}</option>
                    </select>
                  </label>
                ) : (
                  <>
                    <label className="field">
                      <span>{f.which}</span>
                      <select value={draft.nth} onChange={(e) => set({ nth: Number(e.target.value) })}>
                        {f.nth.map((label, i) => (
                          <option key={label} value={i + 1}>{label}</option>
                        ))}
                        <option value={-1}>{f.last}</option>
                      </select>
                    </label>
                    <label className="field">
                      <span>{f.weekday}</span>
                      <select value={draft.nthWeekday} onChange={(e) => set({ nthWeekday: Number(e.target.value) })}>
                        {r.weekdays.map((name, day) => (
                          <option key={name} value={day}>{name}</option>
                        ))}
                      </select>
                    </label>
                  </>
                )}
                {draft.freq === 'year' && (
                  <label className="field">
                    <span>{f.month}</span>
                    <select value={draft.month} onChange={(e) => set({ month: Number(e.target.value) })}>
                      {r.months.map((name, i) => (
                        <option key={name} value={i + 1}>{name}</option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
            </>
          )}
          <label className="field">
            <span>{f.startsOn}</span>
            <input type="date" value={draft.anchor} required onChange={(e) => e.target.value && set({ anchor: e.target.value, anchorTouched: true })} />
          </label>
          <div className="rule-says" aria-live="polite">
            {said.charAt(0).toLocaleUpperCase() + said.slice(1)}. {fixed ? f.fixedSays : f.floatingSays}
            {dates.length > 0 && (
              <ol aria-label={f.nextDates}>
                {dates.map((date) => (
                  <li key={date}>{format.short(date)}</li>
                ))}
              </ol>
            )}
          </div>
        </>
      )}
    </>
  );
}
