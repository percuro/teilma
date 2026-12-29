import { EntryRow } from '../components/EntryRow';
import { queryState } from '../components/queryState';
import { Sheet } from '../components/Sheet';
import { useFormat } from '../hooks/useFormat';
import { useEntries } from '../hooks/useGroupData';
import { usePeople } from '../hooks/usePeople';
import { useSession } from '../hooks/useSession';
import { useT } from '../i18n';
import { sinceEven } from '../lib/why';

interface WhySheetProps {
  balance: number;
  currency: string;
  onClose: () => void;
}

/** Where the own balance comes from: what changed it since it was even the last time. */
export function WhySheet({ balance, currency, onClose }: WhySheetProps) {
  const t = useT();
  const b = t.balances;
  const f = useFormat();
  const me = useSession();
  const people = usePeople();
  const list = useEntries('');
  const { entries, even } = sinceEven(list.data?.pages.flatMap((page) => page.items) ?? [], me.id, balance);
  const text = even ? b.whySince(f.date(even.date)) : list.hasNextPage ? b.whyLatest : b.whyAlways;
  return (
    <Sheet name={balance > 0 ? b.youGet : b.youOwe} title={f.money(balance, currency)} text={list.data && text} onClose={onClose}>
      {queryState([list], !!list.data) ?? (
        <ul className="group">
          {entries.map((entry) => <EntryRow key={entry.id} entry={entry} currency={currency} me={me.id} people={people} />)}
        </ul>
      )}
      {!even && list.hasNextPage && (
        <button type="button" className="button wide" onClick={() => void list.fetchNextPage()} disabled={list.isFetchingNextPage}>{t.history.more}</button>
      )}
    </Sheet>
  );
}
