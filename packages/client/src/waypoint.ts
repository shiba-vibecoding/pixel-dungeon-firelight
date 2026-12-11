import { findPath, type Level, T } from '@pd/core';

/** A shortcut on the whole-floor map. Nothing about an unexplored staircase (including
 * whether the floor has one) should be given away. A sealed entrance is no landmark. */
export type Landmark = 'exit' | 'entrance';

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
