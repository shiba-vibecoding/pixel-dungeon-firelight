import { BOONS, type BoonId, CHALLENGES, type HeroClass, NO_FOOD, NO_HEALING, NO_SCROLLS, type World } from '@pd/core';

// A public, repeatable run. Only these four fields are shared, never a save or a ranked seed.
export interface Expedition {
  seed: number;
  hero: HeroClass;
  boon: BoonId;
  challenge: number;
}

export const crew: readonly HeroClass[] = ['warrior', 'mage', 'rogue', 'huntress'];
// Keep the wire order fixed even if the guide is rearranged.
const gifts: readonly BoonId[] = ['alchemist', 'scholar', 'purse', 'supplies', 'whetstone', 'cartographer'];
const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const validMask = CHALLENGES.reduce((bits, c) => bits | c.mask, 0);
export const expeditionSeeds = 32 ** 5;

export function conflicts(boon: BoonId): number {
  if (boon === 'supplies') return NO_FOOD | NO_HEALING;
  if (boon === 'scholar' || boon === 'cartographer') return NO_SCROLLS;
  return 0;
}

/** Five digits of map, three of rules (including a version), one to catch a mistyped digit. */
export function expeditionCode(plan: Expedition): string {
  let rules = 4096 + crew.indexOf(plan.hero) * 1024 + gifts.indexOf(plan.boon) * 128 + plan.challenge;
  let map = plan.seed;
  let text = '';
  let check = 0;
  for (let i = 0; i < 8; i++) {
    const digit = (i < 5 ? map : rules) & 31;
    if (i < 5) map >>>= 5;
    else rules >>>= 5;
    text += alphabet[digit];
    check += digit * (2 * i + 1);
  }
  return text.slice(0, 5) + '-' + text.slice(5) + alphabet[check & 31];
}

export function readExpedition(input: string): Expedition | null {
  if (input.length > 24) return null;
  const code = input.toUpperCase().replace(/[-\s]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  if (code.length !== 9) return null;
  let seed = 0;
  let rules = 0;
  for (let i = 0; i < 8; i++) {
    const digit = alphabet.indexOf(code[i]!);
    if (digit < 0) return null;
    if (i < 5) seed += digit * 32 ** i;
    else rules += digit * 32 ** (i - 5);
  }
  const hero = crew[(rules >>> 10) & 3];
  const boon = gifts[(rules >>> 7) & 7];
  const challenge = rules & 127;
  if ((rules >>> 12) !== 1 || !hero || !boon || (challenge & ~validMask) || (challenge & conflicts(boon))) return null;
  const plan = { seed, hero, boon, challenge };
  return expeditionCode(plan).replace('-', '') === code ? plan : null;
}

/** Only for the expedition slot. Recover the exact challenge even after another tab took over. */
export function expeditionOf(world: World): Expedition | null {
  const hero = world.heroes[0]?.heroClass;
  const boon = BOONS.find((id) => id === world.boon);
  const seed = world.run.seed;
  if (!hero || !crew.includes(hero) || !boon || !Number.isInteger(seed) || seed < 0 || seed >= expeditionSeeds) return null;
  if (!Number.isInteger(world.challenges) || (world.challenges & (conflicts(boon) | ~validMask))) return null;
  return { hero, boon, seed, challenge: world.challenges };
}

/** Personal milestones, never a change to turn resolution, loot, or the score. */
export function milestone(world: World): { current: number; target: number } {
  const hero = world.heroes[0]!;
  switch (world.boon) {
    case 'purse': return { current: hero.stats?.gold ?? 0, target: 500 };
    case 'alchemist': return { current: hero.stats?.brewed ?? 0, target: 2 };
    case 'whetstone': return { current: hero.kills, target: 20 };
    case 'supplies': return { current: hero.lvl, target: 8 };
    case 'scholar': return { current: Math.max(hero.depth, world.reached ?? 0), target: 6 };
    case 'cartographer': return { current: Math.max(hero.depth, world.reached ?? 0), target: 11 };
    default: return { current: 0, target: 1 };
  }
}
