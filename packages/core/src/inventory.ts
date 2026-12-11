import { mend, wear } from './wear';
import { chargesKnown, identify, isIdentified, learn, WAND_USAGES_TO_KNOW } from './ident';
import {
  BACKPACK_SIZE, beckon, createMob, heroSpeed, isShopkeeper, statsOf, type Hero, heroRangedSkill, isAlive, maxExp, type Mob, mobStats, STARVING, type SubClass,
  SUBCLASSES,
} from './actors';
import { ballistica, randomTeleportCell } from './ai';
import { attack, charArmor, CRIPPLE_TURNS, earnExp, hurt } from './combat';
import { fearless, TERROR_TURNS } from './enchant';
import { conjureImages } from './allies';
import {
  canEnter, charAt, type Ctx, dispelInvisibility, dropItem, enterCell, exploredCells, heroView, isHero, isPassable, isWater, landItem, leaveCell,
} from './floor';
import {
  buyPrice, createItem, type Heap, isStackable, type Item, itemDef, ItemGenerator, type ItemKind, itemPrice,
  magicMissileDamage, missileStats, wandMaxCharges,
} from './items';
import { discoverable } from './level/flags';
import { adjacent, distance, LENGTH, NEIGHBOURS4, NEIGHBOURS8, NEIGHBOURS9 } from './level/geometry';
import { discover, F, hasFlag, T } from './level/terrain';
import { type Burst, burst, immuneTo, trapAt, triggerTrap } from './traps';
import { plant, SEED_PLANTS, stepOnPlant } from './plants';
import { zapWand } from './wands';
import { mine, mineProblem, TIME_TO_MINE } from './smith';
import { transmute } from './transmute';
import { DEW_VIAL_VOLUME, drinkFromVial } from './vial';
import { hasRoom } from './bags';
import { wipeOut } from './altar';
import { applyArmorKit, CLASS_ARMOR, CLASS_ARMOR_OF, classSpecial, specialProblem, TIME_TO_APPLY_KIT } from './classArmor';
import type { World } from './world';
import { scaleMob } from './party';
import { underChallenges } from './challenges';
import {
  canTarget, enchantItem, isBalanceTarget, isItemRef, isKitTarget, isTargetedScroll, itemAt, type ItemRef, TARGET_PROBLEMS, type TargetedScroll, upgradeItem,
} from './scrolls';

/*
 * Picking things up, drinking, reading, equipping and dropping. Dropping is
 * also how heroes hand items to each other in a party.
 */

export type InventoryAction =
  | { type: 'pickup' }
  /**
   * Hero.actOpenChest: open a chest, a tomb or remains from the next cell (or the one the hero
   * stands on); what they held then lies there, to be picked up.
   */
  | { type: 'open'; cell: number }
  /**
   * Drink a potion, read a scroll or eat. Scrolls of upgrade, enchantment and
   * identify act on the item chosen `on` (see scrolls.ts); `target` is how older
   * clients chose between the weapon and the armour worn.
   */
  | { type: 'use'; item: number; on?: ItemRef; target?: 'weapon' | 'armor' }
  /**
   * The second step of reading a scroll of upgrade, enchantment or identify the party did not know (Hero.pendingScroll):
   * the item it is read on, chosen once the scroll is known (InventoryScroll's selector).
   */
  | { type: 'scrollTarget'; on: ItemRef }
  /** The same, given up: «Are you sure? The scroll will be wasted» answered with a yes. The scroll is lost and the reading takes its time. */
  | { type: 'scrollCancel' }
  /**
   * Put on, or take up, something from the pack. With two rings worn already a third asks which of them comes off (Ring.doEquip's
   * WndOptions): `replace`, 0 or 1 for the ring worn in that place, is then required, and the new ring takes its place.
   */
  | { type: 'equip'; item: number; replace?: 0 | 1 }
  /** Drop something from the pack, or something worn (EquipableItem.doDrop: taken off first, a cursed one will not). */
  | { type: 'drop'; item: ItemRef }
  /**
   * Throw a dart, the boomerang, a potion or any other thing at a cell; it flies until it hits someone or something.
   * `item` may name something worn ('weapon', 'armor', 'ring0', 'ring1'): EquipableItem.cast takes it off first (a cursed one
   * will not come off, and is not thrown), which costs the time of taking it off, and then it flies like anything else.
   */
  | { type: 'throw'; item: ItemRef; target: number }
  /** Zap a wand at a cell. */
  | { type: 'zap'; item: number; target: number }
  /** Buy the shop's ware the hero stands on. */
  | { type: 'buy' }
  /** Sell an item from the pack to the shopkeeper next to the hero. */
  | { type: 'sell'; item: number }
  /** Take off a worn ring, back into the pack. */
  | { type: 'remove'; ring: number }
  /**
   * Take the weapon in hand (the default) or the armour worn off (EquipableItem's UNEQUIP), into the pack or, with no room there,
   * at the hero's feet. Armour takes two turns over it (Armor.time2equip), a weapon one.
   */
  | { type: 'unequip'; slot?: 'weapon' | 'armor' }
  /** Read the Tome of Mastery and master one of the two ways of the hero's class. */
  | { type: 'master'; item: number; subclass: SubClass }
  /** Mine the vein of dark gold next to the hero with the blacksmith's pickaxe. */
  | { type: 'mine' }
  /** The special ability of the class armour worn: a cell for the warrior's leap and the rogue's smoke bomb. */
  | { type: 'special'; target?: number }
  /** Balance a melee weapon with a weightstone, for speed or accuracy: the one in the pack at weapon, or the one in hand. */
  | { type: 'balance'; item: number; weapon?: number; imbue: 'speed' | 'accuracy' };

const INVENTORY_ACTIONS: ReadonlySet<string> = new Set([
  'pickup', 'open', 'use', 'scrollTarget', 'scrollCancel', 'equip', 'drop', 'throw', 'zap', 'buy', 'sell', 'remove', 'unequip', 'master', 'mine', 'special', 'balance',
]);

export function isInventoryAction(action: { type: string }): action is InventoryAction {
  return INVENTORY_ACTIONS.has(action.type);
}

/** Why a cursed item will not come off. */
const CURSED = 'it is cursed: you cannot take it off';

const TIME_TO_PICK_UP = 1;
/** Key.TIME_TO_UNLOCK. */
const TIME_TO_UNLOCK = 1;
const TIME_TO_USE = 1;
const TIME_TO_EQUIP = 1;
const TIME_TO_DROP = 1;
const TIME_TO_THROW = 1;
/** Plant.Seed.TIME_TO_PLANT. */
const TIME_TO_PLANT = 1;
const TIME_TO_ZAP = 1;
const TIME_TO_EAT = 3;
/** PhantomFish.TIME_TO_EAT. */
const TIME_TO_EAT_FISH = 2;
/** Weightstone.TIME_TO_APPLY. */
const TIME_TO_BALANCE = 2;
/** TomeOfMastery.TIME_TO_READ. */
const TIME_TO_READ_TOME = 10;
/** Light.DURATION. */
const LIGHT_TURNS = 250;

const MIND_VISION_DURATION = 20;
const INVISIBILITY_DURATION = 15;
/** Levitation.DURATION; GasesImmunity lasts 5 turns in the original, but here gas has no lingering cloud to outlast. */
const LEVITATION_DURATION = 20;
const GAS_IMMUNITY_DURATION = 15;

/** The backpack slot of a golden key for the hero's current depth, or -1. */
const goldenKeyFor = (hero: Hero): number =>
  hero.items.findIndex((item) => item.kind === 'key.golden' && item.depth === hero.depth);

function heapAt(world: World, hero: Hero): Heap | undefined {
  return world.floors[hero.depth]?.heaps.find((heap) => heap.pos === hero.pos);
}

