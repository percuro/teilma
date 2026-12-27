/** The beer mat: a round cut into pieces, one for each person, as large as their share. */

export const MAT_RADIUS = 46;
/** How far the own piece is pulled out */
const PULL = 3.5;

export interface Slice {
  id: number;
  mine: boolean;
  /** The outline, around 0/0 */
  path: string;
  /** The printed line inside the edge */
  line: string;
  /** How far it is moved */
  dx: number;
  dy: number;
  /** Where its letters stand, or null if there is no room for them */
  at: { x: number; y: number } | null;
}

const round = (value: number) => Math.round(value * 100) / 100 || 0;
const point = (radius: number, turn: number) => {
  const angle = (turn - 0.25) * 2 * Math.PI;
  return [round(radius * Math.cos(angle)), round(radius * Math.sin(angle))] as const;
};
const arc = (radius: number, from: number, to: number) => {
  const [x, y] = point(radius, to);
  return `A${radius} ${radius} 0 ${to - from > 0.5 ? 1 : 0} 1 ${x} ${y}`;
};
const start = (radius: number, turn: number) => point(radius, turn).join(' ');

/** The own piece comes first, from the top clockwise; who has nothing of it gets no piece. */
export function sliceMat(parts: Iterable<readonly [number, number]>, me: number): Slice[] {
  const some = [...parts].filter(([, value]) => value > 0).sort(([a], [b]) => Number(b === me) - Number(a === me));
  const all = some.reduce((sum, [, value]) => sum + value, 0);
  const inner = MAT_RADIUS - 5;
  if (some.length === 1) {
    const whole = (radius: number) => `M${start(radius, 0)}${arc(radius, 0, 0.5)}${arc(radius, 0.5, 1)}`;
    return [{ id: some[0][0], mine: some[0][0] === me, path: `${whole(MAT_RADIUS)}Z`, line: whole(inner), dx: 0, dy: 0, at: { x: 0, y: 0 } }];
  }
  let turn = 0;
  return some.map(([id, value]) => {
    const share = value / all;
    const from = turn;
    turn += share;
    const middle = from + share / 2;
    const mine = id === me;
    const [dx, dy] = mine ? point(PULL, middle) : [0, 0];
    const [x, y] = point(MAT_RADIUS * (share > 0.5 ? 0.45 : 0.62), middle);
    return {
      id, mine, dx, dy,
      path: `M0 0L${start(MAT_RADIUS, from)}${arc(MAT_RADIUS, from, turn)}Z`,
      line: `M${start(inner, from)}${arc(inner, from, turn)}`,
      at: share >= 0.07 ? { x, y } : null,
    };
  });
}
