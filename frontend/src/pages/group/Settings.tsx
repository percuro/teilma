import { useMemo, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useFeedback } from '../../components/feedback-context';
import { useFormat } from '../../hooks/useFormat';
import { useGroupMutation } from '../../hooks/useGroupData';
import { ME_KEY } from '../../hooks/useMe';
import { useT } from '../../i18n';
import { errorText } from '../../lib/api';
import { GROUP_CURRENCIES } from '../../lib/split';
import type { Group } from '../../lib/types';

type Change = Partial<Pick<Group, 'name' | 'timezone' | 'currency' | 'simplify'>>;

/** The profile carries the names of the groups and "today": it is loaded again as well. */
function useChangeGroup(onSaved?: () => void) {
  const queryClient = useQueryClient();
  const save = useGroupMutation<Change>('PATCH', () => '', (change) => change);
  const change = (body: Change) =>
    save.mutate(body, {
      onSuccess: () => {
        void queryClient.invalidateQueries({ queryKey: ME_KEY });
        onSaved?.();
      },
    });
  return { save, change };
}

interface FormProps {
  group: Group;
  onDone: () => void;
}

function useSavedAndDone(onDone: () => void) {
  const t = useT();
  const { toast } = useFeedback();
  return () => {
    toast(t.common.saved);
    onDone();
  };
}

export function GroupName({ group, onDone }: FormProps) {
  const t = useT();
  const [name, setName] = useState(group.name);
  const { save, change } = useChangeGroup(useSavedAndDone(onDone));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    change({ name: name.trim() });
  };
  return (
    <form className="form" onSubmit={submit}>
      <label className="field">
        <span>{t.group.rename}</span>
        <input value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} />
      </label>
      {save.isError && <p className="error m-0" role="alert">{errorText(save.error)}</p>}
      <button type="submit" className="button primary" disabled={save.isPending || !name.trim() || name.trim() === group.name}>{t.common.save}</button>
    </form>
  );
}

/** All IANA zones the browser knows; the current value is always offered. */
function useTimezones(current: string | null): string[] {
  return useMemo(() => {
    const supported = (Intl as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf?.('timeZone') ?? [];
    const zones = new Set(supported);
    if (current) zones.add(current);
    return [...zones].sort();
  }, [current]);
}

export function Timezone({ group, onDone }: FormProps) {
  const t = useT();
  const g = t.group;
  const [timezone, setTimezone] = useState(group.timezone ?? '');
  const zones = useTimezones(group.timezone);
  const { save, change } = useChangeGroup(useSavedAndDone(onDone));
  // The default label shows the server's zone only while the group uses it
  const serverZone = group.timezone ? '…' : group.effective_timezone;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    change({ timezone: timezone || null });
  };
  return (
    <form className="form" onSubmit={submit}>
      <label className="field">
        <span>{g.timezone}</span>
        <select value={timezone} onChange={(e) => setTimezone(e.target.value)}>
          <option value="">{g.timezoneDefault(serverZone)}</option>
          {zones.map((zone) => <option key={zone} value={zone}>{zone.replace(/_/g, ' ')}</option>)}
        </select>
      </label>
      {save.isError && <p className="error m-0" role="alert">{errorText(save.error)}</p>}
      <button type="submit" className="button primary" disabled={save.isPending || (timezone || null) === group.timezone}>{t.common.save}</button>
    </form>
  );
}

export function Currency({ group, onDone }: FormProps) {
  const t = useT();
  const g = t.group;
  const f = useFormat();
  const [currency, setCurrency] = useState(group.currency);
  const { save, change } = useChangeGroup(useSavedAndDone(onDone));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    change({ currency });
  };
  return (
    <form className="form" onSubmit={submit}>
      <label className="field">
        <span>{g.currency}</span>
        <select value={currency} disabled={group.currency_locked} onChange={(e) => setCurrency(e.target.value)}>
          {GROUP_CURRENCIES.map((code) => <option key={code} value={code}>{code} · {f.currency(code)}</option>)}
        </select>
        {group.currency_locked && <span className="hint">{g.currencyLocked}</span>}
      </label>
      {save.isError && <p className="error m-0" role="alert">{errorText(save.error)}</p>}
      <button type="submit" className="button primary" disabled={save.isPending || group.currency_locked || currency === group.currency}>{t.common.save}</button>
    </form>
  );
}

/** Applies at once. */
export function Simplify({ group }: { group: Group }) {
  const g = useT().group;
  const { save, change } = useChangeGroup();
  // What was tapped, until the server answered
  const chosen = save.isPending ? (save.variables.simplify ?? group.simplify) : group.simplify;
  return (
    <>
      <label className="check">
        <input type="checkbox" checked={chosen} onChange={(e) => change({ simplify: e.target.checked })} />
        <span>{g.simplify}<span className="hint">{g.simplifyHint}</span></span>
      </label>
      {save.isError && <p className="error" role="alert">{errorText(save.error)}</p>}
    </>
  );
}
