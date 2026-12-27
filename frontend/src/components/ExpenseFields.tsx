import { useId, type ReactNode } from 'react';
import type { ExpenseForm } from '../hooks/useExpenseForm';
import { useFormat } from '../hooks/useFormat';
import type { People } from '../hooks/usePeople';
import { useSession } from '../hooks/useSession';
import { useT } from '../i18n';
import { CATEGORIES, isAmount, spreadRest, type ExpenseFields as Fields, type Problem, type Typed } from '../lib/expense';
import { writeAmount, writeHundredths } from '../lib/money';
import { DECIMALS, decimalsOf, GROUP_CURRENCIES } from '../lib/split';
import type { Group, Member, Method } from '../lib/types';
import { AmountField } from './AmountField';
import { CategoryIcon } from './CategoryIcon';
import { Mat } from './Mat';

const METHODS: Method[] = ['equal', 'amounts', 'percent', 'shares'];
const SEVERAL = 'several';

interface ExpenseFieldsProps {
  form: ExpenseForm;
  group: Group;
  people: People;
  /** Between who paid and how it is split: the day, or the rhythm */
  when: ReactNode;
  /** Nothing is known yet of the day it will be entered */
  recurring?: boolean;
}

/** What makes an expense: how much, what for, who paid, whose share is what. */
export function ExpenseFields({ form, group, people, when, recurring }: ExpenseFieldsProps) {
  const { form: w, categories } = useT();
  const { fields, set, reading, tried } = form;
  const problem = tried ? reading.problem : null;
  const said = (field: Problem['field']) => (problem?.field === field ? sayProblem(w, problem) : null);
  // Whoever left is only offered where they were part of it when the form was opened
  const { start } = form;
  const wasPart = (id: number) => start.people.includes(id) || start.payer === id || !!start.paid[id] || partOf(start, id);
  const offered = people.all.filter((m) => m.active || wasPart(m.user_id));

  return (
    <>
      <AmountLine form={form} group={group} error={said('amount')} />
      {fields.currency !== group.currency && <Conversion form={form} group={group} recurring={recurring} />}
      <label className="field">
        <span>{w.whatFor}</span>
        <input
          id="field-title" value={fields.title} maxLength={120} placeholder={w.whatForPlaceholder} autoComplete="off" autoCapitalize="sentences"
          aria-invalid={!!said('title')} aria-describedby={said('title') ? 'title-note' : undefined}
          onChange={(e) => set({ title: e.target.value })}
        />
        {said('title') && <span className="error" id="title-note">{said('title')}</span>}
      </label>
      <label className="field">
        <span>{w.category}</span>
        <span className="with-sign">
          <CategoryIcon category={fields.category} />
          <select value={fields.category} onChange={(e) => set({ category: e.target.value })}>
            {CATEGORIES.map((category) => <option key={category} value={category}>{categories[category]}</option>)}
          </select>
        </span>
      </label>
      <Payers form={form} offered={offered} error={said('payers')} />
      {when}
      <Split form={form} offered={offered} people={people} error={said('people') ?? said('values')} />
      <label className="field">
        <span>{w.note}</span>
        <textarea value={fields.note} rows={2} maxLength={1000} onChange={(e) => set({ note: e.target.value })} />
      </label>
    </>
  );
}

const partOf = (fields: Fields, id: number) => fields.method !== 'equal' && !!fields.values[fields.method][id];

function sayProblem(w: ReturnType<typeof useT>['form'], problem: Problem): string | null {
  // How much is left stands below the rows anyway
  if (problem.code === 'open') return null;
  return problem.code === 'invalid' ? w.problems.invalid : w.problems[problem.field];
}

function AmountLine({ form: { fields, set }, group, error }: { form: ExpenseForm; group: Group; error: string | null }) {
  const { form: w, money } = useT();
  const f = useFormat();
  const id = 'field-amount';
  const common = [group.currency, ...GROUP_CURRENCIES.filter((code) => code !== group.currency)];
  const others = Object.keys(DECIMALS).filter((code) => !common.includes(code)).sort();
  const option = (code: string) => <option key={code} value={code} title={f.currency(code)}>{code}</option>;
  const wrong = error ?? (isAmount(fields.amount, fields.currency) ? null : money.invalid);
  return (
    <div className="field amount-line">
      <label htmlFor={id}>{w.amount}</label>
      <span className="amount-row">
        <input
          id={id} inputMode="decimal" autoComplete="off" placeholder="0" value={fields.amount}
          aria-invalid={!!wrong} aria-describedby={wrong ? `${id}-note` : undefined}
          onChange={(e) => set({ amount: e.target.value })}
        />
        <select aria-label={w.currency} value={fields.currency} onChange={(e) => set({ currency: e.target.value })}>
          {common.map(option)}
          <optgroup label={w.otherCurrencies}>{others.map(option)}</optgroup>
        </select>
      </span>
      {wrong && <span className="error" id={`${id}-note`}>{wrong}</span>}
    </div>
  );
}

