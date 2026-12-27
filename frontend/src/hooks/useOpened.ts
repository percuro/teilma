import { useState } from 'react';
import { ApiError } from '../lib/api';

interface Versioned {
  id: number;
  version: number;
}

interface QueryLike<T> {
  data: T | undefined;
  isFetching: boolean;
  refetch: () => Promise<{ data: T | undefined }>;
}

interface Opened<T> {
  /** What the form starts from; undefined until it is loaded */
  opened: T | undefined;
  /** Start again from what stands there now */
  reload: () => void;
  /** Someone else saved it since: known from a refetch, or because saving was refused */
  outdated: (save: { isPending: boolean; isSuccess: boolean; error: unknown }) => boolean;
}

/**
 * A form for something saved starts from one version of it and keeps that while the list behind it is
 * loaded again: what someone else changes meanwhile neither disappears nor overwrites what is typed.
 */
export function useOpened<T extends Versioned>(query: QueryLike<T>): Opened<T> {
  const [opened, setOpened] = useState<T>();
  // The first time only what the server says now counts, not what the list remembered
  if (!opened && query.data && !query.isFetching) setOpened(query.data);
  return {
    opened,
    reload: () => void query.refetch().then(({ data }) => data && setOpened(data)),
    outdated: (save) =>
      (save.error instanceof ApiError && save.error.code === 'changed_meanwhile' && opened?.version === query.data?.version)
      || (!save.isPending && !save.isSuccess && !!query.data && !!opened && query.data.version !== opened.version),
  };
}
