import {
  addHero, applyBoon, BOONS, charAt, createWorld, dailyRules, DARKNESS, HERO_CLASSES, NEIGHBOURS8,
  NO_FOOD, NO_HEALING, NO_SCROLLS, passable, SWARM_INTELLIGENCE,
} from '@pd/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { conflicts, crew, type Expedition, expeditionCode, expeditionOf, expeditionSeeds, milestone, readExpedition } from '../src/expedition';
import { memoryMirror } from '../src/mirror';
import { hydrate, setMirror } from '../src/savestore';
import { carriedOn, forgetSolo, inspectSolo, loadSolo, soloSession } from '../src/session';
import { canon, installGlobals, KEY } from './pagekit';
import { MemStorage } from './savekit';

vi.mock('../src/update', () => ({ reloadForUpdate: vi.fn() }));

const plan: Expedition = { seed: 12581, hero: 'rogue', boon: 'supplies', challenge: DARKNESS | SWARM_INTELLIGENCE };
const day = '2026-10-17';
const trip = 'pd-expedition-local';
const daily = 'pd-daily-' + day;

describe('expedition invitations', () => {
  it('keeps the original wire format and accepts keyboard lookalikes and pasted spacing', () => {
    const first: Expedition = { hero: 'warrior', seed: 0, challenge: 0, boon: 'alchemist' };
    expect(expeditionCode(first)).toBe('00000-004W');
    expect(readExpedition(' o0o0o - 004w ')).toEqual(first);
    for (const char of ['1', 'l', 'I']) expect(readExpedition(char + '0000004x')).toEqual({ ...first, seed: 1 });
    const end = { ...plan, seed: expeditionSeeds - 1 };
    expect(readExpedition(expeditionCode(end))).toEqual(end);
  });

  it('round-trips every legal class, boon and challenge combination and rejects incompatible gifts', () => {
    expect(crew.slice().sort()).toEqual(Object.keys(HERO_CLASSES).sort());
    const codes = new Set<string>();
    for (const hero of crew) for (const boon of BOONS) {
      const forbidden = boon === 'supplies' ? NO_FOOD | NO_HEALING : boon === 'cartographer' || boon === 'scholar' ? NO_SCROLLS : 0;
      expect(conflicts(boon)).toBe(forbidden);
      for (let challenge = 0; challenge < 128; challenge++) {
        const draft = { hero, boon, challenge, seed: 9999 };
        const code = expeditionCode(draft);
        expect(readExpedition(code)).toEqual(challenge & forbidden ? null : draft);
        if (!(challenge & forbidden)) codes.add(code);
      }
    }
    expect(codes.size).toBe(2176);
  });

  it('rejects unknown versions and gifts, malformed input, and every single-symbol typo, including the check digit', () => {
    const code = expeditionCode(plan).replace('-', '');
    for (const bad of ['', '00000-0000', '00000-008R', '00000-0R4M', code + '1', 'U' + code.slice(1), ' '.repeat(24) + code]) {
      expect(readExpedition(bad)).toBeNull();
    }
    for (let i = 0; i < code.length; i++) {
      for (const ch of '0123456789ABCDEFGHJKMNPQRSTVWXYZ') {
        if (ch !== code[i]) expect(readExpedition(code.slice(0, i) + ch + code.slice(i + 1))).toBeNull();
      }
    }
  });

  it('only shares the new challenge, not the current room, query or launch hash', async () => {
    vi.resetModules();
    const code = expeditionCode(plan);
    const clipboard = { writeText: vi.fn() };
    vi.stubGlobal('navigator', { clipboard });
    vi.stubGlobal('location', { href: 'https://example.test/game/?room=old#launch-data', search: '?exp=' + code });
    const { expeditionSlot, invitedExpedition, shareExpedition } = await import('../src/telegram');
    expect(expeditionSlot()).toBe(trip);
    expect(invitedExpedition()).toBe(code);
    expect(await shareExpedition(code, 'Play')).toBe('copied');
    expect(clipboard.writeText).toHaveBeenCalledWith('https://example.test/game/?exp=' + code);
  });

  it('uses the Telegram launch code and a different slot per account without including player IDs in links', async () => {
    vi.resetModules();
    const code = expeditionCode(plan);
    const user = { id: 175645381 };
    const openTelegramLink = vi.fn();
    vi.stubGlobal('Telegram', { WebApp: { initData: 'test', initDataUnsafe: { user, start_param: 'exp_' + code }, openTelegramLink } });
    vi.stubGlobal('document', { documentElement: { style: { setProperty() {} } } });
    vi.stubGlobal('location', { search: '?exp=ignored' });
    const { expeditionSlot, invitedExpedition, shareExpedition } = await import('../src/telegram');
    expect(invitedExpedition()).toBe(code);
    const original = expeditionSlot();
    expect(original).not.toBe(trip);
    expect(await shareExpedition(code, 'Play')).toBe('shared');
    const link = new URL(openTelegramLink.mock.calls[0]![0]).searchParams.get('url')!;
    expect(new URL(link).search).toBe('?startapp=exp_' + code);
    user.id++;
    expect(expeditionSlot()).not.toBe(original);
  });
});

