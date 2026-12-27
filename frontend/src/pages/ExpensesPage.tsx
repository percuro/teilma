import { useEffect, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { CategoryIcon } from '../components/CategoryIcon';
import { EntryRow } from '../components/EntryRow';
import { ChevronRightIcon, RepeatIcon, SearchIcon, SlidersIcon } from '../components/Icons';
import { queryState } from '../components/queryState';
import { Sheet } from '../components/Sheet';
import { useDrafts } from '../hooks/useDrafts';
import { useFormat } from '../hooks/useFormat';
import { useBalances, useEntries, useGroup, useGroupId, useRecurring } from '../hooks/useGroupData';
import { useOpenSheet } from '../hooks/useOpenSheet';
import { usePeople } from '../hooks/usePeople';
import { useSession } from '../hooks/useSession';
import { useT } from '../i18n';
import { CATEGORIES } from '../lib/expense';
import { filterOf } from '../lib/filter';
import { queuedError } from '../lib/outbox';
import type { Entry, EntryPage, Group, Month } from '../lib/types';

/** What the group spent and paid back, newest first; on top what it means for whoever looks. */
export function ExpensesPage() {
  const t = useT();
  const [params] = useSearchParams();
  const filter = filterOf(params);
  const group = useGroup();
  const entries = useEntries(filter);
  const drafts = useDrafts(useGroupId());
  const [open, show] = useOpenSheet();
  const waiting = queryState([group, entries], !!group.data && !!entries.data);
  const pages = entries.data?.pages ?? [];
  const nothing = !filter && pages.every((page) => page.items.length === 0);
  return (
    <>
      <h1>{t.expenses.title}</h1>
      {waiting ?? (
        <>
          {nothing && drafts.length === 0 ? <Welcome group={group.data!} /> : <Stand />}
          <PausedNotice />
          {drafts.length > 0 && <Drafts drafts={drafts} />}
          {!nothing && <Search filter={filter} onFilter={() => show('filter')} />}
          {!nothing && <Months pages={pages} group={group.data!} sums={!filter} />}
          {!nothing && filter && pages[0]?.items.length === 0 && <p className="empty">{t.expenses.nothingFound}</p>}
          {entries.hasNextPage && (
            <button type="button" className="button wide" onClick={() => void entries.fetchNextPage()} disabled={entries.isFetchingNextPage}>{t.expenses.more}</button>
          )}
        </>
      )}
      {open === 'filter' && group.data && <FilterSheet onClose={() => show(null)} />}
    </>
  );
}

/** Nothing entered yet: what to do first. */
function Welcome({ group }: { group: Group }) {
  const e = useT().expenses;
  const alone = group.members.filter((member) => member.active).length < 2;
  return (
    <section className="card feature stand">
      <p className="fig"><b>{e.empty}</b></p>
      <p className="sub">{alone ? e.emptyAlone : e.emptyText}</p>
      <div className="button-row">
        {alone && <Link className="button primary" to={`/g/${group.id}/settings?open=invite`} viewTransition>{e.toPeople}</Link>}
        <Link className={alone ? 'button' : 'button primary'} to={`/g/${group.id}/new`} viewTransition>{e.add}</Link>
      </div>
    </section>
  );
}

function Stand() {
  const t = useT();
  const b = t.balances;
  const f = useFormat();
  const me = useSession();
  const gid = useGroupId();
  const balances = useBalances().data;
  if (!balances) return null;
  const mine = balances.people.find((person) => person.user_id === me.id)?.balance_cents ?? 0;
  return (
    <section className="card feature stand">
      {mine === 0 ? <p className="fig"><b>{b.youEven}</b></p> : (
        <dl className="sums">
          <div><dt>{mine > 0 ? b.youGet : b.youOwe}</dt><dd className="fig"><b>{f.money(mine, balances.currency)}</b></dd></div>
        </dl>
      )}
      {balances.transfers.length > 0 && <Link className="button" to={`/g/${gid}/balances`} viewTransition>{t.expenses.settle}</Link>}
    </section>
  );
}

function PausedNotice() {
  const e = useT().expenses;
  const gid = useGroupId();
  const stopped = useRecurring().data?.filter((item) => item.paused_at && item.pause_reason !== 'manual') ?? [];
  return stopped.map((item) => (
    <div className="notice" key={item.id}>
      <p className="m-0">{e.recurringPaused(item.expense.title)} <Link to={`/g/${gid}/recurring/${item.id}`} viewTransition>{e.recurringLook}</Link></p>
    </div>
  ));
}

/** Entered without a connection, or refused: only on this device so far. */
function Drafts({ drafts }: { drafts: ReturnType<typeof useDrafts> }) {
  const o = useT().offline;
  const f = useFormat();
  return (
    <section aria-label={o.waiting}>
      <h2 className="label">{o.waiting}</h2>
      <ul className="group">
        {drafts.map((draft) => {
          const refused = !!queuedError(draft);
          return (
            <li key={draft.id}>
              <Link className="row" to={`/g/${draft.groupId}/new?draft=${draft.id}`} viewTransition>
                <span className="row-icon"><CategoryIcon category={draft.action.category} /></span>
                <span className="main">
                  <span className="title">{draft.action.title}</span>
                  <span className="meta">{f.short(draft.action.date)} · {f.money(draft.action.amount_cents, draft.action.currency)}</span>
                </span>
                <span className={refused ? 'badge warn' : 'badge'}>{refused ? o.stateRefused : o.stateWaiting}</span>
                <ChevronRightIcon />
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Change what is looked for; the address keeps it, so that "back" from an entry finds the same list. */
function useFilter() {
  const [params, setParams] = useSearchParams();
  const change = (values: Record<string, string>) =>
    setParams((before) => {
      const next = new URLSearchParams(before);
      for (const [name, value] of Object.entries(values)) {
        if (value) next.set(name, value);
        else next.delete(name);
      }
      return next;
    }, { replace: true });
  return { params, change };
}

function Search({ filter, onFilter }: { filter: string; onFilter: () => void }) {
  const t = useT();
  const e = t.expenses;
  const gid = useGroupId();
  const people = usePeople();
  const { params, change } = useFilter();
  const asked = params.get('q') ?? '';
  const [text, setText] = useState(asked);
  const [known, setKnown] = useState(asked);
  // "Show everything" clears it from outside
  if (known !== asked) {
    setKnown(asked);
    if (asked !== text.trim()) setText(asked);
  }
  useEffect(() => {
    if (text.trim() === asked) return;
    const timer = setTimeout(() => change({ q: text.trim() }), 300);
    return () => clearTimeout(timer);
    // `change` is new with every render and always does the same
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, asked]);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    change({ q: text.trim() });
  };
  const category = params.get('category');
  const person = Number(params.get('person'));
  const chosen = [
    category && (t.categories as Record<string, string>)[category],
    person > 0 && people.fullName(person),
  ].filter(Boolean).join(', ');
  return (
    <>
      <form className="search-row" role="search" onSubmit={submit}>
        <label className="search">
          <SearchIcon />
          <span className="sr-only">{e.search}</span>
          <input type="search" value={text} placeholder={e.search} maxLength={120} autoComplete="off" enterKeyHint="search" onChange={(event) => setText(event.target.value)} />
        </label>
        <button type="button" className="icon-button" aria-label={e.filter} title={e.filter} onClick={onFilter}><SlidersIcon /></button>
        <Link className="icon-button" to={`/g/${gid}/recurring`} aria-label={t.recurring.title} title={t.recurring.title} viewTransition><RepeatIcon /></Link>
      </form>
      {filter && (
        <p className="filtered">
          {chosen && <span>{chosen}</span>}
          <button type="button" className="link-button" onClick={() => change({ q: '', category: '', person: '' })}>{e.clearFilter}</button>
        </p>
      )}
    </>
  );
}

function FilterSheet({ onClose }: { onClose: () => void }) {
  const t = useT();
  const e = t.expenses;
  const people = usePeople();
  const { params, change } = useFilter();
  const [category, setCategory] = useState(params.get('category') ?? '');
  const [person, setPerson] = useState(params.get('person') ?? '');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    change({ category, person, open: '' });
  };
  return (
    <Sheet name={e.filter} title={e.filterTitle} fields onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <label className="field">
          <span>{e.category}</span>
          <select value={category} onChange={(event) => setCategory(event.target.value)}>
            <option value="">{e.allCategories}</option>
            {CATEGORIES.map((name) => <option key={name} value={name}>{t.categories[name]}</option>)}
          </select>
        </label>
        <label className="field">
          <span>{e.person}</span>
          <select value={person} onChange={(event) => setPerson(event.target.value)}>
            <option value="">{e.everyone}</option>
            {people.all.map((member) => <option key={member.user_id} value={member.user_id}>{member.display_name}</option>)}
          </select>
        </label>
        <button type="submit" className="button primary">{e.filter}</button>
      </form>
    </Sheet>
  );
}

/** The entries under the month they belong to; what it cost only without a filter, because it counts the whole month. */
function Months({ pages, group, sums }: { pages: EntryPage[]; group: Group; sums: boolean }) {
  const e = useT().expenses;
  const f = useFormat();
  const me = useSession();
  const people = usePeople();
  const months = new Map<string, Entry[]>();
  for (const entry of pages.flatMap((page) => page.items)) {
    const month = entry.date.slice(0, 7);
    months.set(month, [...(months.get(month) ?? []), entry]);
  }
  const cost = new Map<string, Month>(pages.flatMap((page) => page.months).map((month) => [month.month, month]));
  return [...months].map(([month, entries]) => {
    const total = sums ? cost.get(month) : undefined;
    return (
      <section key={month} aria-labelledby={`month-${month}`}>
        <div className="label-row month">
          <h2 className="label" id={`month-${month}`}>{f.month(month)}</h2>
          {total && total.total_cents > 0 && <p>{e.monthTotal(f.money(total.total_cents, group.currency), f.money(total.my_share_cents, group.currency))}</p>}
        </div>
        <ul className="group">
          {entries.map((entry) => <EntryRow key={entry.id} entry={entry} currency={group.currency} me={me.id} people={people} />)}
        </ul>
      </section>
    );
  });
}
