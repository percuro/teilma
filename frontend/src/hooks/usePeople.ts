import { useMemo } from 'react';
import type { Member } from '../lib/types';
import { useT } from '../i18n';
import { useGroup } from './useGroupData';
import { useSession } from './useSession';

export interface People {
  /** Everyone who is or was in the group: whoever asks first, then by name */
  all: Member[];
  /** A name; whoever asks is "du", or "Du" at the start */
  name: (id: number) => string;
  /** The name also for whoever asks */
  fullName: (id: number) => string;
  member: (id: number) => Member | undefined;
}

export function usePeople(): People {
  const t = useT();
  const me = useSession();
  const members = useGroup().data?.members;
  return useMemo(() => {
    const all = [...(members ?? [])].sort(
      (a, b) => Number(b.user_id === me.id) - Number(a.user_id === me.id) || a.display_name.localeCompare(b.display_name),
    );
    const byId = new Map(all.map((member) => [member.user_id, member]));
    const fullName = (id: number) => byId.get(id)?.display_name ?? '?';
    return { all, fullName, name: (id) => (id === me.id ? t.effect.you : fullName(id)), member: (id) => byId.get(id) };
  }, [members, me.id, t]);
}
