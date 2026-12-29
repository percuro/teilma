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
import type { Balances, Group, PersonBalance, Transfer } from '../lib/types';
import { SettleSheet } from './SettleSheet';
import { WhySheet } from './WhySheet';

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
  // With the payments between people the figures add up to the balance
  const money = (cents: number) => f.money(cents, balances.currency);
  const figures = (person: PersonBalance, all: string, sent: (amount: string) => string, received: (amount: string) => string) =>
    [all, person.sent_cents > 0 && sent(money(person.sent_cents)), person.received_cents > 0 && received(money(person.received_cents))].filter(Boolean);
  return (
    <>
      <section className="card feature stand">
        {!mine || mine.balance_cents === 0 ? <p className="fig"><b>{transfers.length > 0 ? b.youEven : b.empty}</b></p> : (
          <dl className="sums">
            <div><dt>{mine.balance_cents > 0 ? b.youGet : b.youOwe}</dt><dd className="fig"><b>{money(mine.balance_cents)}</b></dd></div>
          </dl>
        )}
        <p className="sub">
          {transfers.length === 0 ? b.emptyText : mine && figures(mine, b.paidAndShare(money(mine.paid_cents), money(mine.share_cents)), b.iSent, b.iReceived).join(' ')}
        </p>
        {mine && mine.balance_cents !== 0 && <button type="button" className="button" onClick={() => show('why')}>{b.why}</button>}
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
                  <span className="effect"><b>{money(transfer.amount_cents)}</b></span>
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
                  <span className="meta">{figures(person, b.paidShare(money(person.paid_cents), money(person.share_cents)), b.sent, b.received).join(' · ')}</span>
                </span>
                <Effect cents={person.balance_cents} currency={balances.currency} other={person.user_id !== me.id} />
              </div>
            </li>
          ))}
        </SettingGroup>
      )}
      {group.members.length > 1 && <Link className="button wide" to={`/g/${group.id}/pay`} viewTransition>{b.enter}</Link>}
      {open === 'why' && mine && mine.balance_cents !== 0 && <WhySheet balance={mine.balance_cents} currency={balances.currency} onClose={() => show(null)} />}
      {opened && <SettleSheet transfer={opened} currency={balances.currency} onClose={() => show(null)} />}
    </>
  );
}
