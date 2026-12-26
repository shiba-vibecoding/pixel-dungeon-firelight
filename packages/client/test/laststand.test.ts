import { act, addHero, createItem, createMob, createWorld, floorAt, heroWeapon, type ItemKind, levelAt, T } from '@pd/core';
import { describe, expect, it } from 'vitest';
import { FakeEl, stubBrowser } from './fakedom';
import { SAFETY_EN } from '../src/i18n-safety';
import { SAFETY_RU } from '../src/i18n-safety.ru';
import { LastStand } from '../src/laststand';

function run() {
  const world = createWorld(9);
  const hero = addHero(world, { id: 'hero', name: 'A', heroClass: 'warrior' });
  floorAt(world, 1).mobs = [];
  return { world, hero };
}

for (const [locale, w] of [['ru', SAFETY_RU.death.lesson], ['en', SAFETY_EN.death.lesson]] as const) {
  describe(`last stand (${locale})`, () => {
    it('does not treat potions identified by death as known, including after a reconnect', () => {
      for (const known of [false, true]) {
        const { world, hero } = run();
        const recap = new LastStand(w);
        hero.items = [createItem('potion.healing')];
        if (known) world.known.push('potion.healing');
        hero.hp = 1;
        hero.poison = 3;
        recap.observe(1, world, hero);
        expect(recap.lesson(1, hero)).toBe('');
        expect(act(world, hero.id, { type: 'wait' }).ok).toBe(true);
        expect(hero.killedBy).toBe('poison');
        expect(world.known).toContain('potion.healing');
        recap.observe(1, world, hero);
        expect(recap.lesson(1, hero)).toBe(known ? w.cure : '');
        expect(recap.lesson(2, hero)).toBe('');
        recap.reset();
        recap.observe(1, world, hero);
        expect(recap.lesson(1, hero)).toBe('');
      }
    });

    it('requires both knowledge and a remaining dose; never transfers knowledge to another hero', () => {
      for (const [kind, cause, expected] of [
        ['potion.purity', 'gas', w.purity], ['potion.levitation', 'gripping', w.float], ['potion.healing', 'ooze', w.cure],
      ] as const) {
        const { world, hero } = run();
        const recap = new LastStand(w);
        hero.items = [createItem(kind)];
        recap.observe(2, world, hero);
        const fallen = { ...hero, hp: 0, killedBy: cause };
        expect(recap.lesson(2, fallen)).toBe('');
        world.known.push(kind);
        world.turn++;
        recap.observe(2, world, hero);
        expect(recap.lesson(2, fallen)).toBe(expected);
        expect(recap.lesson(2, { ...fallen, id: 'other' })).toBe('');
        expect(recap.lesson(2, { ...fallen, items: [] })).toBe('');
      }
    });

    it('distinguishes a meal, unsafe raw meat and an empty pack', () => {
      const { hero } = run();
      const recap = new LastStand(w);
      const starve = (...food: ItemKind[]) => recap.lesson(0, { ...hero, hp: 0, killedBy: 'hunger', items: food.map((kind) => createItem(kind)) });
      expect(starve('food.meat', 'food.carpaccio')).toBe(w.meal);
      expect(starve('food.meat')).toBe(w.meat);
      expect(starve()).toBe(w.hunger);
    });

    it('keeps hidden equipment out of lessons even if the core subsequently identifies the item in place', () => {
      const { world, hero } = run();
      const recap = new LastStand(w);
      hero.armor = { ...createItem('armor.plate'), levelUnknown: true };
      hero.weapon = { ...createItem('weapon.glaive'), levelUnknown: true };
      const fallen = { ...hero, hp: 0, killedBy: 'thief' };
      recap.observe(0, world, hero);
      delete hero.armor.levelUnknown;
      expect(recap.lesson(0, fallen)).toBe('');
      world.turn++;
      recap.observe(0, world, hero);
      expect(recap.lesson(0, fallen)).toBe(w.armor(6));
      hero.armor = null;
      delete hero.weapon!.levelUnknown;
      world.turn++;
      recap.observe(0, world, hero);
      expect(recap.lesson(0, fallen)).toBe(w.weapon(7));
    });

    it('counts only visible adjacent hunters and prefers a more specific boss tactic', () => {
      const { world, hero } = run();
      const recap = new LastStand(w);
      const level = levelAt(world, 1);
      level.map[hero.pos - 1] = level.map[hero.pos + 1] = T.EMPTY;
      const mobs = floorAt(world, 1).mobs;
      mobs.push(createMob('#1', 'rat', hero.pos - 1, 'hunting', 1), createMob('#2', 'rat', hero.pos + 1, 'sleeping', 1));
      recap.observe(0, world, hero);
      const fallen = { ...hero, hp: 0, killedBy: 'rat' };
      expect(recap.lesson(0, fallen)).toBe(w.surprise);
      mobs[1]!.state = 'hunting';
      world.turn++;
      recap.observe(0, world, hero);
      expect(recap.lesson(0, fallen)).toBe(w.surrounded(2));
      expect(recap.lesson(0, { ...fallen, killedBy: 'goo' })).toBe(w.goo);
    });

    it('uses the maximum fall damage plus one and distinguishes a partially filled vial', () => {
      const { hero } = run();
      const recap = new LastStand(w);
      const fallen = { ...hero, hp: 0, ht: 25, killedBy: 'fall', items: [{ ...createItem('vial'), volume: 6 }] };
      expect(recap.lesson(0, fallen)).toBe(w.fall(13));
      expect(recap.lesson(0, { ...fallen, killedBy: 'gnoll' })).toBe(w.dew(6));
    });
  });
}

describe('the recap window', () => {
  it('shows the clue once, not on a victory, and handles a missile in hand without NaN', async () => {
    stubBrowser('en');
    const root = new FakeEl('div');
    document.getElementById = () => root as unknown as HTMLElement;
    const { showRunEnd } = await import('../src/screens');
    const { growthCard } = await import('../src/growend');
    const { emptyMem } = await import('../src/growmem');
    const { world, hero } = run();
    hero.weapon = createItem('missile.dart');
    const growth = growthCard({
      world, hero, mem: emptyMem(), start: hero, slotOf: () => document.createElement('span'), nameOf: (item) => item.kind,
    });
    const options = {
      title: 'Result', cause: '', hero, score: 0, restartLabel: 'Again', growth,
      lesson: SAFETY_EN.death.lesson.fast, onRestart: () => {}, onExit: () => {},
    };
    showRunEnd({ ...options, victory: false });
    expect(root.textContent.split(options.lesson)).toHaveLength(2);
    expect(root.textContent).not.toContain('NaN');
    expect(root.textContent).toContain(`→${heroWeapon(hero).max}`);
    showRunEnd({ ...options, victory: true });
    expect(root.textContent).not.toContain(options.lesson);
  });
});