afterEach(() => {
  setMirror(null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const launch = (p: Expedition, slot: string | null = trip, copy = 'first') =>
  soloSession(slot, p.hero, () => p.seed, 'T', p.challenge, undefined, false, undefined, undefined, copy, p.boon);

describe('expeditions use the real local session and never replace the normal or daily slot', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    installGlobals();
    vi.stubGlobal('localStorage', new MemStorage());
  });

  it.each(crew)('a shared %s starts with exactly the same map, monsters, equipment and known items for every boon', (hero) => {
    for (const boon of BOONS) {
      const original = { ...plan, hero, boon };
      const decoded = readExpedition(expeditionCode(original))!;
      const session = launch(decoded, null);
      const expected = createWorld(original.seed, original.challenge);
      const player = addHero(expected, { id: 'me', name: 'T', heroClass: hero });
      applyBoon(expected, player, boon);
      expect(canon(session.world!)).toBe(canon(expected));
      expect(expeditionOf(session.world!)).toEqual(original);
      expect(session.checked).toBeNull();
      expect(session.beatMs).toBeNull();
      session.send({ type: 'wait' });
      session.restart();
      expect(session.drain()).toEqual([]);
      expect(canon(session.world!)).toBe(canon(expected));
      session.close();
    }
  });

  it.each([false, true])('restores a real move after closing (lost storage tail: %s)', async (lost) => {
    const storage = new MemStorage();
    vi.stubGlobal('localStorage', storage);
    if (lost) setMirror(memoryMirror());
    const regular = soloSession(KEY, 'mage', () => 540);
    regular.send({ type: 'wait' });
    regular.close();
    const today = soloSession(daily, 'huntress', () => 700, 'T', 0, undefined, false, undefined, day);
    today.send({ type: 'wait' });
    today.close();
    const otherSaves = new Map(storage.data);
    const first = launch(plan);
    const world = first.world!;
    const hero = world.heroes[0]!;
    const open = passable(world.levels[1]!.map);
    const to = NEIGHBOURS8.map((d) => hero.pos + d).find((cell) => open[cell] && !charAt(world, 1, cell))!;
    expect(to).toBeDefined();
    const beforeMove = storage.clone();
    first.send({ type: 'move', to });
    expect(hero.pos).toBe(to);
    expect(world.turn).toBe(1);
    const after = canon(world);
    expect(canon(loadSolo(trip)!)).toEqual(after);
    first.close();
    const reopened = lost ? beforeMove : storage.clone();
    vi.stubGlobal('localStorage', reopened);
    expect(await hydrate(reopened, trip)).toBe(lost ? 'mirror' : 'local');
    const read = carriedOn(inspectSolo(trip))!;
    expect(read.check).toBeNull();
    const saved = expeditionOf(read.world);
    expect(saved).toEqual(plan);
    const resumed = launch(saved!, trip, 'next');
    expect(canon(resumed.world!)).toEqual(after);
    resumed.send({ type: 'wait' });
    expect(resumed.world!.turn).toBe(2);
    resumed.close();
    forgetSolo(trip);
    expect(loadSolo(trip)).toBeNull();
    for (const [key, value] of otherSaves) expect(reopened.getItem(key)).toBe(value);
  });

  it('keeps the local daily rules and restores the actual gift on restart', () => {
    const dailyRun = soloSession(daily, 'warrior', () => 314, 'T', NO_FOOD, undefined, false, undefined, day);
    const rules = dailyRules(day);
    const start = canon(dailyRun.world!);
    expect(dailyRun.world!.boon).toBe(rules.boon);
    expect(dailyRun.world!.challenges).toBe(rules.challenge);
    dailyRun.send({ type: 'wait' });
    dailyRun.restart();
    expect(canon(dailyRun.world!)).toBe(start);
    dailyRun.close();
    expect(canon(loadSolo(daily)!)).toBe(start);
    expect(loadSolo(trip)).toBeNull();
  });

  it('counts floors the hero reached, not a level generated for a falling item', () => {
    const session = launch({ ...plan, boon: 'scholar' });
    const world = session.world!;
    world.levels[2] = world.levels[1]!;
    expect(milestone(world)).toEqual({ current: 1, target: 6 });
    world.reached = 6;
    expect(milestone(world)).toEqual({ current: 6, target: 6 });
    expect(milestone({ ...world, boon: 'cartographer' })).toEqual({ current: 6, target: 11 });
    session.close();
  });

  it('tracks discovered gold, not the starting purse, and refuses an incompatible saved plan', () => {
    const session = launch({ ...plan, boon: 'purse' });
    const world = session.world!;
    expect(world.heroes[0]!.gold).toBe(150);
    expect(milestone(world)).toEqual({ current: 0, target: 500 });
    expect(expeditionOf({ ...world, boon: 'supplies', challenges: NO_HEALING })).toBeNull();
    expect(expeditionOf({ ...world, run: { ...world.run, seed: expeditionSeeds } })).toBeNull();
    expect(expeditionOf(createWorld(1))).toBeNull();
    session.close();
  });
});
