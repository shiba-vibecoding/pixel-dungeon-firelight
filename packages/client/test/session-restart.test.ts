import { addHero, applyBoon, createWorld, DARKNESS, NO_FOOD, practiceSeed } from '@pd/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type RunApi, unreachable } from '../src/checked';
import { memoryMirror } from '../src/mirror';
import { decodeSnapshot, encodeSnapshot, setMirror, twinKey } from '../src/savestore';
import { forgetSolo, inspectSolo, loadSolo, soloSession } from '../src/session';
import { canon, events, installGlobals, KEY } from './pagekit';
import { MemStorage } from './savekit';

vi.mock('../src/update', () => ({ reloadForUpdate: vi.fn() }));

let storage: MemStorage;
beforeEach(() => {
  vi.useFakeTimers();
  installGlobals();
  storage = new MemStorage();
  vi.stubGlobal('localStorage', storage);
});
afterEach(() => {
  setMirror(null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const start = (seed: number) => {
  const world = createWorld(seed, DARKNESS);
  const hero = addHero(world, { id: 'me', name: 'Kept', heroClass: 'huntress' });
  applyBoon(world, hero, 'supplies');
  return world;
};

const fromCamp = (replace = false, copy = 'new') =>
  soloSession(KEY, 'mage', () => 444, 'New', NO_FOOD, undefined, false, undefined, undefined, copy, undefined, replace);

describe('retry after resuming, including a failed ranked renewal', () => {
  it('uses the saved hero, challenge and gift rather than the last choices in camp; ordinary retries roll a new seed', () => {
    storage.setItem(KEY, encodeSnapshot(start(111), null, 2));
    const resumed = fromCamp();
    expect(resumed.world!.run.seed).toBe(111);
    resumed.send({ type: 'wait' });
    resumed.restart();
    expect(canon(resumed.world!)).toBe(canon(start(444)));
    resumed.close();
    expect(canon(loadSolo(KEY)!)).toBe(canon(start(444)));
  });

  it('never retries a checked daily on the server seed and never loses the chosen kit', async () => {
    const date = '2026-10-17';
    const options = {
      api: unreachable() as RunApi, world: start(9001),
      meta: { id: 'server', date, slot: 'daily' as const, seq: 0, ranked: true }, renew: async () => null,
    };
    const checked = soloSession(KEY, 'rogue', () => 9001, 'New', 0, undefined, false, options);
    await vi.advanceTimersByTimeAsync(0);
    checked.restart();
    await vi.advanceTimersByTimeAsync(0);
    expect(checked.checked).toBeNull();
    expect(canon(checked.world!)).toBe(canon(start(practiceSeed(date))));
    checked.close();
    expect(inspectSolo(KEY).run!.check).toBeNull();
  });
});

describe('replacing a save safely', () => {
  it('writes a newer generation to both twins and the mirror, so corruption never resurrects the old hero', () => {
    const mirror = memoryMirror();
    setMirror(mirror);
    storage.setItem(KEY, encodeSnapshot(start(111), null, 8));
    const fresh = fromCamp(true);
    expect(fresh.world!.heroes[0]!.heroClass).toBe('mage');
    expect(fresh.world!.boon).toBeUndefined();
    for (const key of [KEY, twinKey(KEY)]) {
      const snap = decodeSnapshot(storage.getItem(key)!);
      expect(snap.ok && snap.gen > 8 && snap.save.world.run.seed === 444).toBe(true);
      expect(mirror.data.get(key)).toBe(storage.getItem(key));
    }
    fresh.close();
    storage.setItem(KEY, 'torn');
    expect(loadSolo(KEY)!.run.seed).toBe(444);
  });

  it.each([true, false])('does not replace the only intact checkpoint if writing is refused (mirror %s)', (mirrored) => {
    const old = encodeSnapshot(start(111), null, 8);
    storage.setItem(KEY, old);
    if (mirrored) setMirror(memoryMirror());
    storage.fault = (key) => key === twinKey(KEY) ? 'quota' : undefined;
    const fresh = fromCamp(true);
    expect(fresh.world!.run.seed).toBe(444);
    fresh.close();
    expect(storage.getItem(KEY)).toBe(old);
    expect(loadSolo(KEY)!.run.seed).toBe(111);
  });

  it('does not resurrect a game another window discarded', () => {
    const first = fromCamp(false, 'first');
    first.send({ type: 'wait' });
    const second = fromCamp(false, 'second');
    first.send({ type: 'wait' });
    expect(first.superseded).toBe('window');
    second.close();
    forgetSolo(KEY);
    const writes = storage.writes;
    first.takeBack!();
    expect(events.map((e) => e.type)).toContain('pd-slot-ended');
    expect(events.map((e) => e.type)).not.toContain('pd-taken-back');
    first.restart();
    first.send({ type: 'wait' });
    first.close();
    expect(storage.writes).toBe(writes);
    expect(loadSolo(KEY)).toBeNull();
  });

  it('takes the boon and the public seed of a replacement expedition on retry', () => {
    const first = soloSession(KEY, 'mage', () => 99, 'First', 0, undefined, false, undefined, undefined, 'first', 'purse');
    const next = soloSession(KEY, 'huntress', () => 777, 'Kept', DARKNESS, undefined, false, undefined, undefined, 'next', 'supplies', true);
    first.send({ type: 'wait' });
    expect(first.superseded).toBe('window');
    first.takeBack!();
    first.restart();
    expect(canon(first.world!)).toBe(canon(start(777)));
    next.close();
    first.close();
  });
});
