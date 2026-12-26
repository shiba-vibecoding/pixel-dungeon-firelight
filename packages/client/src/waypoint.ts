import { canEnter, distance, F, findPath, hasFlag, LENGTH, type Level, NEIGHBOURS8, T } from '@pd/core';

/** A shortcut on the whole-floor map. Nothing about an unexplored staircase (including
 * whether the floor has one) should be given away. A sealed entrance is no landmark. */
export type Landmark = 'exit' | 'entrance';
export type PreviewTarget = Landmark | 'frontier';

/** Reaching this known tile will reveal at least one neighbour (heroView includes all eight).
 * A wall behind the fog counts just as much as an open passage: never look at the hidden map. */
export function isFrontier(cell: number, known: readonly boolean[]): boolean {
  if (!known[cell]) return false;
  for (const offset of NEIGHBOURS8) {
    const next = cell + offset;
    if (next >= 0 && next < LENGTH && !known[next] && distance(cell, next) === 1) return true;
  }
  return false;
}

/** Use the same rule for every step, including the destination. Hidden traps look like plain floor. */
export function safeStep(
  level: Level, cell: number, known: readonly boolean[], occupied: ReadonlySet<number>, gas: ReadonlySet<number>,
): boolean {
  return !!known[cell] && !occupied.has(cell) && !gas.has(cell) && canEnter(level, cell) && !hasFlag(level.map[cell]!, F.AVOID);
}

/** One breadth-first search, not a path search per possible destination. Ties use the game's
 * normal movement order. As with findPath, the returned walk excludes the hero's cell. */
export function nearestFrontier(
  level: Level, known: readonly boolean[], from: number, occupied: ReadonlySet<number>, gas: ReadonlySet<number>,
): number[] {
  if (!known[from]) return [];
  const prev = new Int32Array(LENGTH).fill(-1);
  prev[from] = from;
  const queue = [from];
  for (let head = 0; head < queue.length; head++) {
    const cell = queue[head]!;
    for (const offset of NEIGHBOURS8) {
      const next = cell + offset;
      if (prev[next] !== -1 || !safeStep(level, next, known, occupied, gas)) continue;
      prev[next] = cell;
      if (isFrontier(next, known)) {
        const path: number[] = [];
        for (let p = next; p !== from; p = prev[p]!) path.push(p);
        return path.reverse();
      }
      queue.push(next);
    }
  }
  return [];
}

export function landmark(level: Level, known: readonly boolean[], pos: number, returning: boolean): Landmark | null {
  const up = known[level.entrance] && level.entrance !== pos && level.map[level.entrance] === T.ENTRANCE;
  const down = known[level.exit] && level.exit !== pos &&
    (level.map[level.exit] === T.EXIT || level.map[level.exit] === T.UNLOCKED_EXIT);
  if (returning && up) return 'entrance';
  return down ? 'exit' : up ? 'entrance' : null;
}

/** No shortcuts over pits, even when levitation would let us start across.
 * findPath normally permits a blocked destination, useful for attacks but not here. */
export function landmarkRoute(
  level: Level, known: readonly boolean[], from: number, target: Landmark,
  occupied: ReadonlySet<number>, gas: ReadonlySet<number>,
): number[] {
  const to = level[target];
  if (!known[to] || gas.has(to) || occupied.has(to)) return [];
  return findPath(level, from, to, new Set([...occupied, ...gas]), known) ?? [];
}

/** Approve exactly the way that was shown, not another walk to the same destination. */
export function sameRoute(shown: readonly number[], path: readonly number[]): boolean {
  return path.length > 0 && shown.length === path.length && path.every((cell, i) => shown[i] === cell);
}