export function inventoryProblem(world: World, hero: Hero, action: InventoryAction): string | null {
  if (action.type === 'pickup') {
    const heap = heapAt(world, hero);
    if (!heap) return 'nothing here';
    if ((heap.kind === 'lockedChest' || heap.kind === 'crystalChest') && goldenKeyFor(hero) < 0) return 'the chest is locked';
    if (heap.kind === 'hidden') return 'nothing here';
    return heap.kind === 'forSale' ? 'that is for sale' : null;
  }
  if (action.type === 'open') {
    const heap = Number.isInteger(action.cell) ? world.floors[hero.depth]?.heaps.find((h) => h.pos === action.cell) : undefined;
    if (!heap || heap.kind === 'heap' || heap.kind === 'forSale' || heap.kind === 'hidden') return 'nothing to open';
    if (heap.pos !== hero.pos && !adjacent(heap.pos, hero.pos)) return 'too far away';
    if ((heap.kind === 'lockedChest' || heap.kind === 'crystalChest') && goldenKeyFor(hero) < 0) return 'the chest is locked';
    return null;
  }
  if (action.type === 'scrollTarget' || action.type === 'scrollCancel') {
    const pending = hero.pendingScroll;
    if (!pending) return 'you are not reading a scroll';
    if (action.type === 'scrollCancel') return null;
    if (!isItemRef(action.on)) return 'bad target';
    const chosen = itemAt(hero, action.on);
    if (!chosen) return 'no such item';
    return canTarget(world, pending.kind, chosen) ? null : TARGET_PROBLEMS[pending.kind];
  }
  if (action.type === 'mine') return mineProblem(world, hero);
  if (action.type === 'special') return specialProblem(world, hero, action.target);
  if (action.type === 'unequip') {
    if (action.slot !== undefined && action.slot !== 'weapon' && action.slot !== 'armor') return 'bad slot';
    const slot = action.slot ?? 'weapon';
    const worn = hero[slot];
    if (!worn) return slot === 'weapon' ? 'nothing in hand' : 'you wear no armour';
    // EquipableItem.doUnequip: a cursed weapon will not leave the hand, nor cursed armour the body.
    return worn.cursed ? CURSED : null;
  }
  if (action.type === 'remove') {
    if (!Number.isInteger(action.ring) || !hero.rings[action.ring]) return 'no such ring';
    // EquipableItem.doUnequip: a cursed ring stays; with no room in the pack, the ring falls at the hero's feet.
    return hero.rings[action.ring]!.cursed ? CURSED : null;
  }
  if (action.type === 'buy') {
    const heap = heapAt(world, hero);
    const ware = heap?.kind === 'forSale' ? heap.items[0] : undefined;
    if (!ware) return 'nothing for sale here';
    if (hero.gold < buyPrice(ware, hero.depth, world.known.includes(ware.kind), haggles(hero))) return 'not enough gold';
    return hasRoom(hero, ware) ? null : 'your pack is full';
  }
  // A throw may name something worn, too (EquipableItem.cast).
  const item = action.type === 'throw' || action.type === 'drop'
    ? (isItemRef(action.item) ? itemAt(hero, action.item) : undefined)
    : Number.isInteger(action.item) ? hero.items[action.item] : undefined;
  if (!item) return 'no such item';
  const category = itemDef(item.kind).category;
  switch (action.type) {
    case 'use':
      if (!['potion', 'scroll', 'food', 'torch', 'kit', 'honeypot', 'vial', 'wipeout', 'seed'].includes(category) && item.kind !== 'quest.fish') {
        return 'that cannot be used';
      }
      if (category === 'vial' && !item.volume) return 'your dew vial is empty';
      if (category === 'wipeout' && (hero.blind ?? 0) > 0) return 'you cannot read while blinded';
      if (action.target !== undefined && action.target !== 'weapon' && action.target !== 'armor') return 'bad target';
      if (action.on !== undefined && !isItemRef(action.on)) return 'bad target';
      if (category === 'kit') return kitProblem(hero, action);
      return isTargetedScroll(item.kind) ? scrollTargetProblem(world, hero, item.kind, action) : null;
    case 'equip': {
      if (category !== 'weapon' && category !== 'armor' && category !== 'ring' && category !== 'missile') return 'that cannot be equipped';
      // MissileWeapon.actions: only a huntress and a rogue may hold the thrown ones in their hands.
      if (category === 'missile' && hero.heroClass !== 'huntress' && hero.heroClass !== 'rogue') return 'that cannot be equipped';
      // A cursed item, once worn, will not come off (EquipableItem.doUnequip).
      if (category === 'ring') {
        if (hero.rings.length < 2) return null;
        // Ring.doEquip: both hands full, one of the two rings must be chosen to come off.
        if (action.replace !== 0 && action.replace !== 1) return 'choose the ring to take off';
        return hero.rings[action.replace]!.cursed ? CURSED : null;
      }
      // ClassArmor.doEquip: class armour is for its own class only.
      if (CLASS_ARMOR.includes(item.kind) && item.kind !== CLASS_ARMOR_OF[hero.heroClass]) return 'that armour is not made for you';
      return hero[category === 'armor' ? 'armor' : 'weapon']?.cursed ? CURSED : null;
    }
    case 'drop':
      // EquipableItem.doDrop: something worn must first come off, and a cursed one will not.
      return isWornRef(action.item) && item.cursed ? CURSED : null;
    case 'balance': {
      if (category !== 'weightstone') return 'that is no weightstone';
      if (action.imbue !== 'speed' && action.imbue !== 'accuracy') return 'bad choice';
      const weapon = action.weapon === undefined ? hero.weapon : Number.isInteger(action.weapon) ? hero.items[action.weapon] : undefined;
      if (!weapon || !isBalanceTarget(weapon)) return 'choose a melee weapon';
      return weapon.imbue === action.imbue ? 'it is balanced that way already' : null;
    }
    case 'master':
      if (item.kind !== 'tome.mastery') return 'that is no tome';
      if (hero.subclass) return 'you have already mastered a way';
      return SUBCLASSES[hero.heroClass].includes(action.subclass) ? null : 'not a way for you';
    case 'sell':
      if (!shopkeeperBeside(world, hero)) return 'nobody to sell to';
      return itemPrice(item, world.known.includes(item.kind)) > 0 ? null : 'nobody would buy that';
    case 'throw':
    case 'zap': {
      // Item.AC_THROW: anything in the pack may be thrown (a bag would scatter what it holds: not that).
      const fits = action.type === 'throw' ? category !== 'bag' : category === 'wand';
      if (!fits) return `that cannot be ${action.type === 'throw' ? 'thrown' : 'zapped'}`;
      // EquipableItem.cast: worn, it must first come off, and a cursed one will not.
      // (A worn stack of darts is not taken off: only the last one is.)
      if (action.type === 'throw' && isWornRef(action.item) && item.qty === 1 && item.cursed) return CURSED;
      if (!Number.isInteger(action.target) || action.target < 0 || action.target >= LENGTH || action.target === hero.pos) {
        return 'bad target';
      }
      // Wand.actions: no zapping a wand known to be empty; one of unknown charges may be tried, and fizzle.
      return action.type === 'zap' && (item.charges ?? 0) <= 0 && chargesKnown(item) ? 'the wand is out of charges' : null;
    }
  }
}

