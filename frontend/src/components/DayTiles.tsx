import type { CSSProperties } from 'react';
import { useFormat } from '../hooks/useFormat';
import { useT } from '../i18n';
import type { WeekDay } from '../lib/week-so-far';
import { CheckCircleIcon, WeekIcon } from './Icons';

interface Props {
  done: number;
  left: number;
  overdue: number;
  week: WeekDay[];
  today: string;
  onWeek: () => void;
}

/** Today and this week at a glance: a number, and beside it how it is made up. */
export function DayTiles({ done, left, overdue, week, today, onWeek }: Props) {
  const t = useT();
  const f = useFormat();
  const all = done + left;
  const weekDone = week.reduce((sum, day) => sum + day.done, 0);
  const weekAll = week.reduce((sum, day) => sum + day.all, 0);
  return (
    <div className="tiles">
      <section className="tile" aria-labelledby="tile-today">
        <h2 className="tile-head" id="tile-today"><CheckCircleIcon />{t.today.title}</h2>
        <div>
          {left === 0 ? (
            <p className="txt">{done > 0 ? t.today.allDone : t.today.nothing}</p>
          ) : done > 0 ? (
            <p className="fig"><b>{done}</b> <small>{t.today.ofDone(all)}</small></p>
          ) : (
            <p className="fig"><b>{left}</b> <small>{t.today.openWord}</small></p>
          )}
          {overdue > 0 && <p className="sub since">{t.today.overdueCount(overdue)}</p>}
        </div>
        {all > 0 && (
          <div className="segments" aria-hidden="true">
            {Array.from({ length: Math.min(all, 12) }, (_, index) => <i key={index} className={index < Math.floor((done / all) * Math.min(all, 12)) ? 'on' : undefined} />)}
          </div>
        )}
      </section>
      <section className="tile" aria-labelledby="tile-week" style={{ '--n': 1 } as CSSProperties}>
        <h2 className="tile-head" id="tile-week"><WeekIcon />{t.today.thisWeek}</h2>
        {weekAll === 0 ? <p className="txt">{t.today.nothing}</p> : <p className="fig"><b>{weekDone}</b> <small>{t.today.ofTotal(weekAll)}</small></p>}
        <div className="caps" aria-hidden="true">
          {week.map((day) => {
            // Three fit; more of them share the three by how far the day is
            const filled = day.all > 3 ? Math.floor((day.done / day.all) * 3) : day.done;
            return (
              <span key={day.day} className={day.day === today ? 'now' : undefined}>
                {Array.from({ length: Math.min(day.all, 3) }, (_, index) => <i key={index} style={{ '--p': index < filled ? '100%' : '0%' } as CSSProperties} />)}
              </span>
            );
          })}
        </div>
        <p className="sr-only">{week.filter((day) => day.all > 0).map((day) => t.today.dayCount(f.weekday(day.day), day.done, day.all)).join(', ')}</p>
        <button type="button" className="cover" aria-label={t.today.openWeek} onClick={onWeek} />
      </section>
    </div>
  );
}
