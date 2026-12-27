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
  /** Counts up with every reload: the key of the form */
  round: number;
  /** Start again from what stands there now */
  reload: () => void;
  /** Someone else saved it since: known from a refetch, or because saving was refused */
  outdated: (save: { isPending: boolean; isSuccess: boolean; error: unknown }) => boolean;
}

/**
 * A form for something saved starts from one version of it and keeps that while the list behind it is
 * loaded again: what someone else changes meanwhile neither disappears nor overwrites what is typed.
 * `same` says that a newer version differs in nothing the form shows; it takes over without a word.
 */
export function useOpened<T extends Versioned>(query: QueryLike<T>, same?: (before: T, now: T) => boolean): Opened<T> {
  const [opened, setOpened] = useState<T>();
  const [round, setRound] = useState(0);
  // The first time only what the server says now counts, not what the list remembered
  if (!opened && query.data && !query.isFetching) setOpened(query.data);
  if (opened && query.data && query.data.version !== opened.version && same?.(opened, query.data)) setOpened(query.data);
  const reload = async () => {
    const { data } = await query.refetch();
    if (!data) return;
    setOpened(data);
    setRound((count) => count + 1);
  };
  return {
    opened,
    round,
    reload: () => void reload(),
    outdated: (save) =>
      (save.error instanceof ApiError && save.error.code === 'changed_meanwhile' && opened?.version === query.data?.version)
      || (!save.isPending && !save.isSuccess && !!query.data && !!opened && query.data.version !== opened.version),
  };
}