/** Performs an inventory action and says how long it took. */
export function performInventory(ctx: Ctx, hero: Hero, action: InventoryAction): number {
  switch (action.type) {
    case 'pickup':
      pickUp(ctx, hero);
      return TIME_TO_PICK_UP;
    case 'open':
      openHeap(ctx, hero, ctx.floor.heaps.find((h) => h.pos === action.cell)!);
      return TIME_TO_UNLOCK;
    case 'mine':
      mine(ctx, hero);
      return TIME_TO_MINE;
    case 'special':
      return classSpecial(ctx, hero, action.target);
    case 'balance': {
      // Weightstone.apply: the stone is used up, and the weapon balanced the chosen way.
      const weapon = action.weapon === undefined ? hero.weapon! : hero.items[action.weapon]!;
      const stone = hero.items[action.item]!;
      weapon.imbue = action.imbue;
      // Weightstone.apply: the weapon comes out mended, too.
      mend(weapon);
      if (--stone.qty <= 0) hero.items.splice(action.item, 1);
      ctx.effects.push({ type: 'balanced', hero: hero.id, item: weapon });
      return TIME_TO_BALANCE;
    }
    case 'scrollTarget': {
      // InventoryScroll's selector answered: the scroll, known and out of the pack since it was read, acts on the item chosen.
      const pending = hero.pendingScroll!;
      const target = itemAt(hero, action.on)!;
      delete hero.pendingScroll;
      readOn(ctx, hero, pending.kind, target);
      return TIME_TO_USE;
    }
    case 'scrollCancel': {
      // InventoryScroll.confirmCancelation answered with a yes: the scroll is wasted, its reading all the same.
      const { kind } = hero.pendingScroll!;
      delete hero.pendingScroll;
      ctx.effects.push({ type: 'scrollWasted', hero: hero.id, kind });
      return TIME_TO_USE;
    }
    case 'use':
      if (readsInTwoSteps(ctx.world, hero.items[action.item]!.kind)) {
        // Only a live plan gets here (act() begins a reading itself): the same, without the clock.
        beginScrollRead(ctx, hero, action.item);
        return 0;
      }
      if (itemDef(hero.items[action.item]!.kind).category === 'food') {
        eat(ctx, hero, action.item);
        return TIME_TO_EAT;
      }
      if (itemDef(hero.items[action.item]!.kind).category === 'wipeout') {
        const scroll = hero.items[action.item]!;
        if (--scroll.qty <= 0) hero.items.splice(action.item, 1);
        wipeOut(ctx, hero);
        return TIME_TO_USE;
      }
      if (hero.items[action.item]!.kind === 'quest.fish') {
        // PhantomFish.execute: eaten, it leaves the hero unseen for a while.
        hero.items.splice(action.item, 1);
        hero.invisible = Math.max(hero.invisible, INVISIBILITY_DURATION);
        ctx.effects.push({ type: 'ate', hero: hero.id, kind: 'quest.fish', outcome: 'invisible' });
        return TIME_TO_EAT_FISH;
      }
      if (itemDef(hero.items[action.item]!.kind).category === 'vial') {
        drinkFromVial(ctx, hero, hero.items[action.item]!);
        return TIME_TO_USE;
      }
      if (itemDef(hero.items[action.item]!.kind).category === 'seed') {
        // Plant.Seed.execute, AC_PLANT: one seed, planted (or let fall) at the hero's feet.
        const seed = hero.items[action.item]!;
        if (--seed.qty <= 0) hero.items.splice(action.item, 1);
        seedLands(ctx, hero, seed.kind, hero.pos);
        return TIME_TO_PLANT;
      }
      if (itemDef(hero.items[action.item]!.kind).category === 'honeypot') {
        // Honeypot.execute: shattered right where the hero stands.
        const pot = hero.items[action.item]!;
        if (--pot.qty <= 0) hero.items.splice(action.item, 1);
        shatterHoneypot(ctx, hero.pos);
        return TIME_TO_THROW;
      }
      if (itemDef(hero.items[action.item]!.kind).category === 'kit') {
        applyArmorKit(ctx, hero, action.item, itemAt(hero, (action.on ?? action.target)!)!);
        return TIME_TO_APPLY_KIT;
      }
      if (itemDef(hero.items[action.item]!.kind).category === 'torch') {
        // Torch.execute: lit, it lights the way for a good while.
        const torch = hero.items[action.item]!;
        if (--torch.qty <= 0) hero.items.splice(action.item, 1);
        hero.light = Math.max(hero.light, LIGHT_TURNS);
        ctx.effects.push({ type: 'lit', hero: hero.id });
        return TIME_TO_USE;
      }
      use(ctx, hero, action.item, scrollTarget(ctx.world, hero, hero.items[action.item]!.kind, action));
      return TIME_TO_USE;
    case 'master':
      // TomeOfMastery.choose: the tome is used up, and the hero takes a new way.
      hero.items.splice(action.item, 1);
      hero.subclass = action.subclass;
      ctx.effects.push({ type: 'mastered', hero: hero.id, subclass: action.subclass });
      return TIME_TO_READ_TOME;
    case 'unequip': {
      // EquipableItem.doUnequip with `collect`: into the pack or, with no room there, down at the hero's feet.
      const slot = action.slot ?? 'weapon';
      const time = timeToUnequip(hero, slot);
      takeOff(ctx, hero, slot);
      return time;
    }
    case 'remove':
      // The same, for a ring (Ring.doUnequip).
      takeOff(ctx, hero, action.ring === 0 ? 'ring0' : 'ring1');
      return TIME_TO_EQUIP;
    case 'equip': {
      const item = hero.items[action.item]!;
      const category = itemDef(item.kind).category;
      // Item.detach, and later the old one is collected (Item.collect: the end of the pack, or onto a stack of its kind).
      hero.items.splice(action.item, 1);
      if (category === 'ring') {
        // Ring.doEquip: with two on, the one chosen comes off first (a turn: Ring.doUnequip's spend), and the new one takes its place.
        let time = TIME_TO_EQUIP;
        let at = hero.rings.length;
        if (hero.rings.length >= 2) {
          at = action.replace!;
          time += TIME_TO_EQUIP;
          takeOff(ctx, hero, at === 0 ? 'ring0' : 'ring1');
        }
        hero.rings.splice(at, 0, item);
        ctx.effects.push({ type: 'equipped', hero: hero.id, item });
        // Ring.doEquip: put on, a ring's curse is known (it binds itself at once, if it is cursed).
        delete item.curseUnknown;
        if (item.cursed) ctx.effects.push({ type: 'cursedEquip', hero: hero.id, item });
        // RingBuff.attachTo: a rogue knows a ring for what it is the moment it is on.
        if (hero.heroClass === 'rogue' && learn(ctx.world, item.kind)) ctx.effects.push({ type: 'identified', hero: hero.id, kind: item.kind });
        return time;
      }
      // A thrown weapon in the hand (a huntress's or a rogue's) is a weapon here too.
      const slot = category === 'armor' ? 'armor' : 'weapon';
      // The one worn comes off first: a turn (a weapon), two over their speed (armour, still worn as it is taken off).
      let time = 0;
      if (hero[slot]) {
        time += timeToUnequip(hero, slot);
        takeOff(ctx, hero, slot);
      }
      hero[slot] = item;
      ctx.effects.push({ type: 'equipped', hero: hero.id, item });
      // KindOfWeapon.doEquip and Armor.doEquip: in hand or worn, its curse is known.
      delete item.curseUnknown;
      if (item.cursed) ctx.effects.push({ type: 'cursedEquip', hero: hero.id, item });
      // Armor.doEquip: spendAndNext(time2equip), now with the new armour on.
      return time + timeToUnequip(hero, slot);
    }
    case 'drop': {
      // EquipableItem.doDrop: something worn is taken off first (`hero.spend(time2equip)`), then dropped as anything is.
      if (!isWornRef(action.item)) return dropFromPack(ctx, hero, action.item);
      const undressing = timeToUnequip(hero, action.item);
      hero.items.push(unwear(hero, action.item));
      return undressing + dropFromPack(ctx, hero, hero.items.length - 1);
    }
    case 'throw': {
      // EquipableItem.cast: something worn comes off first (`hero.spend(time2equip)`, no turn ends there), then it flies as any item
      // does. A worn stack of darts is not taken off, one flies out of the hand (`quantity == 1 &&`).
      let index = isWornRef(action.item) ? -1 : action.item;
      const thrown = isWornRef(action.item) ? itemAt(hero, action.item)! : hero.items[index]!;
      let undressing = 0;
      // Boomerang.cast: thrown from the hand, it circles back into the hand (circleBack: `spend(-TIME_TO_EQUIP)`).
      const returning = isWornRef(action.item) && thrown.qty === 1 && thrown.kind === 'missile.boomerang';
      if (isWornRef(action.item) && thrown.qty === 1 && !returning) {
        undressing = timeToUnequip(hero, action.item);
        hero.items.push(unwear(hero, action.item));
        index = hero.items.length - 1;
      }
      // Shuriken fly twice as fast as anything else (Shuriken.DLY).
      const delay = itemDef(thrown.kind).category === 'missile' ? missileStats(thrown).delay : 1;
      throwItem(ctx, hero, thrown, index, action.target);
      return undressing + TIME_TO_THROW * delay;
    }
    case 'zap':
      zap(ctx, hero, action.item, action.target);
      return TIME_TO_ZAP;
    case 'buy': {
      // WndTradeItem.buy: the gold goes, the ware comes into the pack.
      const heap = heapAt(ctx.world, hero)!;
      const item = heap.items.shift()!;
      const price = buyPrice(item, hero.depth, ctx.world.known.includes(item.kind), haggles(hero));
      hero.gold -= price;
      collect(hero, item);
      if (heap.items.length === 0) ctx.floor.heaps.splice(ctx.floor.heaps.indexOf(heap), 1);
      else heap.kind = 'heap'; // Anything beneath the one ware in an older save is not for sale.
      ctx.effects.push({ type: 'bought', hero: hero.id, item, price });
      return TIME_TO_PICK_UP;
    }
    case 'sell': {
      // WndTradeItem.sellAll: the whole stack, at the item's own price.
      const item = hero.items.splice(action.item, 1)[0]!;
      const price = itemPrice(item, ctx.world.known.includes(item.kind));
      hero.gold += price;
      ctx.effects.push({ type: 'sold', hero: hero.id, item, price });
      return 0;
    }
  }
}

