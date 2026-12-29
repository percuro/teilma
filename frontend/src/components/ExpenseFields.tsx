import { useId, useRef, useState, type ReactNode } from 'react';
import type { ExpenseForm } from '../hooks/useExpenseForm';
import { useFormat } from '../hooks/useFormat';
import type { People } from '../hooks/usePeople';
import { useSession } from '../hooks/useSession';
import { useT } from '../i18n';
import { addDays, todayIn } from '../lib/dates';
import { CATEGORIES, categoryOf, isAmount, isUsual, spreadRest, type Category, type ExpenseFields as Fields, type Problem, type Typed } from '../lib/expense';
import { isCalculation, writeAmount, writeHundredths } from '../lib/money';
import { DECIMALS, decimalsOf, GROUP_CURRENCIES } from '../lib/split';
import type { Entry, Group, Member, Method } from '../lib/types';
import { AmountField } from './AmountField';
import { CategoryIcon } from './CategoryIcon';
import { Mat } from './Mat';
import { MoreFields } from './MoreFields';
import { PartField, PartName } from './PartField';

const METHODS: Method[] = ['equal', 'amounts', 'percent', 'shares'];
const SEVERAL = 'several';

interface ExpenseFieldsProps {
  form: ExpenseForm;
  group: Group;
  people: People;
  /** The day, or the rhythm of a recurring one: that always shows */
  when: ReactNode;
  /** Nothing is known yet of the day it will be entered */
  recurring?: boolean;
  /** A new one: the cursor stands in the amount, and the category follows what was entered before */
  earlier?: readonly Entry[];
  /** What else belongs to the second stage */
  more?: { content: ReactNode; holds: string; open?: boolean };
}

/**
 * What makes an expense: how much and what for. Who paid and whose share is what is one sentence as long
 * as it is the usual; the rest comes after that.
 */
export function ExpenseFields({ form, group, people, when, recurring, earlier, more }: ExpenseFieldsProps) {
  const { form: w, categories } = useT();
  const f = useFormat();
  const { fields, set, reading, tried } = form;
  const problem = tried ? reading.problem : null;
  const said = (field: Problem['field']) => (problem?.field === field ? sayProblem(w, problem) : null);
  // Whoever left is only offered where they were part of it when the form was opened
  const { start } = form;
  const wasPart = (id: number) => start.people.includes(id) || start.payer === id || !!start.paid[id] || partOf(start, id);
  const offered = people.all.filter((m) => m.active || wasPart(m.user_id));
  // Chosen by hand, a category stays, whatever is typed as the title
  const [chosen, setChosen] = useState(!earlier);
  const today = todayIn(group.effective_timezone);
  const day = fields.date === today ? w.today : fields.date === addDays(today, -1) ? w.yesterday : f.date(fields.date);
  const holds = [!recurring && day, categories[fields.category as Category], more?.holds, fields.note.trim() && w.withNote];

  return (
    <>
      <AmountLine form={form} group={group} error={said('amount')} first={!!earlier} />
      {fields.currency !== group.currency && <Conversion form={form} group={group} recurring={recurring} />}
      <label className="field">
        <span>{w.whatFor}</span>
        <input
          id="field-title" value={fields.title} maxLength={120} placeholder={w.whatForPlaceholder} autoComplete="off" autoCapitalize="sentences"
          aria-invalid={!!said('title')} aria-describedby={said('title') ? 'title-note' : undefined}
          onChange={(e) => set({ title: e.target.value, ...(chosen ? {} : { category: categoryOf(e.target.value, earlier!) ?? start.category }) })}
        />
        {said('title') && <span className="error" id="title-note">{said('title')}</span>}
      </label>
      <Division form={form} group={group} offered={offered} people={people}>
        <Payers form={form} offered={offered} error={said('payers')} />
        <Split form={form} offered={offered} people={people} error={said('people') ?? said('values')} />
      </Division>
      {recurring && when}
      <MoreFields title={w.more} holds={holds.filter(Boolean).join(' · ')} open={start.note !== '' || more?.open}>
        {!recurring && when}
        <label className="field">
          <span>{w.category}</span>
          <span className="with-sign">
            <CategoryIcon category={fields.category} />
            <select value={fields.category} onChange={(e) => { setChosen(true); set({ category: e.target.value }); }}>
              {CATEGORIES.map((category) => <option key={category} value={category}>{categories[category]}</option>)}
            </select>
          </span>
        </label>
        <label className="field">
          <span>{w.note}</span>
          <textarea value={fields.note} rows={2} maxLength={1000} onChange={(e) => set({ note: e.target.value })} />
        </label>
        {more?.content}
      </MoreFields>
    </>
  );
}

