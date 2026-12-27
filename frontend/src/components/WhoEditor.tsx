import { useT } from '../i18n';
import type { AssignMode, Member } from '../lib/types';
import { nextInTurn, type Draft } from '../lib/task-draft';
import type { Task } from '../lib/types';
import { Avatar } from './Avatar';
import { ArrowDownIcon, ArrowUpIcon, MinusIcon, PlusIcon } from './Icons';

interface Props {
  draft: Draft;
  task: Task | null;
  members: Member[];
  active: ReadonlySet<number>;
  me: number;
  set: (change: Partial<Draft>) => void;
}

const MODES: AssignMode[] = ['person', 'rotation', 'open'];

/** Who does a task: one person, in turns (the order moved with buttons), or anyone. */
export function WhoEditor({ draft, task, members, active, me, set }: Props) {
  const t = useT();
  const f = t.task;
  const current = members.filter((m) => active.has(m.user_id));
  const byId = new Map(members.map((m) => [m.user_id, m]));
  const next = nextInTurn(draft, task, active);
  const nextName = next !== null ? (byId.get(next)?.display_name ?? '') : '';
  const label = { person: f.person, rotation: f.rotation, open: f.open };

  const move = (index: number, step: -1 | 1) => {
    const order = [...draft.rotation];
    [order[index], order[index + step]] = [order[index + step], order[index]];
    set({ rotation: order });
  };
  const choose = (mode: AssignMode) => {
    // In turns starts with everyone, in the order of the household
    if (mode === 'rotation' && draft.rotation.length === 0) set({ assignMode: mode, rotation: current.map((m) => m.user_id) });
    else set({ assignMode: mode });
  };

  return (
    <>
      <h2 className="label mt-1">{f.who}</h2>
      <div className="chips" role="group" aria-label={f.whoLabel}>
        {MODES.map((mode) => (
          <button key={mode} type="button" className="chip" aria-pressed={draft.assignMode === mode} onClick={() => choose(mode)}>
            {label[mode]}
          </button>
        ))}
      </div>
      {draft.assignMode === 'person' && (
        <label className="field">
          <span className="sr-only">{f.who}</span>
          <select value={draft.assigneeId ?? ''} onChange={(e) => set({ assigneeId: e.target.value ? Number(e.target.value) : null })}>
            <option value="">{f.pickPerson}</option>
            {current.map((m) => (
              <option key={m.user_id} value={m.user_id}>{m.display_name}</option>
            ))}
          </select>
        </label>
      )}
      {draft.assignMode === 'rotation' && (
        <>
          <ul className="list card turns" aria-label={f.order}>
            {draft.rotation.map((id, index) => {
              const member = byId.get(id);
              const name = member?.display_name ?? '?';
              return (
                <li key={id} className="row">
                  <span className="pos">{index + 1}</span>
                  <span className="who main">
                    <Avatar member={member} me={id === me} />
                    {name}
                    {id === next ? (
                      <span className="badge accent">{f.isNext}</span>
                    ) : (
                      active.has(id) && (
                        <button type="button" className="button small quiet" onClick={() => set({ nextUserId: id })}>
                          {f.makeNext(name)}
                        </button>
                      )
                    )}
                  </span>
                  {index > 0 && (
                    <button type="button" className="icon-button" aria-label={f.moveUp(name)} onClick={() => move(index, -1)}>
                      <ArrowUpIcon />
                    </button>
                  )}
                  {index < draft.rotation.length - 1 && (
                    <button type="button" className="icon-button" aria-label={f.moveDown(name)} onClick={() => move(index, 1)}>
                      <ArrowDownIcon />
                    </button>
                  )}
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={f.remove(name)}
                    onClick={() => set({ rotation: draft.rotation.filter((other) => other !== id), nextUserId: draft.nextUserId === id ? null : draft.nextUserId })}
                  >
                    <MinusIcon />
                  </button>
                </li>
              );
            })}
          </ul>
          {current.some((m) => !draft.rotation.includes(m.user_id)) && (
            <div className="chips mt-1" role="group" aria-label={f.addToTurns}>
              {current
                .filter((m) => !draft.rotation.includes(m.user_id))
                .map((m) => (
                  <button key={m.user_id} type="button" className="chip" onClick={() => set({ rotation: [...draft.rotation, m.user_id] })}>
                    <PlusIcon />
                    {m.display_name}
                  </button>
                ))}
            </div>
          )}
          {nextName && <p className="hint">{f.rotationHint(nextName)}</p>}
        </>
      )}
      {draft.assignMode === 'open' && <p className="hint">{f.openHint}</p>}
    </>
  );
}