/** Item.doDrop: the pack's item at `index` goes down where the hero stands, and says how long that took. */
function dropFromPack(ctx: Ctx, hero: Hero, index: number): number {
  // Level.drop: what the challenges forbid on the floor turns to gold as it leaves the hand, before any well sees it.
  const item = underChallenges(ctx.world, hero.items.splice(index, 1)[0]!);
  // Into a well of transmutation, it comes out as something else, and the well runs dry.
  const well = ctx.level.wells.findIndex((w) => w.pos === hero.pos && w.water === 'transmutation');
  const changed = well >= 0 && ctx.level.map[hero.pos] === T.WELL ? transmute(item, ctx.rng, ctx.depth) : null;
  if (changed) {
    ctx.level.wells.splice(well, 1);
    ctx.level.map[hero.pos] = T.EMPTY_WELL;
    dropItem(ctx, hero.pos, changed);
    ctx.effects.push({ type: 'transmuted', hero: hero.id, from: item, to: changed });
    return TIME_TO_DROP;
  }
  // DewVial into a well of health (WaterOfHealth.affectItem): it comes out full, and the well runs dry.
  const healing = ctx.level.wells.findIndex((w) => w.pos === hero.pos && w.water === 'health');
  if (item.kind === 'vial' && (item.volume ?? 0) < DEW_VIAL_VOLUME && healing >= 0 && ctx.level.map[hero.pos] === T.WELL) {
    item.volume = DEW_VIAL_VOLUME;
    ctx.level.wells.splice(healing, 1);
    ctx.level.map[hero.pos] = T.EMPTY_WELL;
    dropItem(ctx, hero.pos, item);
    ctx.effects.push({ type: 'dewCollected', hero: hero.id, full: true });
    return TIME_TO_DROP;
  }
  // Into a well of awareness, something not yet identified is revealed, and the well runs dry (WaterOfAwareness.affectItem).
  const awareness = ctx.level.wells.findIndex((w) => w.pos === hero.pos && w.water === 'awareness');
  if (awareness >= 0 && ctx.level.map[hero.pos] === T.WELL && !isIdentified(ctx.world, item)) {
    identify(ctx.world, item);
    ctx.level.wells.splice(awareness, 1);
    ctx.level.map[hero.pos] = T.EMPTY_WELL;
    dropItem(ctx, hero.pos, item);
    ctx.effects.push({ type: 'revealed', hero: hero.id, item });
    return TIME_TO_DROP;
  }
  // Floating over a chasm, it falls through.
  landItem(ctx, hero.pos, item);
  ctx.effects.push({ type: 'dropped', hero: hero.id, item });
  if (ctx.level.map[hero.pos] === T.ALCHEMY) brew(ctx, hero.pos, hero);
  return TIME_TO_DROP;
}

type WornRef = 'weapon' | 'armor' | 'ring0' | 'ring1';
const isWornRef = (ref: ItemRef): ref is WornRef => typeof ref === 'string';

/** EquipableItem.time2equip: a turn, but armour takes two (Armor.time2equip: `2 / hero.speed()`, the armour still on). */
const timeToUnequip = (hero: Hero, slot: WornRef): number => (slot === 'armor' ? 2 / heroSpeed(hero) : TIME_TO_EQUIP);

/** What EquipableItem.doUnequip leaves of the slot: the hero no longer wears the thing, which is returned. */
function unwear(hero: Hero, slot: WornRef): Item {
  const worn = itemAt(hero, slot)!;
  if (slot === 'weapon') hero.weapon = null;
  else if (slot === 'armor') hero.armor = null;
  else hero.rings.splice(slot === 'ring0' ? 0 : 1, 1);
  return worn;
}

/** EquipableItem.doUnequip with `collect`: what was worn goes into the pack, or, with no room there, down at the hero's feet. */
function takeOff(ctx: Ctx, hero: Hero, slot: WornRef): Item {
  const worn = unwear(hero, slot);
  if (!collect(hero, worn)) dropItem(ctx, hero.pos, worn);
  ctx.effects.push({ type: 'dropped', hero: hero.id, item: worn });
  return worn;
}

/** Wearing a ring of haggler, shops ask half. */
const haggles = (hero: Hero): boolean => hero.rings.some((ring) => ring.kind === 'ring.haggler');

/** A shopkeeper standing next to the hero, ready to trade. */
export function shopkeeperBeside(world: World, hero: Hero): boolean {
  return (world.floors[hero.depth]?.mobs ?? []).some((mob) => isShopkeeper(mob) && adjacent(mob.pos, hero.pos));
}

/**
 * Plant.Seed.onThrow: into an alchemy pot it goes into the brew instead, over a chasm it falls through; anywhere else it is
 * planted there and then (Level.plant: whatever grew in the cell is replaced).
 */
function seedLands(ctx: Ctx, hero: Hero, kind: ItemKind, cell: number): void {
  if (ctx.level.map[cell] === T.ALCHEMY) {
    dropItem(ctx, cell, createItem(kind));
    brew(ctx, cell, hero);
  } else if (hasFlag(ctx.level.map[cell]!, F.PIT)) {
    landItem(ctx, cell, createItem(kind));
  } else {
    plant(ctx, cell, SEED_PLANTS[kind]!, hero);
  }
}

/** MissileWeapon.onThrow: a hit uses the dart up, a miss leaves it on the floor; the boomerang returns. */
function throwItem(ctx: Ctx, hero: Hero, item: Item, index: number, target: number): void {
  if (itemDef(item.kind).category === 'potion') {
    throwPotion(ctx, hero, index, target);
    return;
  }
  if (itemDef(item.kind).category === 'bomb') {
    throwBomb(ctx, hero, index, target);
    return;
  }
  if (itemDef(item.kind).category === 'honeypot') {
    // Honeypot.onThrow: it breaks where it lands, unless it falls down a chasm.
    if (--item.qty <= 0) hero.items.splice(index, 1);
    const end = ballistica(ctx, hero.pos, target).at(-1)!;
    ctx.effects.push({ type: 'thrown', depth: ctx.depth, from: hero.pos, to: end, item: 'honeypot' });
    if (hasFlag(ctx.level.map[end]!, F.PIT)) landItem(ctx, end, createItem('honeypot'));
    else shatterHoneypot(ctx, end);
    return;
  }
  if (itemDef(item.kind).category === 'seed') {
    // Plant.Seed.onThrow: it takes root where it lands; tossed, it lands where it was aimed.
    const kind = item.kind;
    if (--item.qty <= 0) hero.items.splice(index, 1);
    const end = ballistica(ctx, hero.pos, target, false, true).at(-1)!;
    ctx.effects.push({ type: 'thrown', depth: ctx.depth, from: hero.pos, to: end, item: kind });
    seedLands(ctx, hero, kind, end);
    return;
  }
  if (itemDef(item.kind).category !== 'missile') {
    // Item.onThrow: anything else flies to the first thing in its way and falls there (a stack lets go of one);
    // over a chasm, it falls through.
    let flying = item;
    if (isStackable(item.kind) && item.qty > 1) {
      item.qty--;
      flying = { ...(JSON.parse(JSON.stringify(item)) as Item), qty: 1 };
    } else {
      hero.items.splice(index, 1);
    }
    const end = ballistica(ctx, hero.pos, target).at(-1)!;
    ctx.effects.push({ type: 'thrown', depth: ctx.depth, from: hero.pos, to: end, item: item.kind });
    landItem(ctx, end, flying);
    return;
  }
  const boomerang = item.kind === 'missile.boomerang';
  let thrown = item;
  if (!boomerang) {
    if (item.qty > 1) {
      item.qty--;
      // Item.detach: one of a stack leaves as a new instance of its class (`getClass().newInstance()`): none of 1.9.2a's thrown weapons
      // is ever upgraded, so what leaves is a plain one.
      thrown = createItem(item.kind);
    } else {
      hero.items.splice(index, 1);
    }
  }
  const trace = ballistica(ctx, hero.pos, target);
  const end = trace.at(-1)!;
  ctx.effects.push({ type: 'thrown', depth: ctx.depth, from: hero.pos, to: end, item: item.kind });
  const victim = charAt(ctx.world, ctx.depth, end);
  let hit = false;
  if (victim && !isHero(victim)) {
    const stats = missileStats(thrown);
    hit = attack(ctx, hero, victim, {
      attack: heroRangedSkill(hero, thrown, adjacent(hero.pos, end)),
      damage: [stats.min, stats.max],
      weapon: thrown,
    });

    if (hit && isAlive(victim)) missileProc(ctx, thrown, victim);
    // The boomerang wears with every hit, as a melee weapon does.
    if (hit && boomerang) wear(ctx, hero, item);
  }
  // IncendiaryDart.onThrow: missing, it sets whatever can burn where it lands alight, and burns up with it.
  if (!hit && thrown.kind === 'missile.incendiary' && hasFlag(ctx.level.map[end]!, F.FLAMABLE)) {
    burst(ctx, end, 'fire', 0);
    return;
  }
  if (!boomerang && !hit) {
    landItem(ctx, end, thrown);
    pressUnderItem(ctx, end);
  }
}

