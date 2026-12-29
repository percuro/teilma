/**
 * An expense while it is being entered: what stands in the fields, what it means, and how it would be
 * divided. The server decides in the end; docs/calculation.md describes both.
 */
import { isAmountSoFar, readAmount, readHundredths, writeAmount, writeHundredths } from './money';
import { convert, decimalsOf, divide, MAX_TOTAL, PERCENT_TOTAL, readRate } from './split';
import type { DefaultSplit, Entry, ExpenseBody, Group, Method } from './types';

export const CATEGORIES = [
  'groceries', 'eating_out', 'household', 'rent', 'utilities', 'transport',
  'travel', 'leisure', 'children', 'health', 'gifts', 'other',
] as const;
export type Category = (typeof CATEGORIES)[number];

/** By person, as typed; a person without an entry is not in it */
export type Typed = Readonly<Record<number, string>>;

export interface ExpenseFields {
  title: string;
  note: string;
  category: string;
  date: string;
  amount: string;
  currency: string;
  /** Another currency: the rate of the day, a rate, or the total as it was charged */
  rateBy: 'day' | 'rate' | 'total';
  rate: string;
  total: string;
  /** null: several people, with `paid` */
  payer: number | null;
  paid: Typed;
  method: Method;
  /** Who shares equally */
  people: number[];
  /** What the other methods ask for; nothing or 0 means: not in it */
  values: Readonly<Record<Exclude<Method, 'equal'>, Typed>>;
}

export type Problem =
  | { field: 'title' | 'amount' | 'rate' | 'total' | 'people' | 'payers' | 'values'; code: 'missing' | 'invalid' }
  /** What is still to be divided; below 0: too much */
  | { field: 'payers' | 'values'; code: 'open'; left: number };

export interface Reading {
  /** Ready to be sent, or null as long as there is a problem */
  body: ExpenseBody | null;
  problem: Problem | null;
  /** What is still to be divided, whatever else is missing; below 0: too much, 0: nothing to say */
  open: { payers: number; values: number };
  /** In the expense's own currency; null: not an amount yet */
  amount: number | null;
  /** In the group's currency; null: not known (yet) */
  total: number | null;
  /** Person → cents, in `currency`; empty as long as it cannot be divided */
  shares: ReadonlyMap<number, number>;
  currency: string;
}

const NO_VALUES = { amounts: {}, percent: {}, shares: {} };

/** `usual`: how the group divides, or null for equally */
export function newExpense(me: number, people: number[], currency: string, date: string, usual: DefaultSplit | null = null, lang: 'de' | 'en' = 'de'): ExpenseFields {
  return {
    title: '', note: '', category: 'other', date, amount: '', currency, rateBy: 'day', rate: '', total: '',
    payer: me, paid: {}, method: 'equal', people, values: NO_VALUES, ...(usual ? usualFields(usual, lang) : {}),
  };
}

/** What a new expense of the group starts with, as the group is now. */
export function blankExpense(group: Group, me: number, date: string, lang: 'de' | 'en'): ExpenseFields {
  const people = group.members.filter((m) => m.active).map((m) => m.user_id);
  return newExpense(me, people, group.currency, date, group.default_split?.applies ? group.default_split : null, lang);
}

function usualFields({ method, shares }: DefaultSplit, lang: 'de' | 'en'): Pick<ExpenseFields, 'method' | 'values'> {
  const typed = Object.fromEntries(shares.filter((share) => share.value > 0).map((share) => [share.user_id, writeHundredths(share.value, lang)]));
  return { method, values: { ...NO_VALUES, [method]: typed } };
}

/** Whether the fields divide the way the group usually does. */
export function isUsual({ method, values }: Pick<ExpenseFields, 'method' | 'values'>, usual: DefaultSplit): boolean {
  const typed = method === usual.method ? readValues(values[usual.method], readHundredths) : null;
  const expected = usual.shares.filter((share) => share.value > 0);
  return !!typed && typed.size === expected.length && expected.every((share) => typed.get(share.user_id) === share.value);
}

/** The category an expense with this title had last time; null: there was none. */
export function categoryOf(title: string, entries: readonly Pick<Entry, 'kind' | 'title' | 'category'>[]): string | null {
  const wanted = title.trim().toLocaleLowerCase();
  return (wanted && entries.find((entry) => entry.kind === 'expense' && entry.title.trim().toLocaleLowerCase() === wanted)?.category) || null;
}

