import type { ReactNode } from 'react';
import { initials } from '../lib/format';
import { MAT_RADIUS, sliceMat } from '../lib/mat';

interface MatProps {
  /** Person → share, in any unit */
  parts: Iterable<readonly [number, number]>;
  me: number;
  name: (id: number) => string;
  /** The same in words */
  caption: string;
}

/** Who has how much of it: a beer mat cut into pieces, the own one golden and pulled out. */
export function Mat({ parts, me, name, caption }: MatProps) {
  const slices = sliceMat(parts, me);
  return (
    <figure className="mat">
      <svg viewBox="-51 -51 102 102" aria-hidden="true">
        {slices.length === 0 && <circle className="blank" r={MAT_RADIUS} />}
        {slices.map((slice) => (
          <g key={slice.id} className={slice.mine ? 'mine' : undefined} transform={`translate(${slice.dx} ${slice.dy})`}>
            <path className="piece" d={slice.path} />
            <path className="line" d={slice.line} />
            {slice.at && <text x={slice.at.x} y={slice.at.y}>{initials(name(slice.id))}</text>}
          </g>
        ))}
      </svg>
      <figcaption className="sr-only">{caption}</figcaption>
    </figure>
  );
}

/** The mat as a ring around the sign of an expense: golden is the own share (0 to 1). */
export function ShareRing({ share, children }: { share: number; children: ReactNode }) {
  return (
    <span className="row-icon ring">
      <svg className="ring-line" viewBox="0 0 40 40" aria-hidden="true">
        <circle cx="20" cy="20" r="18" />
        {share > 0 && <circle className="mine" cx="20" cy="20" r="18" pathLength={100} strokeDasharray={`${share * 100} 100`} />}
      </svg>
      {children}
    </span>
  );
}
