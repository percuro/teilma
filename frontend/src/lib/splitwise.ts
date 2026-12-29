/**
 * Reads the table Splitwise exports for a group ("Export as spreadsheet"), for taking it over into an
 * empty group. A row says for everyone what they paid minus what they owe; who paid how much of it is not
 * in the file. So the one with the largest plus counts as whoever paid the rest: all balances come out the
 * same, only an expense several people paid for may name fewer of them.
 *
 *   Date,Description,Category,Cost,Currency,Ann,Bob
 *   2025-01-03,Groceries,Groceries,30.00,EUR,20.00,-20.00
 *   2025-01-09,Bob paid Ann,Payment,20.00,EUR,-20.00,20.00
 *
 * The words are in the language of whoever exports, the columns are not: they are told by their position.
 */
import type { Category } from './expense';
import { decimalsOf, GROUP_CURRENCIES, MAX_TOTAL } from './split';

/** The position in `names`, and cents */
export type Part = [number, number];

export interface TakenEntry {
  kind: 'expense' | 'payment';
  date: string;
  title: string | null;
  category: Category;
  payers: Part[];
  shares: Part[];
}

export interface Taken {
  currency: string;
  /** Entries in other currencies: a group counts in one, and there are no rates in the file */
  others: { currency: string; count: number }[];
  names: string[];
  entries: TakenEntry[];
  /** Rows that say nothing or do not add up: their line in the file, and what they are called */
  skipped: { line: number; title: string }[];
}

/** As many as the server takes at once (backend: schemas/imports.py) */
export const MAX_ENTRIES = 2000;

/** Date, description, category, cost, currency; the people follow */
const FIRST_PERSON = 5;
const TITLE_LENGTH = 120;
const NAME_LENGTH = 80;
const EARLIEST = '2000-01-01';

const PAYMENT = ['payment', 'zahlung', 'paiement', 'pago', 'pagamento', 'betaling'];

const CATEGORY_WORDS: Partial<Record<Category, string[]>> = {
  groceries: ['groceries', 'food and drink', 'lebensmittel'],
  eating_out: ['dining out', 'liquor', 'restaurant'],
  household: ['household supplies', 'furniture', 'maintenance', 'cleaning', 'electronics', 'pets', 'home', 'services', 'haushalt'],
  rent: ['rent', 'mortgage', 'miete'],
  utilities: ['utilities', 'electricity', 'heat/gas', 'tv/phone/internet', 'trash', 'water', 'strom'],
  transport: ['transportation', 'bicycle', 'bus/train', 'car', 'gas/fuel', 'parking', 'taxi', 'auto'],
  travel: ['hotel', 'plane', 'reise'],
  leisure: ['entertainment', 'games', 'movies', 'music', 'sports'],
  children: ['childcare', 'education'],
  health: ['medical expenses'],
  gifts: ['gifts', 'geschenke'],
};
const CATEGORY_OF = new Map(Object.entries(CATEGORY_WORDS).flatMap(([category, words]) => words.map((word) => [word, category as Category])));

/** Rows of cells with the line each starts at; quotes may hold commas, quotes and line breaks. */
export function readCsv(text: string): { line: number; cells: string[] }[] {
  const plain = text.replace(/^\ufeff/, '');
  // Saved again by a spreadsheet in a language with a decimal comma
  const head = plain.slice(0, plain.search(/[\r\n]|$/));
  const separator = head.split(';').length > head.split(',').length ? ';' : ',';
  const rows: { line: number; cells: string[] }[] = [];
  let [cells, cell, quoted, line, started] = [[] as string[], '', false, 1, 1];
  const endRow = () => {
    cells.push(cell);
    if (cells.some((one) => one.trim() !== '')) rows.push({ line: started, cells });
    [cells, cell] = [[], ''];
  };
  for (let i = 0; i < plain.length; i++) {
    const char = plain[i];
    if (char === '\n') line++;
    if (quoted) {
      if (char !== '"') cell += char;
      else if (plain[i + 1] === '"') cell += plain[++i];
      else quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === separator) [cells, cell] = [[...cells, cell], ''];
    else if (char === '\n') {
      endRow();
      started = line;
    } else if (char !== '\r') cell += char;
  }
  endRow();
  return rows;
}

/** "-1234.5" in the smallest unit of the currency; null: not a number */
function centsOf(text: string | undefined, currency: string): number | null {
  const plain = (text ?? '').replace(/[\s\u00a0\u202f]/g, '').replace(/,(?=\d{3}(,\d{3})*\.)/g, '').replace(',', '.');
  if (!/^-?\d{1,12}(\.\d{1,6})?$/.test(plain)) return null;
  return Math.round(Number(plain) * 10 ** decimalsOf(currency));
}

