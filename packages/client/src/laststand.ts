import { adjacent, armorStats, type Hero, heroStr, heroWeapon, isAlive, itemDef, type ItemKind, levelKnown, type World } from '@pd/core';
import type { SAFETY_EN } from './i18n-safety';
import { seenEnemies } from './sight';

type Lessons = typeof SAFETY_EN.death.lesson;

/**
 * One tactical observation, never a promise that another move would have saved the run.
 * The core identifies ALL belongings at game over, mutating even the items we last saw.
 * Keep only facts the player knew while alive, never references to the world or its gear.
 */
export class LastStand {
  private last?: {
    generation: number; seed: number; turn: number; id: string;
    healing: boolean; purity: boolean; levitation: boolean;
    weapon: number; armor: number; surrounded: number;
  };

  constructor(private readonly words: Lessons) {}

  reset(): void {
    this.last = undefined;
  }

  observe(generation: number, world: World, hero: Hero): void {
    const prev = this.last;
    if (world.over || !isAlive(hero)) return;
    if (prev?.generation === generation && prev.seed === world.run.seed && prev.turn === world.turn && prev.id === hero.id) return;
    let surrounded = 0;
    for (const mob of seenEnemies(world, hero)) {
      if (mob.state === 'hunting' && adjacent(hero.pos, mob.pos)) surrounded++;
    }
    this.last = {
      generation, seed: world.run.seed, turn: world.turn, id: hero.id,
      healing: world.known.includes('potion.healing'),
      purity: world.known.includes('potion.purity'),
      levitation: world.known.includes('potion.levitation'),
      weapon: hero.weapon && levelKnown(hero.weapon) ? heroWeapon(hero).str - heroStr(hero) : 0,
      armor: hero.armor && levelKnown(hero.armor) ? armorStats(hero.armor).str - heroStr(hero) : 0,
      surrounded,
    };
  }

  lesson(generation: number, hero: Hero): string {
    if (isAlive(hero) || !hero.killedBy) return '';
    const last = this.last?.generation === generation && this.last.id === hero.id ? this.last : undefined;
    const w = this.words;
    const has = (kind: ItemKind) => hero.items.some((i) => i.kind === kind && i.qty > 0);
    const healing = last?.healing && has('potion.healing');
    switch (hero.killedBy) {
      case 'hunger':
        if (hero.items.some((i) => itemDef(i.kind).category === 'food' && i.kind !== 'food.meat')) return w.meal;
        if (has('food.meat')) return w.meat;
        return w.hunger;
      case 'fall':
        return last?.levitation && has('potion.levitation') ? w.float : w.fall(Math.trunc(hero.ht / 2) + 1);
      case 'gripping':
        if (last?.levitation && has('potion.levitation')) return w.float;
        break;
      case 'gas':
        if (last?.purity && has('potion.purity')) return w.purity;
        break;
      case 'poison':
      case 'ooze':
        if (healing) return w.cure;
        break;
      case 'bones':
      case 'skeleton': return w.bones;
      case 'goo': return w.goo;
      case 'tengu': return w.tengu;
      case 'dm300': return w.dm300;
      case 'king': return w.king;
      case 'yog':
      case 'rottingFist':
      case 'burningFist': return w.yog;
      case 'shaman': return w.shaman;
      case 'warlock': return w.warlock;
      case 'eye': return w.eye;
      case 'scorpio':
      case 'acidic': return w.scorpio;
      case 'piranha': return w.piranha;
      case 'elemental': return w.elemental;
    }
    if (last) {
      if (last.surrounded >= 2) return w.surrounded(last.surrounded);
      if (last.armor > 0) return w.armor(last.armor);
      if (last.weapon > 0) return w.weapon(last.weapon);
    }
    if (healing) return w.healing;
    const dew = hero.items.find((i) => i.kind === 'vial' && i.volume)?.volume;
    if (dew && dew < 10) return w.dew(dew);
    if (hero.killedBy === 'crab' || hero.killedBy === 'bat') return w.fast;
    if (hero.killedBy === 'rat' || hero.killedBy === 'gnoll') return w.surprise;
    return '';
  }
}