/** Another currency than the group's: the rate of the day, an own one, or what the bank charged. */
function Conversion({ form, group, recurring }: { form: ExpenseForm; group: Group; recurring?: boolean }) {
  const w = useT().form;
  const f = useFormat();
  const { fields, set, reading, day, tried } = form;
  const ways = { day: w.rateDay, rate: w.rateOwn, total: w.rateTotal } as const;
  const problem = tried && (reading.problem?.field === 'rate' || reading.problem?.field === 'total') ? sayProblem(w, reading.problem) : null;
  const known = reading.total !== null && fields.rateBy !== 'total' && !(recurring && fields.rateBy === 'day');
  return (
    <fieldset className="plain conversion">
      <legend>{w.rate}</legend>
      <div className="chips">
        {(Object.keys(ways) as (keyof typeof ways)[]).map((way) => (
          <button key={way} type="button" className="chip" aria-pressed={fields.rateBy === way} onClick={() => set({ rateBy: way })}>{ways[way]}</button>
        ))}
      </div>
      {fields.rateBy === 'day' && (
        <p className={day?.rate === null ? 'error m-0' : 'hint m-0'} id="field-rate" tabIndex={-1}>
          {recurring ? w.rateDayRecurring
            : day?.rate ? w.rateDayText(f.number(Number(day.rate)), group.currency, fields.currency, f.date(day.rate_date ?? fields.date))
              : day ? w.rateDayMissing(fields.currency) : w.rateDayUnknown}
        </p>
      )}
      {fields.rateBy === 'rate' && (
        <label className="field">
          <span>{w.rateFor(fields.currency, group.currency)}</span>
          <input id="field-rate" inputMode="decimal" autoComplete="off" value={fields.rate} aria-invalid={!!problem} onChange={(e) => set({ rate: e.target.value })} />
          {problem && <span className="error">{problem}</span>}
        </label>
      )}
      {fields.rateBy === 'total' && (
        <AmountField id="field-total" label={w.totalIn} value={fields.total} onChange={(total) => set({ total })} currency={group.currency} error={problem} />
      )}
      {known && <p className="converted m-0">{w.converted(f.money(reading.total!, group.currency))}</p>}
    </fieldset>
  );
}

function Payers({ form: { fields, set, reading }, offered, error }: { form: ExpenseForm; offered: Member[]; error: string | null }) {
  const w = useT().form;
  const f = useFormat();
  const me = useSession();
  const several = fields.payer === null;
  const choose = (value: string) => {
    if (value !== SEVERAL) return set({ payer: Number(value) });
    // What is typed already stands for whoever paid until now
    const start: Typed = Object.keys(fields.paid).length > 0 || fields.payer === null ? fields.paid : { [fields.payer]: fields.amount };
    set({ payer: null, paid: start });
  };
  return (
    <>
      <label className="field">
        <span>{w.paidBy}</span>
        <select id={several ? undefined : 'field-payers'} value={several ? SEVERAL : String(fields.payer)} onChange={(e) => choose(e.target.value)}>
          {offered.map((m) => <option key={m.user_id} value={m.user_id}>{m.display_name}{m.active ? '' : w.gone}</option>)}
          <option value={SEVERAL}>{w.severalPaid}</option>
        </select>
      </label>
      {several && (
        <fieldset className="plain parts" id="field-payers" tabIndex={-1} aria-label={w.paidBy}>
          <ul>
            {offered.map((m) => (
              <li key={m.user_id}>
                <PartField
                  name={m.display_name} mine={m.user_id === me.id} label={w.paidOf(m.display_name)} unit={fields.currency}
                  value={fields.paid[m.user_id] ?? ''} onChange={(text) => set({ paid: { ...fields.paid, [m.user_id]: text } })}
                  wrong={!isAmount(fields.paid[m.user_id], fields.currency)}
                />
              </li>
            ))}
          </ul>
          {reading.open.payers !== 0 && (
            <p className="left m-0" role="status">{(reading.open.payers > 0 ? w.left : w.tooMuch)(f.money(reading.open.payers, fields.currency))}</p>
          )}
          {error && <p className="error m-0">{error}</p>}
        </fieldset>
      )}
    </>
  );
}