/**
 * Level.drop's press(cell, null): an item landing on a trap sets it off, and on a plant sets it
 * off too (the old trick of clearing a trap with a thrown dart). Not on a chasm: it falls through.
 */
function pressUnderItem(ctx: Ctx, pos: number): void {
  if (hasFlag(ctx.level.map[pos]!, F.PIT)) return;
  if (trapAt(ctx.level.map[pos]!)) triggerTrap(ctx, null, pos);
  stepOnPlant(ctx, null, pos);
}

/** MissileWeapon.proc: what each kind of thrown weapon does besides its damage. */
function missileProc(ctx: Ctx, thrown: Item, victim: Mob): void {
  switch (thrown.kind) {
    case 'missile.curare':
      // CurareDart: the poison paralyses for a moment.
      victim.paralysed = Math.max(victim.paralysed ?? 0, 3);
      break;
    case 'missile.incendiary':
      if (!isWater(ctx.level.map[victim.pos]!) && !immuneTo(victim, 'burning')) victim.burning = Math.max(victim.burning ?? 0, 8);
      break;
    case 'missile.javelin':
      // Javelin: a crippling wound.
      victim.crippled = Math.max(victim.crippled ?? 0, CRIPPLE_TURNS);
      break;
    case 'missile.tomahawk': {
      // Tamahawk: it bleeds as hard as it was struck.
      const blow = [...ctx.effects].reverse().find((e) => e.type === 'attack' && e.target === victim.id);
      const damage = blow?.type === 'attack' ? blow.damage : 0;
      if (damage > 0) victim.bleeding = Math.max(victim.bleeding ?? 0, damage);
      break;
    }
  }
}

/**
 * Bomb.onThrow: its fuse lit as it is thrown, it blows up where it lands
 * (unless it falls down a chasm), hurting and stunning everyone next to it and
 * burning down whatever can burn there.
 */
function throwBomb(ctx: Ctx, hero: Hero, index: number, target: number): void {
  const { world, depth, level, rng } = ctx;
  const bomb = hero.items[index]!;
  if (--bomb.qty <= 0) hero.items.splice(index, 1);
  const end = ballistica(ctx, hero.pos, target).at(-1)!;
  ctx.effects.push({ type: 'thrown', depth, from: hero.pos, to: end, item: 'bomb' });
  if (hasFlag(level.map[end]!, F.PIT)) {
    landItem(ctx, end, createItem('bomb'));
    return;
  }
  ctx.effects.push({ type: 'exploded', depth, pos: end });
  for (const n of NEIGHBOURS9) {
    const cell = end + n;
    if (cell < 0 || cell >= LENGTH) continue;
    if (hasFlag(level.map[cell]!, F.FLAMABLE)) {
      level.map[cell] = T.EMBERS;
      ctx.effects.push({ type: 'burnt', depth, pos: cell });
    }
    const char = charAt(world, depth, cell);
    if (!char || !isAlive(char)) continue;
    const damage = rng.intRange(1 + depth, 10 + depth * 2) - rng.intRange(0, charArmor(char));
    if (damage <= 0) continue;
    ctx.effects.push({ type: 'hurt', depth, who: char.id, damage });
    hurt(ctx, char, damage, isHero(char) ? 'bomb' : hero);
    if (isAlive(char)) char.paralysed = Math.max(char.paralysed ?? 0, 2);
  }
}

/** Potion.shatter: a thrown potion breaks where it lands, letting out whatever is inside. */
function throwPotion(ctx: Ctx, hero: Hero, index: number, target: number): void {
  const item = hero.items[index]!;
  const kind = item.kind;
  if (--item.qty <= 0) hero.items.splice(index, 1);
  const end = ballistica(ctx, hero.pos, target).at(-1)!;
  ctx.effects.push({ type: 'thrown', depth: ctx.depth, from: hero.pos, to: end, item: kind });
  // Over a chasm, it falls whole (Potion.onThrow).
  if (hasFlag(ctx.level.map[end]!, F.PIT)) {
    landItem(ctx, end, createItem(kind));
    return;
  }
  const harmful = BURSTS[kind];
  ctx.effects.push({
    type: 'shattered', hero: hero.id, depth: ctx.depth, pos: end, kind, identified: harmful ? learn(ctx.world, kind) : false,
  });
  if (harmful) burst(ctx, end, harmful.kind, harmful.radius);
}

/** What breaks out of a harmful potion, and how far it reaches. */
const BURSTS: Partial<Record<ItemKind, { kind: Burst; radius: number }>> = {
  'potion.toxicGas': { kind: 'toxic', radius: 2 },
  'potion.paralyticGas': { kind: 'paralytic', radius: 2 },
  'potion.liquidFlame': { kind: 'fire', radius: 1 },
  'potion.frost': { kind: 'frost', radius: 2 },
  // Shattered, a potion of purity cleanses the air: no gas harms those around for a moment.
  'potion.purity': { kind: 'purity', radius: 2 },
};

/**
 * Wand.zapper: using a wand tells the party what it is, and a charge is spent;
 * with none left (which only a wand of unknown charges lets one try) it
 * fizzles, and its level is known.
 */
function zap(ctx: Ctx, hero: Hero, index: number, target: number): void {
  const wand = hero.items[index]!;
  if (learn(ctx.world, wand.kind)) ctx.effects.push({ type: 'identified', hero: hero.id, kind: wand.kind });
  if ((wand.charges ?? 0) <= 0) {
    delete wand.levelUnknown;
    ctx.effects.push({ type: 'fizzled', hero: hero.id, item: wand });
    return;
  }
  wand.charges = (wand.charges ?? 1) - 1;
  // Wand.zapper: a zap that fires gives an invisible hero away when an enemy is in sight.
  dispelInvisibility(ctx.world, hero);
  zapWand(ctx, hero, wand, target);
  // Wand.wandUsed: zapped often enough, a wand is known through and through.
  if (!isIdentified(ctx.world, wand) && (wand.familiarity = (wand.familiarity ?? 0) + 1) >= WAND_USAGES_TO_KNOW) {
    identify(ctx.world, wand);
    ctx.effects.push({ type: 'familiar', hero: hero.id, item: wand, learned: false });
  }
  // Wand.wandUsed: each zap wears the wand.
  wear(ctx, hero, wand);
}

