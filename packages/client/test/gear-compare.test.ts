import { act, addHero, createItem, createWorld, floorAt, type HeroClass, heroAttackDelay, heroAttackSkill, heroDefenseSkill, heroSpeed, type Item } from '@pd/core';
import { describe, expect, it } from 'vitest';
import { type FakeEl, say, stubBrowser } from './fakedom';
import { compare } from '../src/growth';

stubBrowser('ru');
const { compareBlock } = await import('../src/growcard');
const { GROW_WORDS } = await import('../src/i18n-grow');
const { itemInfo } = await import('../src/itemtext');

function setup(heroClass: HeroClass = 'warrior') {
  const world = createWorld(5);
  const floor = floorAt(world, 1);
  floor.mobs = [];
  floor.respawn = 1e9;
  const hero = addHero(world, { id: 'p', name: 'P', heroClass });
  const draw = (item: Item) => compareBlock(hero, item, world) as unknown as FakeEl;
  return { world, hero, draw };
}

describe('comparisons in the pack and at the shop', () => {
  it('previews real weapon accuracy, attack rate and switch time without advancing the dungeon', () => {
    const { world, hero, draw } = setup();
    const gear = createItem('weapon.spear');
    gear.imbue = 'speed';
    hero.items = [gear];
    hero.rings = [createItem('ring.accuracy', 1, 2), createItem('ring.haste', 1, 2)];
    world.known.push('ring.accuracy', 'ring.haste');
    hero.slowed = 50;
    const snapshot = JSON.stringify(world);
    const before = hero.time;
    const c = compare(hero, gear, world)!;
    expect(c.worn!.skill).toBe(heroAttackSkill(hero));
    expect(c.worn!.rate).toBeCloseTo(1 / heroAttackDelay(hero));
    expect(c.heavier).toBe(1);
    expect(draw(gear).textContent).toContain('Не хватает силы: 1');
    expect(draw(gear).textContent).toContain('Нужна сила1112');
    expect(JSON.stringify(world)).toEqual(snapshot);
    expect(act(world, hero.id, { type: 'equip', item: 0 }).ok).toBe(true);
    expect(c.this.skill).toBe(heroAttackSkill(hero));
    expect(c.this.rate).toBeCloseTo(1 / heroAttackDelay(hero));
    expect(c.swap).toBeCloseTo(hero.time - before, 6);
  });

  it('includes both the old and new armour in the time cost, and the loss of freerunning', () => {
    const { world, hero } = setup('rogue');
    hero.subclass = 'freerunner';
    hero.str = 14;
    const gear = createItem('armor.plate');
    hero.items = [gear];
    const c = compare(hero, gear, world)!;
    const before = hero.time;
    expect(c.worn!.skill).toBe(heroDefenseSkill(hero));
    expect(c.worn!.rate).toBe(heroSpeed(hero));
    expect(act(world, hero.id, { type: 'equip', item: 0 }).ok).toBe(true);
    expect(c.this.skill).toBe(heroDefenseSkill(hero));
    expect(c.this.rate).toBe(heroSpeed(hero));
    expect(c.this.rate).toBeLessThan(c.worn!.rate);
    expect(c.swap).toBeCloseTo(hero.time - before, 6);
  });

  it('keeps hidden levels, curses, ring kinds and hidden haste out of the entire card', () => {
    const { world, hero, draw } = setup();
    const gear = createItem('armor.mail', 1, 5);
    gear.levelUnknown = true;
    hero.armor!.levelUnknown = true;
    hero.armor!.curseUnknown = true;
    hero.rings = [createItem('ring.haste', 1, 8)];
    const original = say(draw(gear));
    expect(original).toContain('После?');
    expect(original).toContain('уровень неизвестен');
    expect(original).not.toContain('class="up"');
    gear.level = -2;
    hero.armor!.level = 7;
    hero.armor!.cursed = true;
    hero.rings = [createItem('ring.evasion', 1, 3)];
    expect(say(draw(gear))).toEqual(original);
    delete hero.armor!.curseUnknown;
    expect(compare(hero, gear, world)?.swap).toBeNull();
    expect(draw(gear).textContent).toContain('проклятие');
  });

  it('honours weakness, empty hands, equipped missiles and the huntress exception', () => {
    const { world, hero, draw } = setup('huntress');
    hero.str = 11;
    hero.weapon = null;
    const gear = createItem('weapon.dagger');
    expect(compare(hero, gear, world)).toMatchObject({ this: { bonus: 0 }, worn: { lo: 1, hi: 2 }, swap: 1 });
    hero.weapon = createItem('missile.boomerang');
    hero.weakened = 10;
    expect(compare(hero, gear, world)).toMatchObject({ heavier: 1, worn: { skill: heroAttackSkill(hero) }, swap: 2 });
    expect(itemInfo(world, hero, gear).join(' ')).toContain('Слишком тяжело');
    expect(draw(gear).textContent).toContain('Не хватает силы: 1');
    expect(compareBlock(hero, hero.weapon, world)).toBeNull();
    expect(compareBlock(hero, hero.armor!, world)).toBeNull();
  });

  it('labels equip times correctly in both languages', () => {
    const { ru, en } = GROW_WORDS;
    expect(['1', '2', '5', '12', '1,5'].map(ru.card.swap)).toEqual(['Смена: 1 ход', 'Смена: 2 хода', 'Смена: 5 ходов', 'Смена: 12 ходов', 'Смена: 1,5 хода']);
    expect(['1', '1.5'].map(en.card.swap)).toEqual(['Equip: 1 turn', 'Equip: 1.5 turns']);
  });
});