/** The fields for something that exists: an entry, a draft or the template of a recurring expense. */
export function fieldsOf(body: ExpenseBody, date: string, groupCurrency: string, lang: 'de' | 'en'): ExpenseFields {
  const decimals = decimalsOf(body.currency);
  const typed = (rows: { user_id: number; value?: number | null }[], write: (value: number) => string): Typed =>
    Object.fromEntries(rows.map((row) => [row.user_id, write(row.value ?? 0)]));
  const several = body.payers.length > 1;
  return {
    title: body.title,
    note: body.note ?? '',
    category: body.category,
    date,
    amount: writeAmount(body.amount_cents, lang, decimals),
    currency: body.currency,
    rateBy: body.rate ? 'rate' : body.total_cents ? 'total' : 'day',
    rate: (body.rate ?? '').replace('.', lang === 'de' ? ',' : '.'),
    total: body.total_cents ? writeAmount(body.total_cents, lang, decimalsOf(groupCurrency)) : '',
    payer: several ? null : body.payers[0].user_id,
    paid: several ? typed(body.payers.map((p) => ({ user_id: p.user_id, value: p.amount_cents })), (v) => writeAmount(v, lang, decimals)) : {},
    method: body.method,
    people: body.shares.map((share) => share.user_id),
    values:
      body.method === 'equal'
        ? NO_VALUES
        : {
            ...NO_VALUES,
            [body.method]: typed(body.shares, (v) => (body.method === 'amounts' ? writeAmount(v, lang, decimals) : writeHundredths(v, lang))),
          },
  };
}

/** What was entered for a saved expense: a rate the server looked up is not part of it. */
export function bodyOf(entry: Entry): ExpenseBody {
  return {
    title: entry.title,
    note: entry.note,
    category: entry.category,
    amount_cents: entry.amount_cents,
    currency: entry.currency,
    ...(entry.rate_source === 'manual' ? { rate: entry.rate } : {}),
    ...(entry.rate_source === 'total' ? { total_cents: entry.total_cents } : {}),
    payers: entry.payers.map(({ user_id, amount_cents }) => ({ user_id, amount_cents })),
    method: entry.method,
    shares: entry.shares.map(({ user_id, value }) => (entry.method === 'equal' ? { user_id } : { user_id, value })),
  };
}

/** Whether a saved expense says what this one does: the same request arrived earlier, before it was changed. */
export function saysTheSame(entry: Entry, body: ExpenseBody, date: string): boolean {
  const plain = (b: ExpenseBody) =>
    JSON.stringify([
      b.title.trim(), b.note?.trim() || null, b.category, b.amount_cents, b.currency, Number(b.rate ?? 0), b.total_cents ?? 0, b.method,
      b.payers.map((p) => [p.user_id, p.amount_cents]).sort((x, y) => x[0] - y[0]),
      b.shares.map((s) => [s.user_id, s.value ?? 0]).sort((x, y) => x[0] - y[0]),
    ]);
  return entry.date === date && plain(bodyOf(entry)) === plain(body);
}

/** The typed values that count, or null if one of them cannot be read. */
function readValues(typed: Typed, read: (text: string) => number | null): Map<number, number> | null {
  const values = new Map<number, number>();
  for (const [id, text] of Object.entries(typed)) {
    if (text.trim() === '') continue;
    const value = read(text);
    if (value === null) return null;
    if (value > 0) values.set(Number(id), value);
  }
  return values;
}

/** Whether what stands in a field of an amount can be right; also while somebody is still adding up. */
export const isAmount = (text: string | undefined, currency: string): boolean => isAmountSoFar(text ?? '', decimalsOf(currency));

const sum = (values: ReadonlyMap<number, number>) => [...values.values()].reduce((all, value) => all + value, 0);

/** Reads one method's fields: the weights by which it is divided, and what is wrong with them. */
function readShares(fields: ExpenseFields, amount: number | null): { weights: Map<number, number>; problem: Problem | null } {
  const { method } = fields;
  if (method === 'equal') {
    const weights = new Map(fields.people.map((id) => [id, 1]));
    return { weights, problem: weights.size === 0 ? { field: 'people', code: 'missing' } : null };
  }
  const read = method === 'amounts' ? (text: string) => readAmount(text, decimalsOf(fields.currency)) : readHundredths;
  const weights = readValues(fields.values[method], read);
  if (!weights) return { weights: new Map(), problem: { field: 'values', code: 'invalid' } };
  if (method === 'shares') return { weights, problem: weights.size === 0 ? { field: 'values', code: 'missing' } : null };
  const whole = method === 'percent' ? PERCENT_TOTAL : (amount ?? 0);
  const left = whole - sum(weights);
  return { weights, problem: left !== 0 ? { field: 'values', code: 'open', left } : null };
}

