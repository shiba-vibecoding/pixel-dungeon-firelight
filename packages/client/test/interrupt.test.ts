import { describe, expect, it } from 'vitest';
import { type HeldKey, interruptWalk, releaseKey, tookDamage, vitalsOf, type Walking } from '../src/interrupt';

const walking = (over: Partial<Walking> = {}): Walking => ({
  queue: [], chase: null, stairs: null, pickup: false, resting: false, open: null, ...over,
});
const idle = (): HeldKey => ({ code: '', striding: false });

it('cancels the stride once on focus loss even before the room has acknowledged it', () => {
  const held = { code: 'ArrowLeft', striding: true };
  expect(releaseKey(held)).toBe(true);
  expect(held).toEqual(idle());
  expect(releaseKey(held)).toBe(false);
  held.striding = true;
  expect(interruptWalk(walking(), held)).toBe(true);
  expect(held).toEqual(idle());
});

describe('Hero.interrupt: what stops the hero\'s plan', () => {
  it('health lost on the same floor is damage, from whatever source; health gained or a new floor is not', () => {
    const before = vitalsOf({ hp: 20 }, '1:3');
    expect(tookDamage(before, vitalsOf({ hp: 17 }, '1:3'))).toBe(true);
    expect(tookDamage(before, vitalsOf({ hp: 20 }, '1:3'))).toBe(false);
    expect(tookDamage(vitalsOf({ hp: 5 }, '1:3'), vitalsOf({ hp: 9 }, '1:3'))).toBe(false);
    // Arriving on another floor, or in a new run, with less health is not a wound.
    expect(tookDamage(before, vitalsOf({ hp: 3 }, '1:4'))).toBe(false);
    expect(tookDamage(before, vitalsOf({ hp: 3 }, '2:3'))).toBe(false);
    expect(tookDamage(null, vitalsOf({ hp: 3 }, '1:3'))).toBe(false);
  });

  it('drops a walk, a way to the stairs, a rest, a pickup, a chest to open and a key held down', () => {
    const walk = walking({ queue: [4, 5, 6], stairs: 'descend', pickup: true, resting: true, open: 9 });
    const held: HeldKey = { code: 'KeyD', striding: false };
    expect(interruptWalk(walk, held)).toBe(true);
    expect(walk).toEqual(walking());
    expect(held.code).toBe('');
  });

  it('drops a chase, except of the monster that struck', () => {
    const walk = walking({ chase: '#7' });
    interruptWalk(walk, idle(), '#7');
    expect(walk.chase).toBe('#7');
    interruptWalk(walk, idle(), '#9');
    expect(walk.chase).toBeNull();
    const other = walking({ chase: '#7', queue: [1] });
    interruptWalk(other, idle());
    expect(other.chase).toBeNull();
    expect(other.queue).toEqual([]);
  });

  it('says whether there was anything to stop', () => {
    expect(interruptWalk(walking(), idle())).toBe(false);
    expect(interruptWalk(walking({ resting: true }), idle())).toBe(true);
    expect(interruptWalk(walking(), { code: 'ArrowUp', striding: false })).toBe(true);
    // A chase of the one that struck is not stopped, so there was nothing to stop.
    expect(interruptWalk(walking({ chase: '#1' }), idle(), '#1')).toBe(false);
  });
});
