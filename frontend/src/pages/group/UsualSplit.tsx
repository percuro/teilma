import { useState, type FormEvent } from 'react';
import { PartField } from '../../components/PartField';
import { useFormat } from '../../hooks/useFormat';
import { useSession } from '../../hooks/useSession';
import { useT } from '../../i18n';
import { errorText } from '../../lib/api';
import { readHundredths } from '../../lib/money';
import type { Group } from '../../lib/types';
import { readUsual, typedUsual, type UsualWay } from '../../lib/usual';
import { useChangeGroup, useSavedAndDone } from './useChangeGroup';

const WAYS: UsualWay[] = ['equal', 'percent', 'shares'];

/** What a new expense starts with; every single one can still be divided in another way. */
export function UsualSplit({ group, onDone }: { group: Group; onDone: () => void }) {
  const t = useT();
  const f = useFormat();
  const me = useSession();
  const people = group.members.filter((member) => member.active);
  const ids = people.map((member) => member.user_id);
  const [way, setWay] = useState<UsualWay>(group.default_split?.method ?? 'equal');
  const [typed, setTyped] = useState(() => typedUsual(group.default_split, ids, f.lang));
  const { save, change } = useChangeGroup(useSavedAndDone(onDone));
  const fields = way === 'equal' ? {} : typed[way];
  const { split, left } = readUsual(way, fields, ids);
  const all = split?.shares.reduce((sum, share) => sum + share.value, 0) ?? 0;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (split !== undefined) change({ default_split: split });
  };
  return (
    <form className="form" onSubmit={submit}>
      <div className="chips">
        {WAYS.map((one) => (
          <button key={one} type="button" className="chip" aria-pressed={one === way} onClick={() => setWay(one)}>{t.form.methods[one]}</button>
        ))}
      </div>
      {way !== 'equal' && (
        <fieldset className="plain parts" aria-label={t.form.methods[way]}>
          <ul>
            {people.map((member) => {
              const text = fields[member.user_id] ?? '';
              const value = split?.shares.find((share) => share.user_id === member.user_id)?.value;
              return (
                <li key={member.user_id}>
                  <PartField
                    name={member.display_name} mine={member.user_id === me.id} label={t.form.valueOf[way](member.display_name)} unit={way === 'percent' ? '%' : '×'}
                    value={text} wrong={!!text.trim() && readHundredths(text) === null}
                    onChange={(next) => setTyped({ ...typed, [way]: { ...fields, [member.user_id]: next } })}
                  >
                    {/* What two shares of three are */}
                    {way === 'shares' && !!value && <span className="share">{f.number(Math.round((value / all) * 100))}&nbsp;%</span>}
                  </PartField>
                </li>
              );
            })}
          </ul>
          {left === 0 ? <p className="hint m-0">{t.group.usualBlank}</p> : <p className="left m-0" role="status">{(left > 0 ? t.form.left : t.form.tooMuch)(`${f.number(Math.abs(left) / 100)} %`)}</p>}
        </fieldset>
      )}
      {save.isError && <p className="error m-0" role="alert">{errorText(save.error)}</p>}
      <button type="submit" className="button primary" disabled={save.isPending || split === undefined}>{t.common.save}</button>
    </form>
  );
}