const sum = (parts: Part[]) => parts.reduce((all, [, cents]) => all + cents, 0);

/** Who paid and whose share is what, from what everyone gets or owes; null: it does not add up. */
function divide(cost: number, nets: number[]): Pick<TakenEntry, 'payers' | 'shares'> | null {
  const largest = nets.indexOf(Math.max(...nets));
  const others: Part[] = nets.flatMap((net, i): Part[] => (net > 0 && i !== largest ? [[i, net]] : []));
  const owed: Part[] = nets.flatMap((net, i): Part[] => (net < 0 ? [[i, -net]] : []));
  if (nets[largest] <= 0 || owed.length === 0) return null;
  // Every amount in the file is rounded: a few cents over belong to nobody in particular
  if (Math.abs(nets.reduce((all, net) => all + net, 0)) > nets.length) return null;
  const over = sum(owed) - cost;
  if (over > nets.length) return null;
  if (over > 0) owed.sort((a, b) => b[1] - a[1])[0][1] -= over;
  const paid = cost - sum(others);
  const own = cost - sum(owed);
  if (paid <= 0 || owed[0][1] <= 0) return null;
  return { payers: [[largest, paid], ...others], shares: own > 0 ? [[largest, own], ...owed] : owed };
}

/** null: this is not such a table. What is dated after `latest` is left out: the server does not take it. */
export function readSplitwise(text: string, latest = '9999-12-31'): Taken | null {
  const [head, ...rows] = readCsv(text);
  const names = head?.cells.slice(FIRST_PERSON).map((name) => name.trim().slice(0, NAME_LENGTH)) ?? [];
  while (names.at(-1) === '') names.pop();
  if (names.length < 1 || names.some((name) => name === '')) return null;

  // The last row holds the balances and has no cost
  const costly = rows.filter(({ cells }) => cells[3]?.trim());
  const counts = new Map<string, number>();
  for (const { cells } of costly) {
    const code = (cells[4] ?? '').trim().toUpperCase();
    counts.set(code, (counts.get(code) ?? 0) + 1);
  }
  const byCount = [...counts].sort((a, b) => b[1] - a[1]);
  const currency = byCount.find(([code]) => GROUP_CURRENCIES.includes(code))?.[0];
  if (!currency) return null;

  const entries: TakenEntry[] = [];
  const skipped: Taken['skipped'] = [];
  for (const { line, cells } of costly) {
    if (cells[4].trim().toUpperCase() !== currency) continue;
    const [date, title, word] = cells.map((cell) => cell.trim());
    const cost = centsOf(cells[3], currency);
    const nets = names.map((_, i) => (cells[FIRST_PERSON + i]?.trim() ? centsOf(cells[FIRST_PERSON + i], currency) : 0));
    const known = cost !== null && cost > 0 && cost <= MAX_TOTAL && nets.every((net) => net !== null) && /^\d{4}-\d\d-\d\d$/.test(date) && date >= EARLIEST && date <= latest;
    const parts = known ? divide(cost, nets) : null;
    if (!parts) {
      skipped.push({ line, title });
      continue;
    }
    const { payers, shares } = parts;
    const payment = PAYMENT.includes(word.toLowerCase()) && payers.length === 1 && shares.length === 1 && shares[0][0] !== payers[0][0];
    entries.push({
      kind: payment ? 'payment' : 'expense',
      date,
      title: payment ? null : [...(title || word || 'Splitwise')].slice(0, TITLE_LENGTH).join(''),
      category: payment ? 'other' : (CATEGORY_OF.get(word.toLowerCase()) ?? 'other'),
      ...parts,
    });
  }
  return { currency, others: byCount.filter(([code]) => code !== currency).map(([code, count]) => ({ currency: code, count })), names, entries, skipped };
}

/** What everyone gets or owes in the end, by position: the figures to compare with the other app. */
export function balancesOf({ names, entries }: Pick<Taken, 'names' | 'entries'>): number[] {
  const balances = names.map(() => 0);
  for (const { payers, shares } of entries) {
    for (const [i, cents] of payers) balances[i] += cents;
    for (const [i, cents] of shares) balances[i] -= cents;
  }
  return balances;
}

/** Who of the group a name in the file is likely to be: the same name, or the same first one if it is the only. */
export function guessPerson<M extends { user_id: number; display_name: string }>(name: string, members: readonly M[]): M | undefined {
  const plain = (text: string) => text.trim().toLocaleLowerCase();
  const first = (text: string) => plain(text).split(/\s+/)[0];
  const near = members.filter((member) => first(member.display_name) === first(name));
  return members.find((member) => plain(member.display_name) === plain(name)) ?? (near.length === 1 ? near[0] : undefined);
}