/** Adds an item to the backpack, stacking where possible; false if there is no room. */
export function collect(hero: Hero, item: Item): boolean {
  if (item.kind === 'gold') {
    hero.gold += item.qty;
    statsOf(hero).gold += item.qty;
    return true;
  }
  if (isStackable(item.kind)) {
    const stack = hero.items.find((other) => other.kind === item.kind);
    if (stack) {
      stack.qty += item.qty;
      return true;
    }
  }
  if (!hasRoom(hero, item)) return false;
  hero.items.push(item);
  return true;
}

/** Opens a chest or remains if need be, and takes everything there is room for. */
/** Heap.open: a chest unlocked (with the golden key, if it wants one), a tomb or remains disturbed; false if a mimic sprang instead. */
function openHeap(ctx: Ctx, hero: Hero, heap: Heap): boolean {
  if (heap.kind === 'mimic' && springMimic(ctx, hero, heap)) return false;
  // A locked or crystal chest: the golden key turns in its lock and stays there.
  if (heap.kind === 'lockedChest' || heap.kind === 'crystalChest') hero.items.splice(goldenKeyFor(hero), 1);
  if (heap.kind !== 'heap') {
    ctx.effects.push({ type: 'opened', depth: ctx.depth, pos: heap.pos, heap: heap.kind });
    disturb(ctx, hero, heap);
    heap.kind = 'heap';
  }
  return true;
}

function pickUp(ctx: Ctx, hero: Hero): void {
  const heap = ctx.floor.heaps.find((h) => h.pos === hero.pos)!;
  if (openHeap(ctx, hero, heap)) collectHeap(ctx, hero, heap);
}

/** Dew, quest items and the Amulet work the same from the floor and at the tip of a wand of reach. */
export function collectHeap(ctx: Ctx, hero: Hero, heap: Heap): void {
  const left: Item[] = [];
  for (const item of heap.items) {
    if (item.kind === 'dew') {
      drinkDew(ctx, hero, item);
    } else if (collect(hero, item)) {
      ctx.effects.push({ type: 'pickedUp', hero: hero.id, item });
      if (item.kind === 'seed.rotberry') rotberryRoar(ctx, hero);
      if (item.kind === 'quest.amulet') {
        // Amulet.doPickUp: the journey's goal. Its bearer may end the run here («Let's call it a day»)
        // or carry it on, up to the surface; the question comes once, as AmuletScene with its text.
        ctx.effects.push({ type: 'amulet', hero: hero.id, first: !ctx.world.amuletTaken });
        ctx.world.amuletTaken = true;
      }
    } else {
      left.push(item);
    }
  }
  if (left.length > 0) ctx.effects.push({ type: 'packFull', hero: hero.id });
  heap.items = left;
  if (left.length === 0) ctx.floor.heaps.splice(ctx.floor.heaps.indexOf(heap), 1);
}

/**
 * Heap.open on remains: a tomb's sinners rise as wraiths all around; a
 * skeleton with something cursed among its belongings would too, but with
 * the hero standing on it the curse falls on them instead, for half their health.
 */
function disturb(ctx: Ctx, hero: Hero, heap: Heap): void {
  if (heap.kind === 'tomb') {
    const risen = NEIGHBOURS4.filter((n) => spawnWraith(ctx, hero.pos + n)).length;
    if (risen > 0) ctx.effects.push({ type: 'wraiths', depth: ctx.depth, pos: heap.pos });
  }
  if (heap.kind === 'skeleton' && heap.items.some((item) => item.cursed) && !spawnWraith(ctx, heap.pos)) {
    const damage = Math.trunc(hero.hp / 2);
    ctx.effects.push({ type: 'wraiths', depth: ctx.depth, pos: heap.pos });
    ctx.effects.push({ type: 'hurt', depth: ctx.depth, who: hero.id, damage });
    hurt(ctx, hero, damage, 'bones');
  }
}

/** Wraith.spawnAt: a wraith rises on a free open cell, already after the hero, and acts a little later. */
function spawnWraith(ctx: Ctx, pos: number): boolean {
  if (!isPassable(ctx.level, pos) || charAt(ctx.world, ctx.depth, pos)) return false;
  const wraith = createMob(`#${++ctx.world.nextId}`, 'wraith', pos, 'hunting', ctx.floor.now + WRAITH_SPAWN_DELAY);
  wraith.level = ctx.depth;
  wraith.enemySeen = true;
  ctx.floor.mobs.push(wraith);
  enterCell(ctx.level, pos);
  return true;
}

/**
 * Honeypot.shatter: out flies a golden bee, where the pot broke or, if
 * someone stands there, on a free cell beside.
 */
function shatterHoneypot(ctx: Ctx, pos: number): void {
  const { world, depth, level, rng, floor } = ctx;
  let at = pos;
  if (charAt(world, depth, pos)) {
    at = rng.element(NEIGHBOURS4.map((n) => pos + n).filter((c) => isPassable(level, c) && !charAt(world, depth, c))) ?? -1;
  }
  if (at === -1) return;
  const bee = createMob(`#${++world.nextId}`, 'bee', at, 'passive', floor.now + 1);
  bee.level = depth;
  bee.ht = bee.hp = mobStats(bee).ht;
  // Alert from the start: no monster catches it off guard.
  bee.enemySeen = true;
  floor.mobs.push(bee);
  enterCell(level, at);
  ctx.effects.push({ type: 'bee', depth, pos: at, from: pos });
}

/** Wraith.SPAWN_DELAY. */
const WRAITH_SPAWN_DELAY = 2;

/** The potion each seed brews into (Plant.Seed.alchemyClass). */
const ALCHEMY: Partial<Record<ItemKind, ItemKind>> = {
  'seed.firebloom': 'potion.liquidFlame',
  'seed.icecap': 'potion.frost',
  'seed.sorrowmoss': 'potion.toxicGas',
  'seed.dreamweed': 'potion.invisibility',
  'seed.sungrass': 'potion.healing',
  'seed.earthroot': 'potion.paralyticGas',
  'seed.fadeleaf': 'potion.mindVision',
  'seed.rotberry': 'potion.strength',
};
const SEEDS_TO_POTION = 3;

/**
 * Heap.transmute: three seeds or more in an alchemy pot brew a potion, most
 * often the one the seeds are good for, now and then a random one. Anything
 * but seeds spoils the brew.
 */
function brew(ctx: Ctx, pos: number, hero: Hero): void {
  const heap = ctx.floor.heaps.find((h) => h.pos === pos);
  if (!heap || !heap.items.every((item) => itemDef(item.kind).category === 'seed')) return;
  const count = heap.items.reduce((n, item) => n + item.qty, 0);
  if (count < SEEDS_TO_POTION) return;
  const { rng } = ctx;
  let potion: Item;
  if (rng.int(count) === 0) {
    potion = new ItemGenerator(rng, ctx.depth).of('potion');
  } else {
    const seed = heap.items[rng.chances(heap.items.map((item) => item.qty))]!;
    const kind = ALCHEMY[seed.kind];
    potion = kind ? createItem(kind) : new ItemGenerator(rng, ctx.depth).of('potion');
  }
  // Alchemy: the brew comes out through Level.drop, so the challenges may make it gold.
  heap.items = [underChallenges(ctx.world, potion)];
  statsOf(hero).brewed++;

  ctx.effects.push({ type: 'brewed', depth: ctx.depth, pos, hero: hero.id });
}

/** What mystery meat can do to whoever eats it, and what frozen carpaccio can. */
export type MeatOutcome = 'hot' | 'legs' | 'unwell' | 'stuffed' | 'invisible' | 'barkskin' | 'refreshed' | 'better';

/**
 * Food.execute: hunger goes away; warriors also get some health back and
 * mages a charge in every wand. Mystery meat (MysteryMeat) has a four in
 * five chance of disagreeing with the eater.
 */