interface DivisionProps {
  form: ExpenseForm;
  group: Group;
  offered: Member[];
  people: People;
  children: ReactNode;
}

/** Who paid and how it is divided, as a sentence that opens. What a sentence cannot say is open at once. */
function Division({ form: { fields, start, reading }, group, offered, people, children }: DivisionProps) {
  const s = useT().form.sentence;
  const f = useFormat();
  const me = useSession();
  const usual = group.default_split?.applies ? group.default_split : null;
  const special = (now: Fields) => now.payer === null || (now.method !== 'equal' && !(usual && isUsual(now, usual)));
  const paid = fields.payer === null ? s.severalPaid : fields.payer === me.id ? s.youPaid : s.paid(people.fullName(fields.payer));
  const within = offered.filter((m) => fields.people.includes(m.user_id));
  const names = within.map((m) => (m.user_id === me.id ? s.you : m.display_name));
  const divided = () => {
    if (usual && isUsual(fields, usual)) return s.usual;
    if (fields.method !== 'equal') return s.methods[fields.method];
    if (within.length === 0) return s.nobody;
    if (within.length === 1) return s.only(names[0]);
    if (within.length === offered.length) return s.all;
    return names.length > 3 ? s.someOf(names.length, offered.length) : s.some(new Intl.ListFormat(f.lang).format(names));
  };
  const mine = reading.shares.get(me.id) ?? 0;
  const part = reading.shares.size === 0 ? s.change : mine > 0 ? s.yourPart(f.money(mine, reading.currency)) : s.notInvolved;
  // Somebody in it has left meanwhile: whoever changes it wants to see that
  const open = special(start) || offered.some((m) => !m.active);
  return <MoreFields title={`${paid}, ${divided()}`} holds={part} open={open}>{children}</MoreFields>;
}

const partOf = (fields: Fields, id: number) => fields.method !== 'equal' && !!fields.values[fields.method][id];

function sayProblem(w: ReturnType<typeof useT>['form'], problem: Problem): string | null {
  // How much is left stands below the rows anyway
  if (problem.code === 'open') return null;
  return problem.code === 'invalid' ? w.problems.invalid : w.problems[problem.field];
}

function AmountLine({ form: { fields, set, reading }, group, error, first }: { form: ExpenseForm; group: Group; error: string | null; first: boolean }) {
  const { form: w, money } = useT();
  const f = useFormat();
  const field = useRef<HTMLInputElement>(null);
  const id = 'field-amount';
  const common = [group.currency, ...GROUP_CURRENCIES.filter((code) => code !== group.currency)];
  const others = Object.keys(DECIMALS).filter((code) => !common.includes(code)).sort();
  const option = (code: string) => <option key={code} value={code} title={f.currency(code)}>{code}</option>;
  const wrong = error ?? (isAmount(fields.amount, fields.currency) ? null : money.invalid);
  const sum = isCalculation(fields.amount) && reading.amount !== null ? money.sum(f.money(reading.amount, fields.currency)) : null;
  const note = wrong ?? sum;
  // The number keys of a phone have no plus
  const plus = () => {
    const at = field.current?.selectionStart ?? fields.amount.length;
    set({ amount: `${fields.amount.slice(0, at)}+${fields.amount.slice(at)}` });
    field.current?.focus();
    requestAnimationFrame(() => field.current?.setSelectionRange(at + 1, at + 1));
  };
  return (
    <div className="field amount-line">
      <label htmlFor={id}>{w.amount}</label>
      <span className="amount-row">
        <input
          ref={field} id={id} inputMode="decimal" autoComplete="off" autoFocus={first} placeholder="0" value={fields.amount}
          aria-invalid={!!wrong} aria-describedby={note ? `${id}-note` : undefined}
          onChange={(e) => set({ amount: e.target.value })}
        />
        <button type="button" className="button plus" onPointerDown={(e) => e.preventDefault()} onClick={plus} disabled={!fields.amount.trim()} aria-label={money.plus}>+</button>
        <select aria-label={w.currency} value={fields.currency} onChange={(e) => set({ currency: e.target.value })}>
          {common.map(option)}
          <optgroup label={w.otherCurrencies}>{others.map(option)}</optgroup>
        </select>
      </span>
      {note && <span className={wrong ? 'error' : 'hint'} id={`${id}-note`}>{note}</span>}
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
