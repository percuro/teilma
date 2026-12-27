import { Outlet } from 'react-router-dom';
import { isValidGroupId, useGroup, useGroupId } from '../hooks/useGroupData';
import { ApiError } from '../lib/api';
import { GroupNotFound } from './GroupNotFound';
import { queryState } from './queryState';

/** Around every page of a group: the group must exist and the person must be a member (the server answers 404 for both). */
export function GroupFrame() {
  const gid = useGroupId();
  const group = useGroup();

  const unknown = group.error instanceof ApiError && group.error.status === 404;
  if (!isValidGroupId(gid) || unknown) return <GroupNotFound />;
  // The group may come from the offline cache
  return queryState([group], !!group.data) ?? <Outlet />;
}