/** `dayRate`: the rate of the entry's day, null if there is none, undefined if it is not known (offline). */
export function readExpense(fields: ExpenseFields, groupCurrency: string, dayRate?: string | null): Reading {
  const problems: Problem[] = [];
  const foreign = fields.currency !== groupCurrency;
  const decimals = decimalsOf(fields.currency);

  const read = readAmount(fields.amount, decimals);
  const amount = read !== null && read > 0 ? read : null;
  if (amount === null) problems.push({ field: 'amount', code: fields.amount.trim() === '' ? 'missing' : 'invalid' });
  const title = fields.title.trim();
  if (!title) problems.push({ field: 'title', code: 'missing' });

  let total = foreign ? null : amount;
  let rate: string | null = null;
  let charged: number | null = null;
  if (foreign && fields.rateBy === 'total') {
    charged = readAmount(fields.total, decimalsOf(groupCurrency));
    if (!charged || charged > MAX_TOTAL) problems.push({ field: 'total', code: fields.total.trim() === '' ? 'missing' : 'invalid' });
    else total = charged;
  } else if (foreign) {
    rate = fields.rateBy === 'rate' ? readRate(fields.rate) : (dayRate ?? null);
    if (fields.rateBy === 'rate' && !rate) problems.push({ field: 'rate', code: fields.rate.trim() === '' ? 'missing' : 'invalid' });
    if (fields.rateBy === 'day' && dayRate === null) problems.push({ field: 'rate', code: 'missing' });
    if (rate && amount !== null) total = convert(amount, fields.currency, rate, groupCurrency);
  }
  if (total !== null && (total === 0 || total > MAX_TOTAL)) problems.push({ field: 'amount', code: 'invalid' });

  let payers = new Map<number, number>();
  if (fields.payer !== null) payers = new Map([[fields.payer, amount ?? 0]]);
  else {
    const paid = readValues(fields.paid, (text) => readAmount(text, decimals));
    if (!paid) problems.push({ field: 'payers', code: 'invalid' });
    else {
      payers = paid;
      const left = (amount ?? 0) - sum(paid);
      if (left !== 0) problems.push({ field: 'payers', code: 'open', left });
    }
  }

  const { weights, problem } = readShares(fields, amount);
  if (problem) problems.push(problem);

  // Before there is an amount, nothing is left of it either
  const leftOf = (field: 'payers' | 'values') => {
    const found = problems.find((p) => p.field === field && p.code === 'open');
    return found?.code === 'open' && (amount !== null || (field === 'values' && fields.method === 'percent')) ? found.left : 0;
  };

  const known = total ?? amount;
  const shares = known && (!problem || problem.code === 'missing') ? divide(known, weights, fields.date) : new Map<number, number>();
  const body: ExpenseBody | null =
    problems.length > 0
      ? null
      : {
          title,
          note: fields.note.trim() || null,
          category: fields.category,
          amount_cents: amount!,
          currency: fields.currency,
          ...(foreign && fields.rateBy === 'rate' ? { rate } : {}),
          ...(foreign && charged ? { total_cents: charged } : {}),
          payers: [...payers].map(([user_id, amount_cents]) => ({ user_id, amount_cents })),
          method: fields.method,
          shares: [...weights].map(([user_id, value]) => (fields.method === 'equal' ? { user_id } : { user_id, value })),
        };
  return { body, problem: problems[0] ?? null, open: { payers: leftOf('payers'), values: leftOf('values') }, amount, total, shares, currency: total === null ? fields.currency : groupCurrency };
}

/** What is left goes in equal parts to everyone without a value ("the rest is for the two of you"). */
export function spreadRest(left: number, typed: Typed, people: number[], write: (value: number) => string, day: string): Typed {
  const empty = people.filter((id) => !typed[id]?.trim());
  if (left <= 0 || empty.length === 0) return typed;
  const parts = divide(left, new Map(empty.map((id) => [id, 1])), day);
  return { ...typed, ...Object.fromEntries([...parts].filter(([, value]) => value > 0).map(([id, value]) => [id, write(value)])) };
}

/** What an entry changes for one person, in the group's currency: above 0 they get money, below 0 they owe it. */
export function effectOn(entry: Pick<Entry, 'payers' | 'shares'>, person: number): number {
  const of = (rows: { user_id: number; total_cents: number }[]) => rows.find((row) => row.user_id === person)?.total_cents ?? 0;
  return of(entry.payers) - of(entry.shares);
}

export const isInvolved = (entry: Pick<Entry, 'payers' | 'shares'>, person: number): boolean =>
  [...entry.payers, ...entry.shares].some((row) => row.user_id === person);
