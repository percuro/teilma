import { Link } from 'react-router-dom';
import { Avatar } from '../components/Avatar';
import { Effect } from '../components/Effect';
import { ChevronRightIcon } from '../components/Icons';
import { queryState } from '../components/queryState';
import { SettingGroup } from '../components/SettingRow';
import { useFormat } from '../hooks/useFormat';
import { useBalances, useGroup } from '../hooks/useGroupData';
import { useOpenSheet } from '../hooks/useOpenSheet';
import { usePeople } from '../hooks/usePeople';
import { useSession } from '../hooks/useSession';
import { useT } from '../i18n';
import type { Balances, Group, Transfer } from '../lib/types';
import { SettleSheet } from './SettleSheet';

/** Who gets and who owes, and the payments after which nobody does any more. */
export function BalancesPage() {
  const t = useT();
  const group = useGroup();
  const balances = useBalances();
  return (
    <>
      <h1>{t.balances.title}</h1>
      {queryState([group, balances], !!group.data && !!balances.data) ?? <View group={group.data!} balances={balances.data!} />}
    </>
  );
}

const sheetOf = (transfer: Transfer) => `${transfer.from_user_id}-${transfer.to_user_id}`;

function View({ group, balances }: { group: Group; balances: Balances }) {
  const b = useT().balances;
  const me = useSession();
  const people = usePeople();
  const f = useFormat();
  const [open, show] = useOpenSheet();
  const own = (transfer: Transfer) => transfer.from_user_id === me.id || transfer.to_user_id === me.id;
  const transfers = [...balances.transfers].sort((a, z) => Number(own(z)) - Number(own(a)));
  const opened = transfers.find((transfer) => sheetOf(transfer) === open);
  const [mine] = balances.people.filter((person) => person.user_id === me.id);
  const others = balances.people.filter((person) => person.user_id !== me.id && (people.member(person.user_id)?.active || person.balance_cents !== 0));
  const titleOf = ({ from_user_id: from, to_user_id: to }: Transfer) =>
    from === me.id ? b.youTo(people.fullName(to)) : to === me.id ? b.toYou(people.fullName(from)) : `${people.fullName(from)} → ${people.fullName(to)}`;
  return (
    <>
      <section className="card feature stand">
        {!mine || mine.balance_cents === 0 ? <p className="fig"><b>{transfers.length > 0 ? b.youEven : b.empty}</b></p> : (
          <dl className="sums">
            <div><dt>{mine.balance_cents > 0 ? b.youGet : b.youOwe}</dt><dd className="fig"><b>{f.money(mine.balance_cents, balances.currency)}</b></dd></div>
          </dl>
        )}
        <p className="sub">
          {transfers.length === 0 ? b.emptyText : mine && b.paidAndShare(f.money(mine.paid_cents, balances.currency), f.money(mine.share_cents, balances.currency))}
        </p>
      </section>
      {transfers.length > 0 && (
        <>
          <SettingGroup title={b.transfers}>
            {transfers.map((transfer) => (
              <li key={sheetOf(transfer)}>
                <button type="button" className="row" onClick={() => show(sheetOf(transfer))}>
                  <span className="row-icon"><Avatar member={people.member(transfer.from_user_id === me.id ? transfer.to_user_id : transfer.from_user_id)} /></span>
                  <span className="main">
                    <span className="title">{titleOf(transfer)}</span>
                    {transfer.from_user_id === me.id && <span className="meta">{b.pay}</span>}
                  </span>
                  <span className="effect"><b>{f.money(transfer.amount_cents, balances.currency)}</b></span>
                  <ChevronRightIcon />
                </button>
              </li>
            ))}
          </SettingGroup>
          <p className="hint">{balances.simplify ? b.simplified : b.direct}</p>
        </>
      )}
      {others.length > 0 && (
        <SettingGroup title={b.everyone}>
          {[...(mine ? [mine] : []), ...others].map((person) => (
            <li key={person.user_id}>
              <div className="row">
                <span className="row-icon"><Avatar member={people.member(person.user_id)} me={person.user_id === me.id} /></span>
                <span className="main">
                  <span className="title">{people.name(person.user_id)}</span>
                  <span className="meta">{b.paidShare(f.money(person.paid_cents, balances.currency), f.money(person.share_cents, balances.currency))}</span>
                </span>
                <Effect cents={person.balance_cents} currency={balances.currency} other={person.user_id !== me.id} />
              </div>
            </li>
          ))}
        </SettingGroup>
      )}
      {group.members.length > 1 && <Link className="button wide" to={`/g/${group.id}/pay`} viewTransition>{b.enter}</Link>}
      {opened && <SettleSheet transfer={opened} currency={balances.currency} onClose={() => show(null)} />}
    </>
  );
}