function Split({ form: { fields, set, reading }, offered, people, error }: { form: ExpenseForm; offered: Member[]; people: People; error: string | null }) {
  const w = useT().form;
  const f = useFormat();
  const me = useSession();
  const id = useId();
  const { method } = fields;
  const all = offered.map((m) => m.user_id);
  const typed = method === 'equal' ? {} : fields.values[method];
  const setTyped = (next: Typed) => method !== 'equal' && set({ values: { ...fields.values, [method]: next } });
  const choose = (next: Method) => {
    // Shares start with one for each: "two for the couple" is then a single change
    const blank = next === 'shares' && Object.keys(fields.values.shares).length === 0;
    set({ method: next, ...(blank ? { values: { ...fields.values, shares: Object.fromEntries(fields.people.map((p) => [p, '1'])) } } : {}) });
  };
  const toggle = (person: number) =>
    set({ people: fields.people.includes(person) ? fields.people.filter((p) => p !== person) : [...fields.people, person] });

  const everyone = all.every((p) => fields.people.includes(p));
  const open = reading.open.values;
  const write = (value: number) => (method === 'amounts' ? writeAmount(value, f.lang, decimalsOf(fields.currency)) : writeHundredths(value, f.lang));
  const inWords = (value: number) => (method === 'amounts' ? f.money(value, fields.currency) : `${f.number(Math.abs(value) / 100)} %`);
  // Before there is an amount, the mat already shows into how many pieces
  const pieces: ReadonlyMap<number, number> = reading.shares.size > 0 ? reading.shares : method === 'equal' ? new Map(fields.people.map((p) => [p, 1])) : reading.shares;
  const words = [...reading.shares].map(([p, cents]) => `${people.fullName(p)} ${f.money(cents, reading.currency)}`).join(', ');

  return (
    <fieldset className="plain parts split" id={method === 'equal' ? 'field-people' : 'field-values'} tabIndex={-1} aria-describedby={error ? `${id}-error` : undefined}>
      <legend>{w.split}</legend>
      <div className="split-head">
        <div className="chips">
          {METHODS.map((m) => (
            <button key={m} type="button" className="chip" aria-pressed={m === method} onClick={() => choose(m)}>{w.methods[m]}</button>
          ))}
        </div>
        <Mat parts={pieces} me={me.id} name={people.fullName} caption={words ? w.matCaption(words) : w.matEmpty} />
      </div>
      <ul>
        {offered.map((m) => {
          const cents = reading.shares.get(m.user_id);
          const share = <span className="share">{cents !== undefined && cents > 0 ? f.money(cents, reading.currency) : ''}</span>;
          return (
            <li key={m.user_id}>
              {method === 'equal' ? (
                <label className="part">
                  <input type="checkbox" checked={fields.people.includes(m.user_id)} onChange={() => toggle(m.user_id)} />
                  <PartName name={m.display_name} mine={m.user_id === me.id} />
                  {share}
                </label>
              ) : (
                <PartField
                  name={m.display_name} mine={m.user_id === me.id} label={w.valueOf[method](m.display_name)}
                  unit={method === 'amounts' ? fields.currency : method === 'percent' ? '%' : '×'}
                  value={typed[m.user_id] ?? ''} onChange={(text) => setTyped({ ...typed, [m.user_id]: text })}
                  wrong={method === 'amounts' && !isAmount(typed[m.user_id], fields.currency)}
                >
                  {(method !== 'amounts' || reading.currency !== fields.currency) && share}
                </PartField>
              )}
            </li>
          );
        })}
      </ul>
      {method === 'equal' ? (
        <button type="button" className="link-button" onClick={() => set({ people: everyone ? [] : all })}>{everyone ? w.nobody : w.everyone}</button>
      ) : open === 0 ? (
        <p className="hint m-0">{w.blankIsOut}</p>
      ) : (
        <p className="left m-0" role="status">
          {(open > 0 ? w.left : w.tooMuch)(inWords(open))}
          {open > 0 && all.some((p) => !typed[p]?.trim()) && (
            <button type="button" className="link-button" onClick={() => setTyped(spreadRest(open, typed, all, write, fields.date))}>{w.spread}</button>
          )}
        </p>
      )}
      {error && <p className="error m-0" id={`${id}-error`}>{error}</p>}
    </fieldset>
  );
}

function PartName({ name, mine }: { name: string; mine: boolean }) {
  return <span className={mine ? 'name mine' : 'name'}>{name}</span>;
}

interface PartFieldProps {
  name: string;
  mine: boolean;
  /** For screen readers: what the number is */
  label: string;
  unit: string;
  value: string;
  onChange: (text: string) => void;
  wrong: boolean;
  children?: ReactNode;
}

/** One person with a number to type. */
function PartField({ name, mine, label, unit, value, onChange, wrong, children }: PartFieldProps) {
  return (
    <label className="part">
      <PartName name={name} mine={mine} />
      {children}
      <span className="with-unit">
        <input inputMode="decimal" autoComplete="off" aria-label={label} placeholder="0" value={value} aria-invalid={wrong} onChange={(e) => onChange(e.target.value)} />
        <span className="unit">{unit}</span>
      </span>
    </label>
  );
}
