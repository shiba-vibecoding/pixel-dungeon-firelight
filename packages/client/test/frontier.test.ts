import { act, addHero, cell, createWorld, exploredCells, floorAt, LENGTH, levelAt, T, WIDTH } from '@pd/core';
import { describe, expect, it } from 'vitest';
import { isFrontier, nearestFrontier, safeStep, sameRoute } from '../src/waypoint';

function corridor() {
  const level = levelAt(createWorld(41), 1);
  level.map.fill(T.WALL);
  const known = new Array<boolean>(LENGTH).fill(true);
  const from = cell(12, 8);
  for (let i = -5; i <= 3; i++) level.map[from + i] = T.EMPTY;
  const occupied = new Set<number>();
  const gas = new Set<number>();
  const route = () => nearestFrontier(level, known, from, occupied, gas);
  return { level, known, from, gas, occupied, route };
}

describe('overview: the nearest reachable edge of the fog', () => {
  it('only considers real neighbours, including diagonals, without row wrap or imaginary cells off the map', () => {
    const known = new Array<boolean>(LENGTH).fill(true);
    expect(isFrontier(0, known)).toBe(false);
    expect(isFrontier(LENGTH - 1, known)).toBe(false);
    known[WIDTH] = false;
    expect(isFrontier(WIDTH - 1, known)).toBe(false);
    expect(isFrontier(WIDTH, known)).toBe(false);
    expect(isFrontier(1, known)).toBe(true);
  });

  it('previews the shorter route and invalidates it when the fog clears before arriving', () => {
    const { level, known, from, route } = corridor();
    expect(route()).toEqual([]);
    known[from - 6] = known[from + 4] = false;
    level.map[from + 3] = T.DOOR;
    const shown = route();
    expect(shown).toEqual([from + 1, from + 2, from + 3]);
    expect(sameRoute(shown, route())).toBe(true);
    known[from + 4] = true;
    expect(isFrontier(shown.at(-1)!, known)).toBe(false);
    expect(route()).toHaveLength(5);
    expect(sameRoute(shown, route())).toBe(false);
  });

  it('never inspects terrain under fog, or distinguishes a secret trap from the floor it mimics', () => {
    const { level, known, from, route } = corridor();
    const fog = from + 4;
    known[fog] = false;
    const shown = route();
    expect(shown.at(-1)).toBe(from + 3);
    Object.defineProperty(level.map, fog, { get: () => { throw new Error('unexplored terrain read'); } });
    level.map[from + 2] = T.SECRET_FIRE_TRAP;
    expect(route()).toEqual(shown);
    expect(safeStep(level, fog, known, new Set(), new Set())).toBe(false);
    level.map[from + 2] = T.FIRE_TRAP;
    expect(route()).toEqual([]);
  });

  it('avoids known hazards, locked doors, gas and occupants even on the final step', () => {
    const { level, known, from, occupied, gas, route } = corridor();
    known[from + 4] = false;
    for (const pos of [from + 1, from + 3]) {
      for (const blocked of [occupied, gas]) {
        blocked.add(pos);
        expect(route()).toEqual([]);
        blocked.clear();
      }
      for (const tile of [T.LOCKED_DOOR, T.LOCKED_EXIT, T.TOXIC_TRAP, T.WELL, T.CHASM, T.SECRET_DOOR]) {
        level.map[pos] = tile;
        expect(route()).toEqual([]);
      }
      level.map[pos] = T.EMPTY;
      expect(route()).toHaveLength(3);
    }
  });

  it('follows a preview on a generated floor, revealing new cells without entering fog', () => {
    const world = createWorld(32);
    const hero = addHero(world, { id: 'hero', name: 'F', heroClass: 'rogue' });
    const level = levelAt(world, 1);
    floorAt(world, 1).mobs = [];
    const known = exploredCells(world, 1);
    const before = known.slice();
    const route = nearestFrontier(level, known, hero.pos, new Set(), new Set());
    expect(route.length).toBeGreaterThan(0);
    for (const next of route) {
      if (!isFrontier(route.at(-1)!, known)) break;
      expect(before[next]).toBe(true);
      expect(act(world, hero.id, { type: 'move', to: next }).ok).toBe(true);
    }
    expect(known.some((visible, i) => visible && !before[i])).toBe(true);
  });
});
