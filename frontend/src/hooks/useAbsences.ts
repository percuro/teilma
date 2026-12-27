import { useQueryClient } from '@tanstack/react-query';
import { useT } from '../i18n';
import type { Absence } from '../lib/types';
import { boardKey, useBoard } from './useBoard';
import { useFormat } from './useFormat';
import { useGroupId } from './useGroupData';

/** Who is away now or later, in the order of the days; what is over stays in the export only. */
export function useAbsences() {
  const a = useT().group.away;
  const format = useFormat();
  const b = useBoard();
  return {
    ready: !!b.board,
    today: b.today,
    members: b.members.filter((m) => m.active),
    entries: (b.board?.absences ?? []).filter((absence) => absence.to_on >= b.today),
    name: (absence: Absence) =>
      absence.user_id === null ? a.everyoneShort : (b.members.find((m) => m.user_id === absence.user_id)?.display_name ?? '?'),
    days: (absence: Absence) => a.days(format.short(absence.from_on), format.short(absence.to_on)),
    running: (absence: Absence) => absence.from_on <= b.today,
  };
}

export type Absences = ReturnType<typeof useAbsences>;

/** Where absences are written, and what to load again afterwards. */
export function useAbsencePath() {
  const gid = useGroupId();
  const queryClient = useQueryClient();
  return {
    base: `/v1/groups/${gid}/absences`,
    refresh: () => queryClient.invalidateQueries({ queryKey: boardKey(gid) }),
  };
}
