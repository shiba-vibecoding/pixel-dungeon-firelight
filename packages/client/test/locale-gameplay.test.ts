import { addHero, createItem, createWorld, heroById, HUNGRY } from '@pd/core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { stubBrowser } from './fakedom';

describe.each(['ru', 'en'] as const)('gameplay text: %s', (lang) => {
  const ru = lang === 'ru';
  let t: typeof import('../src/i18n').t;
  let mechCard: typeof import('../src/growmech').mechCard;
  let well: typeof import('../src/placetext').WORDS;
  let trophyText: typeof import('../src/rankui').trophyText;

  beforeAll(async () => {
    vi.resetModules();
    stubBrowser(lang);
    ({ t } = await import('../src/i18n'));
    ({ mechCard } = await import('../src/growmech'));
    ({ WORDS: well } = await import('../src/placetext'));
    ({ trophyText } = await import('../src/rankui'));
  });
  afterAll(() => vi.unstubAllGlobals());

  it('keeps the original and the new item in the right order without assuming gender or case', () => {
    const sword = t.items['weapon.sword'];
    const mace = t.items['weapon.mace'];
    for (const [from, to] of [[sword, mace], [mace, sword]] as const) {
      expect(well.transmuted(from, to)).toBe(`${ru ? 'Колодец перемен' : 'Well of transmutation'}: ${from} → ${to}`);
      expect(t.transmuted(from, to)).toContain(ru ? `Было: ${from}. Стало: ${to}.` : `Before: ${from}. After: ${to}.`);
    }
  });

  it('uses localized labels rather than board IDs in trophy tooltips', () => {
    expect(trophyText({ board: 'daily:2026-03-01', place: 2 })).toBe(ru ? 'День: #2 (2026-03-01)' : 'Day: #2 (2026-03-01)');
    expect(trophyText({ board: 'week:2026-W09', place: 1 })).toBe(ru ? 'Неделя: #1 (2026-W09)' : 'Week: #1 (2026-W09)');
  });

  it('declines scores and live turn counts, including teens and numbers ending in one', () => {
    const world = createWorld(6);
    addHero(world, { id: 'hero', name: 'A', heroClass: 'warrior' });
    const hero = heroById(world, 'hero')!;
    const text = (kind: 'hunger' | 'rest' | 'traps') => mechCard(kind, world, hero).blocks[0]!.textContent;
    expect(mechCard('rest', world, hero).state).toBe(ru ? '+1 к здоровью за 10 ходов' : '+1 health per 10 turns');
    expect(text('traps')).toContain(ru ? 'яд на 4 хода' : 'poisoned for 4 turns');
    for (const [n, points, turns] of [[1, 'очко', 'ход'], [2, 'очка', 'хода'], [5, 'очков', 'ходов'], [11, 'очков', 'ходов'], [21, 'очко', 'ход']] as const) {
      const score = ru ? `${n} ${points}` : n === 1 ? '1 point' : `${n} points`;
      expect(t.shareText(n, 2)).toContain(`${score},`);
      expect(t.shareTextRun(n, 2)).toContain(`${score},`);
      if (ru) expect(t.dailyEnd(n)).toBe(`Ваш результат: ${score}`);
      const steps = Math.ceil(n / 10);
      hero.hunger = HUNGRY - steps * 10;
      hero.hungerTime = 10 * steps - n;
      hero.hp = hero.ht - steps;
      hero.regen = 10 * steps - n;
      const count = ru ? `${n} ${turns}` : n === 1 ? '1 turn' : `${n} turns`;
      expect(text('hunger')).toContain(`${count}${ru ? 'при истощении' : 'while starving'}`);
      expect(text('rest')).toMatch(new RegExp(`${count}$`));
    }
    world.known.push('ring.mending');
    hero.rings = [createItem('ring.mending', 1, 1)];
    expect(mechCard('rest', world, hero).state).toBe(ru ? '+1 к здоровью за 8,3 хода' : '+1 health per 8.3 turns');
  });
});
