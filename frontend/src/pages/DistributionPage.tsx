import { useState, type CSSProperties } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Avatar } from '../components/Avatar';
import { CompletionRows } from '../components/CompletionRows';
import { queryState } from '../components/queryState';
import { useBoard } from '../hooks/useBoard';
import { groupKey, useGroup, useGroupId } from '../hooks/useGroupData';
import { useSession } from '../hooks/useSession';
import { useT } from '../i18n';
import { apiFetch } from '../lib/api';
import type { Distribution } from '../lib/types';

const PERIODS = [
  ['weeks4', 28],
  ['months3', 91],
] as const;

/**
 * Who did what lately: a bar per member in the order of the household, never ranked, and the
 * entries themselves. For an overview, not for comparing.
 */
export function DistributionPage() {
  const t = useT();
  const d = t.distribution;
  const gid = useGroupId();
  const me = useSession();
  const group = useGroup();
  const { board } = useBoard();
  const [days, setDays] = useState<number>(28);
  const [listId, setListId] = useState<number | null>(null);
  // Whose entries the list below shows; the bars always show everyone
  const [userId, setUserId] = useState<number | null>(null);
  const query = useQuery({
    queryKey: [...groupKey(gid), '/distribution', days, listId, userId],
    queryFn: () => {
      const params = new URLSearchParams({ days: String(days) });
      if (listId) params.set('list_id', String(listId));
      if (userId) params.set('user_id', String(userId));
      return apiFetch<Distribution>(`/v1/groups/${gid}/distribution?${params}`);
    },
    // Switching the person keeps the bars in place while the entries load
    placeholderData: (previous) => previous,
  });
  const state = queryState([query, group], !!query.data && !!group.data);
  const members = new Map(group.data?.members.map((m) => [m.user_id, m]) ?? []);
  const most = Math.max(1, ...(query.data?.shares.map((s) => s.done) ?? []));
  const chosen = userId ? members.get(userId)?.display_name ?? '?' : null;

  return (
    <>
      <h1>{d.title}</h1>
      <div className="chips" role="group" aria-label={d.period}>
        {PERIODS.map(([key, value]) => (
          <button key={key} type="button" className="chip" aria-pressed={days === value} onClick={() => setDays(value)}>
            {d[key]}
          </button>
        ))}
      </div>
      {board && board.lists.length > 1 && (
        <label className="field mt-1">
          <span>{d.list}</span>
          <select value={listId ?? ''} onChange={(e) => setListId(e.target.value ? Number(e.target.value) : null)}>
            <option value="">{d.allLists}</option>
            {board.lists.map((list) => (
              <option key={list.id} value={list.id}>{list.name}</option>
            ))}
          </select>
        </label>
      )}
      {state ?? (
        <>
          <section className="card mt-1">
            <ul className="shares">
              {query.data!.shares.map((share) => {
                const member = members.get(share.user_id);
                const name = member?.display_name ?? '?';
                return (
                  <li key={share.user_id}>
                    <button
                      type="button"
                      className="share"
                      aria-pressed={userId === share.user_id}
                      onClick={() => setUserId(userId === share.user_id ? null : share.user_id)}
                    >
                      <span className="name">
                        <Avatar member={member} me={share.user_id === me.id} />
                        {name}
                      </span>
                      <span className="bar" aria-hidden="true">
                        <i style={{ '--share': `${Math.round((share.done / most) * 100)}%` } as CSSProperties} />
                      </span>
                      <span className="n">
                        {share.done}
                        <span className="sr-only"> {d.done}</span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
            <p className="hint mt-1">
              {d.notACompetition} {d.forOthers} {d.tapToFilter}
            </p>
          </section>
          <div className="row recent-head mt-1">
            <h2 className="label">{chosen ? d.recentOf(chosen) : d.recent}</h2>
            {chosen && (
              <button type="button" className="button" onClick={() => setUserId(null)}>
                {d.showAll}
              </button>
            )}
          </div>
          {query.data!.completions.length === 0 ? (
            <p className="empty">{chosen ? d.noneFor(chosen) : d.none}</p>
          ) : (
            <CompletionRows completions={query.data!.completions} />
          )}
        </>
      )}
    </>
  );
}
