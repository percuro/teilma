/** The history of a group in words: what happened, and for a change what stood there before. */
import type { Messages } from '../i18n';
import type { Format } from './format';
import type { AuditEntry } from './types';

export interface Change {
  label: string;
  from: string;
  to: string;
}

export interface Told {
  what: string;
  changes: Change[];
  /** Entered by itself (a recurring expense), or by another app with a key: its name */
  automatic: boolean;
  source: string | null;
  /** The entry it is about, to look at it */
  entryId: number | null;
}

interface Tools {
  t: Messages;
  f: Format;
  /** Of the group */
  currency: string;
  name: (id: number) => string;
}

type Facts = Record<string, unknown>;

const isFacts = (value: unknown): value is Facts => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Whose parts changed; who stands on both sides with the same amount is left out. */
function partChanges(before: unknown, after: unknown, label: (name: string) => string, { t, f, currency, name }: Tools): Change[] {
  const [old, now] = [isFacts(before) ? before : {}, isFacts(after) ? after : {}];
  const say = (cents: unknown) => (typeof cents === 'number' && cents !== 0 ? f.money(cents, currency) : t.history.nothing);
  return [...new Set([...Object.keys(old), ...Object.keys(now)])]
    .filter((id) => (old[id] ?? 0) !== (now[id] ?? 0))
    .map((id) => ({ label: label(name(Number(id))), from: say(old[id]), to: say(now[id]) }));
}

/** `facts` says in which currency an amount is */
function valueText(field: string, value: unknown, facts: Facts, { t, f, currency }: Tools): string {
  if (value === null || value === undefined || value === '') return t.history.nothing;
  switch (field) {
    case 'date':
    case 'starts_on':
    case 'ends_on':
      return f.date(String(value));
    case 'category':
      return (t.categories as Record<string, string>)[String(value)] ?? String(value);
    case 'amount_cents':
      return f.money(Number(value), String(facts.currency));
    case 'total_cents':
      return f.money(Number(value), currency);
    case 'rate':
      return f.number(Number(value));
    case 'method':
      return (t.form.methods as Record<string, string>)[String(value)] ?? String(value);
    case 'unit':
      return (t.recurring.units as Record<string, (count: number) => string>)[String(value)]?.(1) ?? String(value);
    default:
      return String(value);
  }
}

function changesOf(diff: Facts, tools: Tools): Change[] {
  const { t } = tools;
  if (!isFacts(diff.before) || !isFacts(diff.after)) return [];
  // Only what changed stands on both sides: an amount without a currency is in the one that stayed
  const stayed = { currency: diff.currency ?? tools.currency };
  const [before, after]: [Facts, Facts] = [{ ...stayed, ...diff.before }, { ...stayed, ...diff.after }];
  const changes: Change[] = [];
  for (const field of new Set([...Object.keys(diff.before), ...Object.keys(diff.after)])) {
    if (field === 'payers') changes.push(...partChanges(before.payers, after.payers, t.history.paidOf, tools));
    else if (field === 'shares') changes.push(...partChanges(before.shares, after.shares, t.history.shareOf, tools));
    // In the group's own currency both amounts are the same: once is enough
    else if (field === 'total_cents' && before.total_cents === before.amount_cents && after.total_cents === after.amount_cents) continue;
    else if (field in t.history.fields) {
      changes.push({ label: t.history.fields[field], from: valueText(field, before[field], before, tools), to: valueText(field, after[field], after, tools) });
    }
  }
  return changes;
}

function subject(diff: Facts, { t, name }: Tools): string {
  if (diff.kind === 'payment') return t.history.paymentTitle(name(Number(diff.from)), name(Number(diff.to)));
  return t.history.quoted(String(diff.title ?? ''));
}

export function tell(audit: AuditEntry, tools: Tools): Told {
  const { t } = tools;
  const diff = audit.diff ?? {};
  const words = { entry: t.history.entry, receipt: t.history.receipt, recurring: t.history.recurring }[audit.entity];
  const what = words?.[audit.action]?.(subject(diff, tools));
  const about = audit.entity === 'entry' ? audit.entity_id : audit.entity === 'receipt' && typeof diff.entry === 'number' ? diff.entry : null;
  return {
    what: what ?? sayAboutGroup(audit, diff, tools),
    changes: audit.action === 'update' ? changesOf(diff, tools) : [],
    automatic: diff.recurring === true,
    // Where a whole group was taken over from is said with it
    source: typeof diff.source === 'string' && audit.action !== 'import' ? diff.source : null,
    entryId: about,
  };
}

/** Members, invitations and settings. */
function sayAboutGroup(audit: AuditEntry, diff: Facts, { t, f, name }: Tools): string {
  const h = t.history.group;
  const person = typeof diff.display_name === 'string' ? diff.display_name : name(audit.entity_id);
  if (audit.entity === 'member') {
    if (audit.action === 'create') return h.joined(person);
    if (audit.action === 'claim') return h.claimed(person);
    if (audit.action === 'delete' || diff.active === false) return h.left(person);
    if (typeof diff.role === 'string') return diff.role === 'admin' ? h.madeAdmin(person) : h.noAdmin(person);
    return h.memberChanged(person);
  }
  if (audit.entity === 'invite') return audit.action === 'delete' ? h.inviteGone : h.invited;
  if (audit.entity === 'link') return audit.action === 'delete' ? h.linkGone : h.link;
  if (audit.entity === 'group' && audit.action === 'import') return h.imported(String(diff.source), Number(diff.entries));
  if (audit.entity === 'group' && audit.action === 'update') {
    if (typeof diff.name === 'string') return h.renamed(diff.name);
    if (typeof diff.currency === 'string') return h.currency(f.currency(diff.currency));
    if (typeof diff.simplify === 'boolean') return diff.simplify ? h.simplified : h.direct;
    if ('timezone' in diff) return h.timezone;
    if ('default_split' in diff) return h.usual;
  }
  return audit.entity === 'group' && audit.action === 'create' ? h.created : h.other;
}