function eat(ctx: Ctx, hero: Hero, index: number): void {
  const item = hero.items[index]!;
  const kind = item.kind;
  if (--item.qty <= 0) hero.items.splice(index, 1);
  hero.hunger = Math.min(Math.max(0, hero.hunger - itemDef(kind).energy!), STARVING);
  statsOf(hero).food++;
  if (hero.heroClass === 'warrior' && hero.hp < hero.ht) {
    const amount = Math.min(5, hero.ht - hero.hp);
    hero.hp += amount;
    ctx.effects.push({ type: 'healed', hero: hero.id, amount });
  }
  if (hero.heroClass === 'mage') {
    // Belongings.charge: a charge more in every wand that is not full.
    for (const wand of hero.items) {
      if (wand.charges !== undefined && wand.charges < wandMaxCharges(wand)) wand.charges++;
    }
  }
  let outcome: MeatOutcome | null = null;
  if (kind === 'food.meat') {
    outcome = (['hot', 'legs', 'unwell', 'stuffed', null] as const)[ctx.rng.int(5)]!;
    if (outcome === 'hot') hero.burning = Math.max(hero.burning, MEAT_BURNING_TURNS);
    if (outcome === 'legs') hero.rooted = Math.max(hero.rooted, ROOTED_TURNS);
    if (outcome === 'unwell') hero.poison = Math.max(hero.poison, Math.trunc(hero.ht / 5));
    if (outcome === 'stuffed') hero.slowed = Math.max(hero.slowed, SLOWED_TURNS);
  }
  if (kind === 'food.carpaccio') {
    // FrozenCarpaccio.execute: four times in five, something good besides.
    outcome = (['invisible', 'barkskin', 'refreshed', 'better', null] as const)[ctx.rng.int(5)]!;
    if (outcome === 'invisible') hero.invisible = Math.max(hero.invisible, INVISIBILITY_DURATION);
    if (outcome === 'barkskin') hero.barkskin = Math.max(hero.barkskin, Math.trunc(hero.ht / 4));
    if (outcome === 'refreshed') Object.assign(hero, { poison: 0, crippled: 0, weakened: 0, bleeding: 0 });
    if (outcome === 'better' && hero.hp < hero.ht) {
      const amount = Math.min(Math.trunc(hero.ht / 4), hero.ht - hero.hp);
      hero.hp += amount;
      ctx.effects.push({ type: 'healed', hero: hero.id, amount });
    }
  }
  ctx.effects.push({ type: 'ate', hero: hero.id, kind, outcome });
}

/** Burning.DURATION, Paralysis.DURATION (roots last as long) and Slow.DURATION. */
const MEAT_BURNING_TURNS = 8;
const ROOTED_TURNS = 10;
const SLOWED_TURNS = 10;

/**
 * Mimic.spawnAt: the "chest" was a mimic. The hero is pushed aside and the
 * mimic, holding the treasure, attacks. False if there is no room to move.
 */
function springMimic(ctx: Ctx, hero: Hero, heap: Heap): boolean {
  const { world, depth, level, rng, floor } = ctx;
  const cells = NEIGHBOURS8.map((n) => hero.pos + n).filter((c) => canEnter(level, c) && !charAt(world, depth, c));
  if (cells.length === 0) {
    heap.kind = 'chest';
    return false;
  }
  const pos = heap.pos;
  // Standing on it, the hero is thrown off; opened from beside it, they stay where they are.
  if (hero.pos === pos) {
    const to = rng.element(cells)!;
    hero.pos = to;
    leaveCell(world, level, depth, pos);
    enterCell(level, to);
  }
  floor.heaps.splice(floor.heaps.indexOf(heap), 1);
  const mimic = scaleMob(world, createMob(`#${++world.nextId}`, 'mimic', pos, 'hunting', floor.now + 1));
  mimic.level = depth;
  mimic.ht = mimic.hp = mobStats(mimic).ht;
  Object.assign(mimic, { enemy: hero.id, target: hero.pos, enemySeen: true, loot: heap.items });
  floor.mobs.push(mimic);
  enterCell(level, pos);
  ctx.effects.push({ type: 'mimic', depth, mob: mimic.id, hero: hero.id });
  return true;
}

/** Rotberry.Seed.collect: picked, the seed lets out a roar that brings the whole level running. */
function rotberryRoar(ctx: Ctx, hero: Hero): void {
  const roused = ctx.floor.mobs.filter((mob) => mob.state !== 'passive');
  for (const mob of roused) beckon(mob, hero.pos);
  ctx.effects.push({ type: 'scroll', hero: hero.id, kind: 'challenge', count: roused.length });
}

/** Dewdrop.doPickUp: a little health, more for the huntress; wasted on the unhurt. */
function drinkDew(ctx: Ctx, hero: Hero, dew: Item): void {
  // Dewdrop.doPickUp: unhurt, a hero with a dew vial that is not full keeps the dew for later.
  const vial = hero.items.find((item) => item.kind === 'vial');
  if (vial && hero.hp >= hero.ht && (vial.volume ?? 0) < DEW_VIAL_VOLUME) {
    vial.volume = Math.min(DEW_VIAL_VOLUME, (vial.volume ?? 0) + dew.qty);
    ctx.effects.push({ type: 'dewCollected', hero: hero.id, full: vial.volume >= DEW_VIAL_VOLUME });
    return;
  }
  const value = 1 + Math.trunc((ctx.depth - 1) / 5) + (hero.heroClass === 'huntress' ? 1 : 0);
  const amount = Math.max(0, Math.min(hero.ht - hero.hp, value * dew.qty));
  hero.hp += amount;
  ctx.effects.push({ type: 'dew', hero: hero.id, amount });
}

/** What an item chosen from the pack is asked for, when nothing was. */
const CHOOSE = 'choose an item first';

/** ArmorKit's selector answered: only armour that is not class armour is made into one. */
function kitProblem(hero: Hero, action: { on?: ItemRef; target?: 'weapon' | 'armor' }): string | null {
  const ref = action.on ?? action.target;
  if (ref === undefined) return CHOOSE;
  const chosen = itemAt(hero, ref);
  if (!chosen) return 'no such item';
  return isKitTarget(chosen) ? null : 'a class armour cannot be made of that';
}

/**
 * Whether reading a scroll of this kind is done in two steps (InventoryScroll.doRead): it is a scroll of upgrade, enchantment
 * or identify that the party does not know yet. It is read at once and made known, and the item it is read on is asked about
 * after (Hero.pendingScroll); a known one is asked about first, the client sending the choice with the read.
 */
export const readsInTwoSteps = (world: World, kind: ItemKind): boolean => isTargetedScroll(kind) && !world.known.includes(kind);

/**
 * Scroll.execute and InventoryScroll.doRead for a scroll the party did not know: it leaves the pack, its kind becomes known
 * (identifiedByUse), and the hero is left choosing what to read it on. No time passes until that is answered.
 */
export function beginScrollRead(ctx: Ctx, hero: Hero, index: number): void {
  const scroll = hero.items[index]!;
  const kind = scroll.kind as TargetedScroll;
  hero.pendingScroll = { kind, item: { ...scroll, qty: 1 } };
  if (--scroll.qty <= 0) hero.items.splice(index, 1);
  ctx.effects.push({ type: 'used', hero: hero.id, kind, identified: learn(ctx.world, kind) });
}

/**
 * InventoryScroll: the item a scroll of upgrade, enchantment or identify
 * was read on, found before the scroll leaves the pack (which moves the
 * slots after it). Only a known scroll gets here (see readsInTwoSteps).
 * A choice the scroll cannot act on counts as none (an old client's).
 */
function scrollTarget(world: World, hero: Hero, kind: ItemKind, action: { on?: ItemRef; target?: 'weapon' | 'armor' }): Item | undefined {
  if (!isTargetedScroll(kind)) return undefined;
  const ref = action.on ?? action.target;
  return ref === undefined ? undefined : itemAt(hero, ref);
}

/**
 * Why a known scroll cannot be read on what was chosen; checked before the scroll is used up. The item is always chosen (the
 * selector opens first, and giving it up leaves the scroll in the pack): none is no choice, there is no default. An unknown
 * scroll is read whatever was chosen: the choice comes after (scrollTarget).
 */
function scrollTargetProblem(world: World, hero: Hero, kind: TargetedScroll, action: { on?: ItemRef; target?: 'weapon' | 'armor' }): string | null {
  if (readsInTwoSteps(world, kind)) return null;
  const ref = action.on ?? action.target;
  if (ref === undefined) return CHOOSE;
  const chosen = itemAt(hero, ref);
  if (!chosen) return 'no such item';
  return canTarget(world, kind, chosen) ? null : TARGET_PROBLEMS[kind];
}

/** The scrolls read on a chosen item (InventoryScroll.onItemSelected), once it is chosen. */
function readOn(ctx: Ctx, hero: Hero, kind: TargetedScroll, target: Item | undefined): void {
  const { world } = ctx;
  // InventoryScroll's selector answered: Invisibility.dispel().
  dispelInvisibility(world, hero);
  switch (kind) {
    case 'scroll.identify':
      // ScrollOfIdentify.onItemSelected: all the secrets of the chosen item revealed.
      if (target) {
        identify(world, target);
        ctx.effects.push({ type: 'revealed', hero: hero.id, item: target });
      }
      break;
    case 'scroll.upgrade':
      if (target) upgradeItem(ctx, hero, target);
      break;
    case 'scroll.enchantment':
      if (target) enchantItem(ctx, hero, target);
      break;
  }
}

function use(ctx: Ctx, hero: Hero, index: number, target: Item | undefined): void {
  const { world } = ctx;
  const item = hero.items[index]!;
  const kind = item.kind;
  if (--item.qty <= 0) hero.items.splice(index, 1);
  ctx.effects.push({ type: 'used', hero: hero.id, kind, identified: learn(world, kind) });
  // Every other scroll's doRead starts with Invisibility.dispel() (the three read on an item do it when the item is chosen: readOn).
  if (itemDef(kind).category === 'scroll' && !isTargetedScroll(kind)) dispelInvisibility(world, hero);

  switch (kind) {
    case 'potion.healing': {
      const amount = hero.ht - hero.hp;
      hero.hp = hero.ht;
      // PotionOfHealing.cure: poison and weakness go too.
      hero.ooze = -1;
      hero.poison = 0;
      hero.weakened = 0;
      hero.crippled = 0;
      ctx.effects.push({ type: 'healed', hero: hero.id, amount });
      break;
    }
    case 'potion.experience':
      earnExp(ctx, hero, maxExp(hero) - hero.exp);
      break;
    case 'potion.strength':
      hero.str++;
      ctx.effects.push({ type: 'strength', hero: hero.id });
      break;
    case 'potion.might':
      // PotionOfMight: a point of strength, and five of health.
      hero.str++;
      hero.ht += 5;
      hero.hp += 5;
      ctx.effects.push({ type: 'strength', hero: hero.id });
      break;
    case 'potion.mindVision':
      hero.mindVision = MIND_VISION_DURATION;
      break;
    case 'potion.invisibility':
      hero.invisible = INVISIBILITY_DURATION;
      break;
    case 'potion.levitation':
      // PotionOfLevitation: floating, over traps and chasms alike.
      hero.levitating = Math.max(hero.levitating ?? 0, LEVITATION_DURATION);
      break;
    case 'potion.purity':
      // PotionOfPurity: no gas can harm the drinker for a while.
      hero.gasImmune = Math.max(hero.gasImmune ?? 0, GAS_IMMUNITY_DURATION);
      break;
    case 'potion.toxicGas':
    case 'potion.paralyticGas':
    case 'potion.frost':
    case 'potion.liquidFlame': {
      // Drunk, it bursts right where the hero stands.
      const harmful = BURSTS[kind]!;
      burst(ctx, hero.pos, harmful.kind, harmful.radius);
      break;
    }

    case 'scroll.identify':
    case 'scroll.upgrade':
    case 'scroll.enchantment':
      readOn(ctx, hero, kind, target);
      break;
    case 'scroll.teleportation': {
      const fov = heroView(world, hero);
      const pos = randomTeleportCell(ctx, hero.pos, (cell) => !fov[cell]);
      if (pos !== -1 && !charAt(world, hero.depth, pos)) {
        const from = hero.pos;
        hero.pos = pos;
        leaveCell(world, ctx.level, hero.depth, from);
        enterCell(ctx.level, pos);
        ctx.effects.push({ type: 'teleported', hero: hero.id });
      }
      break;
    }
    case 'scroll.mapping': {
      const map = ctx.level.map;
      const explored = exploredCells(world, hero.depth);
      discoverable(map).forEach((open, i) => {
        if (!open) return;
        explored[i] = true;
        if (hasFlag(map[i]!, F.SECRET)) map[i] = discover(map[i]!);
      });
      ctx.effects.push({ type: 'mapped', hero: hero.id });
      break;
    }
    case 'scroll.challenge': {
      // Every monster on the level comes for the reader; those in sight blinded with rage (Rage), for as many
      // turns as they stand cells away, heedless of the traps in their way.
      const fov = heroView(world, hero);
      for (const mob of ctx.floor.mobs) {
        beckon(mob, hero.pos);
        if (fov[mob.pos] && mob.state !== 'passive') mob.rage = Math.max(mob.rage ?? 0, distance(hero.pos, mob.pos));
      }
      ctx.effects.push({ type: 'scroll', hero: hero.id, kind: 'challenge', count: ctx.floor.mobs.length });
      break;
    }
    case 'scroll.lullaby': {
      const fov = heroView(world, hero);
      const sleepers = ctx.floor.mobs.filter((mob) => fov[mob.pos] && mob.state !== 'passive');
      for (const mob of sleepers) {
        mob.state = 'sleeping';
        if (mob.kind === 'goo') mob.pumped = false;
      }
      ctx.effects.push({ type: 'scroll', hero: hero.id, kind: 'lullaby', count: sleepers.length });
      break;
    }
    case 'scroll.recharging': {
      // ScrollOfRecharging: every wand in the pack is full again.
      let count = 0;
      for (const wand of hero.items) {
        if (wand.charges === undefined || wand.charges >= wandMaxCharges(wand)) continue;
        wand.charges = wandMaxCharges(wand);
        count++;
      }
      ctx.effects.push({ type: 'scroll', hero: hero.id, kind: 'recharging', count });
      break;
    }

    case 'scroll.removeCurse': {
      // ScrollOfRemoveCurse: every curse on what the reader wears or carries is lifted, and weakness with them.
      let count = 0;
      for (const item of [...hero.items, hero.weapon, hero.armor, ...hero.rings]) {
        if (!item?.cursed) continue;
        delete item.cursed;
        count++;
      }
      hero.weakened = 0;
      ctx.effects.push({ type: 'scroll', hero: hero.id, kind: 'removeCurse', count });
      break;
    }
    case 'scroll.mirrorImage':
      // ScrollOfMirrorImage: up to three twins of the reader.
      conjureImages(ctx, hero, 3);
      break;
    case 'scroll.terror': {
      // Every monster in sight flees from the reader.
      const fov = heroView(world, hero);
      const frightened = ctx.floor.mobs.filter((mob) => fov[mob.pos] && mob.state !== 'passive' && !fearless(mob));
      for (const mob of frightened) {
        mob.terror = TERROR_TURNS;
        mob.terrorOf = hero.id;
        if (mob.state === 'sleeping') mob.state = 'hunting';
      }
      ctx.effects.push({ type: 'scroll', hero: hero.id, kind: 'terror', count: frightened.length });
      break;
    }
    case 'scroll.psionicBlast': {
      // Everyone in sight is struck and blinded for a while, the reader too.
      const fov = heroView(world, hero);
      // Yog-Dzewa is beyond its reach (Yog's IMMUNITIES).
      const struck = ctx.floor.mobs.filter((mob) => fov[mob.pos] && mob.state !== 'passive' && mob.kind !== 'yog');
      ctx.effects.push({ type: 'scroll', hero: hero.id, kind: 'psionic', count: struck.length });
      for (const mob of struck) {
        mob.dizzy = Math.max(mob.dizzy ?? 0, ctx.rng.intBetween(3, 6));
        const damage = ctx.rng.intRange(1, Math.max(1, Math.trunc((mob.ht * 2) / 3)));
        ctx.effects.push({ type: 'hurt', depth: ctx.depth, who: mob.id, damage });
        hurt(ctx, mob, damage, hero);
      }
      hero.blind = Math.max(hero.blind ?? 0, ctx.rng.intBetween(3, 6));
      break;
    }
    default:
      break;
  }
}
