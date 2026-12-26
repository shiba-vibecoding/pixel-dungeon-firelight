import {
  adjacent, cellX, cellY, type Effect, F, terrainFlags, type Enchantment, heroById, isAlive, itemDef, type ItemKind, itemSprite, LENGTH, type MobKind,
  WIDTH, type World,
  type Look,
} from '@pd/core';
import { audio, type Sound } from './audio';
import { TIMELINES } from './cards';
import { initialFacing, turnable, turnAt, turnBetween, type Turnable } from './dirs';
import { BLUNT_MOBS, BLUNT_WEAPONS, BOLT_SOUND, TRAP_SOUND } from './soundmap';
import { capitalize, t } from './i18n';
import { itemName, plainName } from './itemtext';
import { type AnimName, type Assets, type CharSprite, duration, heroSprite, lookSprite } from './sprites';
import { wornFor, type Worn } from './wear';
import { type WearQuad, WearFx } from './wearfx';
import { seenCells } from './sight';
import { fxp } from './fxplayer';
import { iconFor, type Icon } from './srcicon';
import type { Source } from './hurtsrc';
import { idleFx } from './idlefx';
import { haptic } from './telegram';
import type { Aura } from './growth';
import { AuraCache } from './growthcache';
import { farewell, forgeFlare, swingPick } from './questfx';

/*
 * What the player sees, as opposed to what the world is: characters slide
 * between cells, play attack and death animations, flash when hit; numbers
 * float up; the message log fills. Everything here is cosmetic and local.
 */

export const STEP_MS = 110;
/** The weapon leaves the hand of a throw at frame 14 of 15 fps, a frame after the arm is up. */
const HAND_OPEN_MS = 70;
/** How fast the boomerang flies (fx.json thrown.boomerang speed), cells a second. */
const BOOMERANG_SPEED = 12;
/**
 * How long after a step ends a walker still counts as walking: the next step
 * of a walk starts within a frame or two, and the legs should not stop for it.
 */
const WALK_GRACE_MS = 70;

/** Potions whose shattering does something; the rest splash harmlessly. */
const HARMFUL: ReadonlySet<ItemKind> = new Set([
  'potion.toxicGas', 'potion.paralyticGas', 'potion.liquidFlame', 'potion.frost', 'potion.purity',
]);

/** Colours of magic bolts in flight. */
const BOLT_COLORS: Record<string, string> = {
  magic: '120, 180, 255', lightning: '255, 255, 200', fire: '255, 130, 40', poison: '120, 220, 60', slow: '230, 220, 120',
  teleport: '170, 230, 255', blink: '255, 255, 255', beam: '200, 90, 255', rocks: '170, 160, 140', shadow: '90, 40, 120',
  amok: '255, 60, 150', reach: '230, 230, 230', flock: '255, 255, 255', regrowth: '120, 255, 120',
};

/** Tints of the clouds: green poison, yellow paralysis, orange flames. */
const BURST_COLORS = {
  toxic: '90, 200, 60', paralytic: '230, 220, 70', fire: '255, 120, 30', frost: '170, 220, 255', purity: '240, 250, 255',
} as const;

/** ItemSprite.Glowing: the colour each enchantment shines with. */
const ENCHANT_COLORS: Record<Enchantment, string> = {
  fire: '255, 68, 0', poison: '68, 0, 170', death: '40, 40, 40', paralysis: '255, 255, 68', leech: '170, 0, 40', slow: '0, 68, 255',
  shock: '255, 255, 255', instability: '255, 255, 255', horror: '90, 90, 90', luck: '0, 255, 0', tempering: '204, 136, 136',
};
export const TILE = 16;

/** The sound of a blow landing: steel or something blunt, by who struck and with what. */
function blowSound(world: World, attacker: string, mob?: string): Sound {
  if (attacker.startsWith('#')) return mob && BLUNT_MOBS.has(mob) ? 'thump' : 'hit';
  const weapon = heroById(world, attacker)?.weapon;
  return weapon && BLUNT_WEAPONS.has(weapon.kind) ? 'thump' : 'hit';
}

/** The middle of a cell, world pixels. */
const cellMiddle = (cell: number): { x: number; y: number } => ({ x: cellX(cell) * TILE + TILE / 2, y: cellY(cell) * TILE + TILE / 2 });

export interface Puppet extends Turnable {
  id: string;
  /** Where the current step started, in world pixels: wherever the walker was, not the middle of a cell. */
  fromX?: number;
  fromY?: number;
  /** A diagonal step past a wall's corner bends towards the open side (world pixels of the curve's pull), so it never cuts through the wall. */
  bend?: { x: number; y: number };
  /**
   * The cell the step on screen heads for, when the walker is shown behind the world (`to` is
   * where it really is); and the steps still to show after it, one cell each. Monsters move a
   * cell per turn, and turns can come faster than steps are drawn (a companion acting, a rest):
   * they are shown one after another, a little quicker while behind, never skipped.
   */
  aim?: number;
  queue?: Array<{ cell: number; bend?: { x: number; y: number } }>;
  /** How long the step on screen takes (ms): STEP_MS, less while catching up. */
  moveDur?: number;
  /** A hero's Pixel-Mart look (effect, the patron's star); undefined for monsters. */
  look?: Look;
  /** The weapon in a hero's hand (an item kind; a held thrown stack or the boomerang too), drawn in the hand (held.ts); undefined for bare fists and for monsters. */
  weapon?: ItemKind;
  /** What the hero's weapon, armour and curses show on his figure in 3D (part 11), worked out only when his gear changes (growthcache.ts). */
  aura?: Aura;
  growth?: AuraCache;
  /** A boomerang thrown is not in the hand from `heldAwayFrom` until it is back (`heldAwayUntil`). */
  heldAwayFrom?: number;
  heldAwayUntil?: number;
  /** A tool in the hand for a moment, whatever the hero wields (the pickaxe at a vein, questfx.ts), until `toolUntil`. */
  tool?: ItemKind;
  toolUntil?: number;
  /** The wandmaker or the imp waiting for the farewell window to be put away before going (questfx.ts). */
  leaving?: 'wandmaker' | 'imp';
  /** What the player's own hero wears, as pictures (a look's glow and aura, a hat); undefined for anyone else. */
  worn?: Worn;
  /** Hero class or monster kind. */
  kind: string;
  sprite: CharSprite;
  isHero: boolean;
  from: number;
  to: number;
  moveStart: number;
  /* `flip`, `facing`: which way it looks and with which view (dirs.ts); the side view is mirrored when it looks left. */
  anim: AnimName;
  animStart: number;
  alive: boolean;
  /** Dying monsters linger until their death animation has played. */
  removeAt: number;
  flashUntil: number;
  alertUntil: number;
  sleeping: boolean;
  /** Goo, pumped up for a big hit. */
  pumped: boolean;
  /** A hero under a potion of invisibility. */
  invisible: boolean;
  /** Row of the sprite sheet: heroes are drawn in their armour's tier. */
  row: number;
  /** Shown above companions in a party. */
  label: string;
  hp: number;
  ht: number;
  /** A melee lunge: when it began, and how far towards the target (world pixels). */
  lungeStart?: number;
  lungeX?: number;
  lungeY?: number;
  /** Knocked back by a blow: when, and how far (world pixels, along the blow); it springs back at once. */
  knockStart?: number;
  knockX?: number;
  knockY?: number;
  /** Slain and leaving a body: its sprite stays whole to the end of its death, then lies as a corpse (fx.ts). */
  laid?: boolean;
  /**
   * AlphaTweener: its alpha goes from `from` to `to` over `ms` from `start` (a wraith rising, a ghost turning into the curse that binds
   * it and back). One that fades out is a copy of the figure that was, kept only while it does.
   */
  fade?: { start: number; ms: number; from: number; to: number };
  /** How long the dead sprite takes to fade away after its death (MobSprite.FADE_TIME is 3 s for the soft-bodied; 0.7 s otherwise here). */
  fadeMs?: number;
  /** Its arrival (the cloud of curse) has been shown. */
  arrived?: boolean;
  /** How tall it stands now, 1 when whole: lower when it crouches to search or settles to rest (idlefx.ts). */
  squash?: number;
  /** Burning or poisoned: embers or bubbles rise off it. */
  burning?: boolean;
  poisoned?: boolean;
  /** Floating (a potion of levitation): it hovers over the floor, its shadow below. */
  levitating?: boolean;
  /** Fallen into a chasm (a monster): when it began to drop out of sight, spinning and shrinking. */
  fallStart?: number;
  /** Slowed by a wand: an amber cast and drops sinking off it. */
  slowed?: boolean;
  /** An animated statue's stir (it has been woken): shaking on its feet from `shakeAt`. */
  stirred?: boolean;
  shakeAt?: number;
  /** Just come into being (a sheep of the flock, a mirror image, a creature teleported in): popping in, or shimmering in. */
  pop?: { start: number; how: 'pop' | 'shimmer' };
  /** Hit by a bolt of teleportation a moment ago: where it lands next is a jump, not a walk. */
  warpAt?: number;
}

/** MobSprite.FALL_TIME: how long a monster takes to drop out of sight into a chasm. */
export const FALL_MS = 1000;

export interface Floater {
  text: string;
  color: string;
  /** World pixels. */
  x: number;
  y: number;
  start: number;
  /** Bigger for a heavy blow. */
  scale?: number;
  /** Drawn in its own colour even if it looks like a number (gold found). */
  word?: boolean;
  /** What dealt the damage, as a tiny picture beside the number (hurtsrc.ts; srcicon.ts). */
  icon?: Icon;
}

export interface LogLine {
  text: string;
  color: string;
  time: number;
  /** The design system's tone for the colour: good, bad, warn, hl (highlight) or muted. */
  tone?: string;
  /** The depth it was said on, for the history's markers. */
  depth?: number;
  /** The same message in a row, shown as «×N». */
  count?: number;
}

/** Log colours of the original (GLog), as the design system's line tones. */
const TONES: Record<string, string> = {
  '#44ff44': 'good', '#ff4444': 'bad', '#ff8800': 'warn', '#ffff44': 'hl', '#cccccc': 'muted', '#9a9a8c': 'quip',
};

/** How many messages the history keeps. */
const HISTORY = 200;

export const COLORS = {
  default: '#ffffff',
  positive: '#44ff44',
  negative: '#ff4444',
  warning: '#ff8800',
  highlight: '#ffff44',
  neutral: '#cccccc',
};

/**
 * A diagonal step with a wall (or a door, a statue) on one side and room on the
 * other: the step curves through the open cell's side instead of over the
 * wall's corner. Open on both sides, or squeezed between two walls, it goes straight.
 */
function cornerBend(map: readonly number[] | undefined, from: number, to: number): { x: number; y: number } | undefined {
  if (!map || !adjacent(from, to) || cellX(from) === cellX(to) || cellY(from) === cellY(to)) return undefined;
  const side1 = cellX(to) + cellY(from) * WIDTH;
  const side2 = cellX(from) + cellY(to) * WIDTH;
  const solid = (cell: number): boolean => ((terrainFlags[map[cell] ?? 0] ?? 0) & F.SOLID) !== 0;
  const open = solid(side1) === solid(side2) ? null : solid(side1) ? side2 : side1;
  return open === null ? undefined : { x: cellX(open) * TILE, y: cellY(open) * TILE };
}

/** Where a step from (fromX, fromY) to a cell, started at `start`, has got to by `now`; round a corner if it bends. */
function segment(
  fromX: number, fromY: number, to: number, start: number, dur: number, bend: { x: number; y: number } | undefined, now: number,
  out: { x: number; y: number } = { x: 0, y: 0 },
): { x: number; y: number } {
  const k = Math.min(1, Math.max(0, (now - start) / dur));
  const toX = cellX(to) * TILE;
  const toY = cellY(to) * TILE;
  if (bend && k < 1) {
    // Round the corner: a curve pulled towards the open cell beside it.
    const a = (1 - k) * (1 - k), b = 2 * (1 - k) * k, c = k * k;
    out.x = a * fromX + b * bend.x + c * toX;
    out.y = a * fromY + b * bend.y + c * toY;
    return out;
  }
  out.x = fromX + (toX - fromX) * k;
  out.y = fromY + (toY - fromY) * k;
  return out;
}

/** Steps a walker may be shown behind the world before the oldest are cut short. */
const MAX_BEHIND = 4;

/**
 * Moves a walker on to its next queued step once the one on screen is done, straight on from
 * where it ended; with steps piling up it walks quicker, to catch up with the world.
 */
function advance(puppet: Puppet, now: number, step: number): void {
  const queue = puppet.queue;
  while (queue && queue.length > 0 && now >= puppet.moveStart + (puppet.moveDur ?? step)) {
    const next = queue.shift()!;
    const reached = puppet.aim ?? puppet.to;
    const end = puppet.moveStart + (puppet.moveDur ?? step);
    puppet.from = reached;
    puppet.fromX = cellX(reached) * TILE;
    puppet.fromY = cellY(reached) * TILE;
    puppet.aim = next.cell;
    puppet.bend = next.bend;
    turnBetween(puppet, reached, next.cell, WIDTH, now);
    // Never quicker than a third of a step, and never more than a few steps behind: the oldest are cut short.
    while (queue.length > MAX_BEHIND) queue.shift();
    puppet.moveDur = step / Math.min(3, 1 + 0.5 * queue.length);
    // Never further behind than half a step: a long pause (a hidden tab) does not replay a whole walk.
    puppet.moveStart = Math.max(end, now - puppet.moveDur / 2);
  }
}

/** When a region's intro starts to fade (cards.ts, TIMELINES.intro). */
const INTRO_FADE_MS = 5600;

/** Whether this device has not yet shown the region's intro; notes it as shown. */
function firstVisit(region: number): boolean {
  try {
    const seen = (localStorage.getItem('pd-intro-seen') ?? '').split(',').filter(Boolean);
    if (seen.includes(String(region))) return false;
    localStorage.setItem('pd-intro-seen', [...seen, region].join(','));
    return true;
  } catch {
    // Without storage, only the card: the intro would come back every time.
    return false;
  }
}

/** The kinds that rise out of nothing (Wraith.spawnAt, Ghost.replace), and the two figures of the sad ghost's cell. */
const SPAWNED: ReadonlySet<string> = new Set(['wraith', 'curse']);
const TURNED: ReadonlySet<string> = new Set(['ghost', 'curse']);
/** AlphaTweener's half a second, and how soon after the event a new figure of these kinds counts as having risen from it. */
const FADE_IN_MS = 500;
const RISING_MS = 1500;
/** MobSprite.FADE_TIME. */
const DEAD_FADE_MS = 3000;

export class View {
  readonly puppets = new Map<string, Puppet>();
  /** Until when a figure of the kinds that rise is taken to have risen from an event just seen. */
  private risingUntil = 0;
  /** The sad ghost taking its leave: where, and when (fx-events.ts shows the shaft of light). */
  departing: { x: number; y: number; start: number } | null = null;
  /** How long a step takes on screen (ms): STEP_MS, or under live turns the room's beat, so walks never pause. */
  stepMs = STEP_MS;
  /** While a step just taken is being shown (main.ts): walkers set off this many ms before `now`, so it is already under way on the first frame. */
  lead = 0;
  floaters: Floater[] = [];
  /** Cells lit up for a moment: discoveries and traps, or tinted clouds of gas and flame. */
  flashes: Array<{ cell: number; start: number; color?: string; duration?: number }> = [];
  log: LogLine[] = [];
  /** What each player wears (Pixel-Mart), by hero id: their look, effect and frame, and the patron's star. */
  looks: Record<string, Look> = {};
  /** What my hero's cosmetics put on the floor: footprints, the effects of a kill and a fall, the pet. */
  readonly wearFx = new WearFx();
  depth = 0;
  /** When the "boss slain" banner appeared, or 0. */
  bannerStart = 0;
  /** A boss's title card: who, and when it appeared. */
  bossIntro: { kind: MobKind; start: number; /** Shown as a page element (bosscard.ts), not on the canvas. */ dom?: boolean } | null = null;
  /** My level-up card: the new level, and when it appeared. */
  levelCard: { lvl: number; start: number } | null = null;
  /** «Depth 4» over the middle of the view on arriving at a floor (render.ts floorTitle). */
  floorTitle: { text: string; start: number } | null = null;
  /** A new region's card on the way down: the depth, and when it appeared. */
  /** The descent's card; `intro` on a region's first visit on this device, with its few lines of text. */
  depthCard: { depth: number; start: number; intro: boolean } | null = null;
  /** Where creatures are about to appear out of nothing (the flock's sheep, the mirror images) and how, until they have. */
  readonly arrivals = new Map<number, { at: number; how: 'pop' | 'shimmer' }>();
  /** Statues that have just woken (the cell), and creatures that have just been teleported in (the cell they landed on): placefx.ts shows both. */
  woke: number[] = [];
  warps: Array<{ cell: number; from?: number }> = [];
  /** Thrown items and magic bolts in flight; `sprite` null for a bolt. */
  projectiles: Array<{ from: number; to: number; start: number; duration: number; sprite: number | null; color?: string; bolt?: string }> = [];

  constructor(private readonly assets: Assets) {}

  /** Starts over, e.g. after changing depth or receiving a new world. */
  reset(depth: number): void {
    this.depth = depth;
    this.puppets.clear();
    this.wearFx.reset();
    this.floaters = [];
    this.flashes = [];
    this.bannerStart = 0;
    this.bossIntro = null;
    this.levelCard = null;
    this.floorTitle = null;
    this.projectiles = [];
    this.arrivals.clear();
    this.woke = [];
    this.warps = [];
  }

  /**
   * Whether anything on the map is moving or about to (pace.ts): a step, a blow, a bolt in flight, a number floating, a card,
   * a body falling. What only breathes (an idle sprite, a burning hero's embers) is not counted.
   */
  moving(now: number): boolean {
    if (
      this.floaters.length > 0 || this.flashes.length > 0 || this.projectiles.length > 0 ||
      this.bossIntro !== null || this.levelCard !== null || this.floorTitle !== null || this.depthCard !== null ||
      this.bannerStart > 0
    ) return true;
    if (this.wearFx.busy(now)) return true;
    for (const p of this.puppets.values()) if (p.fade) return true;
    for (const p of this.puppets.values()) {
      if (!p.alive) {
        if (!p.laid && now < p.removeAt + 100) return true;
        continue;
      }
      if (
        now - p.moveStart < (p.moveDur ?? this.stepMs) + WALK_GRACE_MS + 40 || (p.queue !== undefined && p.queue.length > 0) ||
        now < p.flashUntil || now < p.alertUntil || p.anim !== 'idle' ||
        (p.lungeStart !== undefined && now - p.lungeStart < 700) || (p.knockStart !== undefined && now - p.knockStart < 700) ||
        (p.fallStart !== undefined && now - p.fallStart < FALL_MS + 100)
      ) return true;
    }
    return false;
  }

  /** Coming into a region (or setting out): its card, over the band in the middle. */
  enterRegion(depth: number, now: number): void {
    this.depthCard = { depth, start: now, intro: firstVisit(Math.floor((depth - 1) / 5)) };
  }

  /** A tap skips a region's intro to its fading; true if there was one to skip. */

  skipIntro(now: number): boolean {
    const card = this.depthCard;
    if (!card?.intro || now - card.start >= INTRO_FADE_MS) return false;
    card.start = now - INTRO_FADE_MS;
    return true;
  }

  /**
   * Adds a message to the log. Messages are stamped with real time whatever
   * `_now` says: the log fades by the wall clock, which hit-stop never slows.
   */
  say(text: string, color = COLORS.default, _now?: number): void {
    const now = performance.now();
    const last = this.log[this.log.length - 1];
    if (last && last.text === text && now - last.time < 8000) {
      last.count = (last.count ?? 1) + 1;
      last.time = now;
      return;
    }
    this.log.push({ text, color, time: now, tone: TONES[color.toLowerCase()], depth: this.depth || undefined });
    if (this.log.length > HISTORY) this.log.shift();
  }

  /**
   * Brings puppets in line with the world for the depth being shown. Call
   * after apply(), so monsters killed in this update can still play dead.
   */
  sync(world: World, now: number, myId = ''): void {
    const seen = new Set<string>();
    const place = (
      id: string, kind: string, sprite: CharSprite, isHero: boolean, pos: number, hp: number, ht: number, sleeping: boolean,
      pumped = false,
      invisible = false,
    ): void => {
      seen.add(id);
      let puppet = this.puppets.get(id);
      if (!puppet) {
        puppet = {
          id, kind, sprite, isHero, from: pos, to: pos, moveStart: 0, ...turnable(initialFacing(isHero, kind)), anim: 'idle', animStart: now,
          alive: hp > 0, removeAt: Infinity, flashUntil: 0, alertUntil: 0, sleeping, pumped, invisible, row: 0, label: '',
          hp, ht,
        };
        if (!puppet.alive) {
          puppet.anim = 'die';
          puppet.animStart = -1e9;
        }
        // Wraith.spawnAt: it fades in over half a second where it rises (the cloud of curse is shown with it, fx-events.ts).
        if (!isHero && now < this.risingUntil && SPAWNED.has(kind)) puppet.fade = { start: now, ms: FADE_IN_MS, from: 0, to: 1 };
        else puppet.arrived = true;
        // The flock's sheep and the mirror images arrive in the place the effect named, a moment ago: popping in, or shimmering in.
        const arrival = isHero ? undefined : this.arrivals.get(pos);
        if (arrival && now - arrival.at < 700) puppet.pop = { start: arrival.at, how: arrival.how };
        this.puppets.set(id, puppet);
      } else if (!isHero && puppet.kind !== kind && TURNED.has(kind) && TURNED.has(puppet.kind)) {
        // Ghost.replace: the ghost and the curse that binds it (and back) are one cell's two figures: the old fades out as the new fades in.
        const was: Puppet = { ...puppet, id: `${id}~was`, fade: { start: now, ms: FADE_IN_MS, from: 1, to: 0 }, queue: undefined };
        this.puppets.set(was.id, was);
        puppet.kind = kind;
        puppet.sprite = sprite;
        puppet.fade = { start: now, ms: FADE_IN_MS, from: 0, to: 1 };
        puppet.arrived = kind !== 'curse';
        puppet.anim = 'idle';
        puppet.animStart = now;
      } else if (puppet.to !== pos) {
        const map = world.levels[this.depth]?.map;
        // Where the walker will stand once what is on screen has played out.
        const shown = puppet.queue?.[puppet.queue.length - 1]?.cell ?? puppet.aim ?? puppet.to;
        const end = puppet.moveStart + (puppet.moveDur ?? this.stepMs);
        const walking = puppet.anim === 'run' && (now - end < WALK_GRACE_MS || (puppet.queue?.length ?? 0) > 0);
        if (puppet.warpAt !== undefined && now - puppet.warpAt < 700 && !adjacent(pos, shown)) {
          // Teleported by a wand: not a walk across the map, but gone from one place and there in the other.
          puppet.warpAt = undefined;
          puppet.from = pos;
          puppet.fromX = cellX(pos) * TILE;
          puppet.fromY = cellY(pos) * TILE;
          puppet.aim = pos;
          puppet.queue = [];
          puppet.bend = undefined;
          puppet.moveStart = -1e9;
          puppet.pop = { start: now, how: 'shimmer' };
          this.warps.push({ cell: pos, from: shown });
        } else if (adjacent(pos, shown) && (now < end || (puppet.queue?.length ?? 0) > 0)) {
          // A step while the last is still on screen: it waits its turn (see advance), however fast turns come.
          (puppet.queue ??= []).push({ cell: pos, bend: cornerBend(map, shown, pos) });
        } else if (adjacent(pos, shown) && walking && now - end < this.stepMs / 2) {
          // The next step of a walk, a little late: it starts where and when the last one ended, without a standstill.
          puppet.fromX = cellX(shown) * TILE;
          puppet.fromY = cellY(shown) * TILE;
          puppet.from = shown;
          puppet.aim = pos;
          puppet.bend = cornerBend(map, shown, pos);
          turnBetween(puppet, shown, pos, WIDTH, now);
          puppet.moveStart = Math.max(end, now - this.stepMs / 2);
          puppet.moveDur = this.stepMs;
        } else {
          // A fresh start, or a jump (a blink, a push): from wherever the walker is shown now.
          const here = this.position(puppet, now);
          puppet.from = this.cellOf(puppet, now);
          puppet.fromX = here.x;
          puppet.fromY = here.y;
          puppet.aim = pos;
          turnBetween(puppet, shown, pos, WIDTH, now);
          puppet.queue = [];
          puppet.bend = adjacent(pos, puppet.from) ? cornerBend(map, puppet.from, pos) : undefined;
          puppet.moveStart = now - this.lead;
          puppet.moveDur = this.stepMs;
        }
        puppet.to = pos;
        // Legs keep their stride along a walk; only a walk's first step starts the run anew.
        if (puppet.alive && puppet.anim !== 'attack' && !walking) {
          puppet.anim = 'run';
          puppet.animStart = now;
        }
      }
      puppet.hp = hp;
      puppet.ht = ht;
      puppet.sleeping = sleeping;
      puppet.pumped = pumped;
      puppet.invisible = invisible;
      if (hp > 0 && !puppet.alive) {
        // Revived.
        puppet.alive = true;
        puppet.laid = false;
        puppet.anim = 'idle';
        puppet.animStart = now;
      }
    };

    for (const hero of world.heroes) {
      if (hero.depth === this.depth) {
        place(
          hero.id, hero.heroClass, this.assets.heroes[hero.heroClass], true, hero.pos, hero.hp, hero.ht, false, false,
          hero.invisible > 0,
        );
        const puppet = this.puppets.get(hero.id)!;
        // Pixel-Mart: the hero's look, once its sheet has loaded (my own hero wears what the shop's catalogue gives: flart.ts).
        const worn = hero.id === myId ? wornFor(hero.heroClass) : undefined;
        puppet.worn = worn?.any ? worn : undefined;
        puppet.sprite = worn?.look ? lookSprite(worn.look.sheet) : heroSprite(this.assets, hero.heroClass, this.looks[hero.id]?.skin);
        puppet.look = this.looks[hero.id];
        puppet.burning = hero.burning > 0;
        puppet.poisoned = hero.poison > 0;
        puppet.levitating = (hero.levitating ?? 0) > 0;
        puppet.row = hero.armor ? itemDef(hero.armor.kind).tier ?? 0 : 0;
        puppet.weapon = hero.weapon?.kind;
        puppet.aura = (puppet.growth ??= new AuraCache()).get(hero);
        puppet.label = hero.id === myId ? '' : hero.name;
      }
    }
    for (const mob of world.floors[this.depth]?.mobs ?? []) {
      // A mirror image looks like its hero, only fainter.
      const twin = mob.image && world.heroes.find((hero) => hero.id === mob.image!.owner);
      if (twin) {
        place(mob.id, 'mirror', this.assets.heroes[twin.heroClass], false, mob.pos, mob.hp, mob.ht, false, false, true);
        this.puppets.get(mob.id)!.sprite = heroSprite(this.assets, twin.heroClass, this.looks[twin.id]?.skin);
        this.puppets.get(mob.id)!.row = twin.armor ? itemDef(twin.armor.kind).tier ?? 0 : 0;
        continue;
      }
      place(mob.id, mob.kind, this.assets.mobs[mob.kind], false, mob.pos, mob.hp, mob.ht,
        // A statue biding its time shows no sign of sleep.
        mob.state === 'sleeping' && mob.kind !== 'statue', mob.pumped);
      const puppet = this.puppets.get(mob.id)!;
      puppet.burning = (mob.burning ?? 0) > 0;
      puppet.poisoned = (mob.poison ?? 0) > 0;
      puppet.slowed = (mob.slowed ?? 0) > 0;
      if (mob.kind === 'statue') {
        // An animated statue stands still until it is struck: when it first is, it shakes and cracks before it moves (placefx.ts).
        const awake = mob.state !== 'sleeping';
        if (puppet.stirred === undefined) puppet.stirred = awake;
        else if (awake && !puppet.stirred) {
          puppet.stirred = true;
          puppet.shakeAt = now;
          this.woke.push(mob.pos);
        }
      }
    }
    for (const [id, puppet] of this.puppets) {
      if (seen.has(id)) {
        if (puppet.fade && puppet.fade.to === 1 && now >= puppet.fade.start + puppet.fade.ms) puppet.fade = undefined;
      } else if (puppet.fade?.to === 0) {
        if (now >= puppet.fade.start + puppet.fade.ms) this.puppets.delete(id);
      } else if (puppet.alive || now >= puppet.removeAt) this.puppets.delete(id);
    }
    for (const puppet of this.puppets.values()) advance(puppet, now, this.stepMs);

    // Finished one-off animations fall back to idle (or keep running while moving).
    for (const puppet of this.puppets.values()) {
      if (!puppet.alive) continue;
      const moving = now - puppet.moveStart < (puppet.moveDur ?? this.stepMs) + WALK_GRACE_MS || (puppet.queue?.length ?? 0) > 0;
      if (puppet.anim === 'run' && !moving) {
        puppet.anim = 'idle';
        puppet.animStart = now;
      } else if (puppet.anim !== 'idle' && puppet.anim !== 'run' && now - puppet.animStart > duration(puppet.sprite.anims[puppet.anim])) {
        puppet.anim = moving ? 'run' : 'idle';
        puppet.animStart = now;
      }
    }
    for (const [cell, a] of this.arrivals) if (now - a.at > 1200) this.arrivals.delete(cell);
    if (this.floaters.length) this.floaters = this.floaters.filter((floater) => now - floater.start < TIMELINES.number.dur);
    if (this.flashes.length) this.flashes = this.flashes.filter((flash) => now - flash.start < (flash.duration ?? 600));
    if (this.projectiles.length) this.projectiles = this.projectiles.filter((p) => now - p.start < p.duration);
  }

  private shoot(from: number, to: number, sprite: number | null, now: number, color?: string, bolt?: string): void {
    const cells = Math.max(Math.abs(cellX(to) - cellX(from)), Math.abs(cellY(to) - cellY(from)));
    this.projectiles.push({ from, to, start: now, duration: Math.max(90, cells * 45), sprite, color, ...(bolt ? { bolt } : {}) });
  }

  /** How long my hero's step has still to go (ms; 0 or less when standing): the walk sends the next step as it ends. */
  stepLeft(id: string, now: number): number {
    const puppet = this.puppets.get(id);
    return puppet ? puppet.moveStart + (puppet.moveDur ?? this.stepMs) + (puppet.queue?.length ?? 0) * this.stepMs - now : 0;
  }

  /**
   * How long the monsters in sight still have to walk on screen (ms): playing alone, the hero
   * waits for them before the next turn, as the original's actors waited for their sprites,
   * so a rest or a long action never makes them dash or skip across the floor.
   */
  othersLeft(visible: readonly boolean[], now: number): number {
    let left = 0;
    for (const puppet of this.puppets.values()) {
      if (puppet.isHero || !puppet.alive) continue;
      if (!visible[puppet.to] && !(puppet.aim !== undefined && visible[puppet.aim])) continue;
      left = Math.max(left, puppet.moveStart + (puppet.moveDur ?? this.stepMs) + (puppet.queue?.length ?? 0) * this.stepMs - now);
    }
    return left;
  }

  /**
   * The pictures my hero's cosmetics put on the floor now (wearfx.ts): footprints, kill and fall effects, the pet. Empty unless
   * something is worn and the art has come.
   */
  wearQuads(myId: string, now: number): { quads: readonly WearQuad[]; count: number } {
    const hero = this.puppets.get(myId);
    const worn = hero?.worn;
    if (!hero || !worn) return this.wearFx.collect({ any: false }, null, now);
    return this.wearFx.collect(worn, { cell: this.cellOf(hero, now), depth: this.depth, stepMs: this.stepMs }, now);
  }

  /** Interpolated position in world pixels. */
  position(puppet: Puppet, now: number): { x: number; y: number } {
    return this.positionInto(puppet, now, { x: 0, y: 0 });
  }

  /** The same, written into `out` (the new renderer's frame loop makes no garbage). */
  positionInto(puppet: Puppet, now: number, out: { x: number; y: number }): { x: number; y: number } {
    return segment(
      puppet.fromX ?? cellX(puppet.from) * TILE, puppet.fromY ?? cellY(puppet.from) * TILE, puppet.aim ?? puppet.to,
      puppet.moveStart, puppet.moveDur ?? this.stepMs, puppet.bend, now, out,
    );
  }

  private cellOf(puppet: Puppet, now: number): number {
    return now - puppet.moveStart >= (puppet.moveDur ?? this.stepMs) / 2 ? puppet.aim ?? puppet.to : puppet.from;
  }

  /** A hero who zaps or throws turns to face the cell it goes to (dirs.ts: the view of that direction). */
  private faceAway(from: number, to: number, now: number, thrown?: ItemKind): void {
    for (const puppet of this.puppets.values()) {
      if (!puppet.isHero || !puppet.alive || puppet.to !== from) continue;
      turnAt(puppet, from, to, WIDTH, now);
      // Throwing the weapon in the hand (a stone of the stack, the boomerang) is the attack animation: it leaves the hand at frame 14. A
      // boomerang is not back in the hand until it has flown there and back (fx.json speed 12 cells a second, twice the way).
      if (thrown !== undefined && puppet.weapon === thrown && puppet.anim !== 'attack') {
        puppet.anim = 'attack';
        puppet.animStart = now;
        if (thrown === 'missile.boomerang') {
          const way = Math.hypot(cellX(to) - cellX(from), cellY(to) - cellY(from));
          puppet.heldAwayFrom = now + HAND_OPEN_MS;
          puppet.heldAwayUntil = now + HAND_OPEN_MS + (2 * way / BOOMERANG_SPEED) * 1000 + 120;
        }
      }
    }
  }

  /** A hero busy with their hands (drinking, reading, eating): the operate animation, as in the original. */
  private busy(id: string, now: number): void {
    const puppet = this.puppets.get(id);
    if (puppet?.alive && puppet.anim !== 'attack') {
      puppet.anim = 'operate';
      puppet.animStart = now;
    }
  }

  /** Where a character is, world pixels (its middle), for sounds that come from it. */
  private placeOf(id: string, now: number): { x: number; y: number } | undefined {
    const puppet = this.puppets.get(id);
    if (!puppet) return undefined;
    const { x, y } = this.position(puppet, now);
    return { x: x + TILE / 2, y: y + TILE / 2 };
  }

  private float(id: string, text: string, color: string, now: number, word = false, icon?: Icon): void {
    const puppet = this.puppets.get(id);
    if (!puppet) return;
    const { x, y } = this.position(puppet, now);
    // Stack texts that appear together over the same one so they stay readable (not over a neighbour).
    const stacked = this.floaters.filter((f) => now - f.start < 250 && Math.abs(f.x - x - TILE / 2) < 4 && y - f.y >= 0 && y - f.y < 15).length;
    this.floaters.push({ text, color, x: x + TILE / 2, y: y - stacked * 7, start: now, ...(word ? { word } : {}), ...(icon ? { icon } : {}) });
  }

  private name(world: World, id: string): string {
    if (id.startsWith('#')) {
      const mob = world.floors[this.depth]?.mobs.find((m) => m.id === id);
      return mob ? t.mobs[mob.kind] : '';
    }
    return heroById(world, id)?.name ?? '';
  }

  /**
   * `sources`: what dealt each damage in `effects`, by index (hurtsrc.ts sourcesOf); a damage number carries a tiny picture of it.
   */
  apply(effects: readonly Effect[], world: World, myId: string, now: number, sources?: ReadonlyMap<number, Source>): void {
    const searchedByMe = effects.some((e) => e.type === 'searched' && e.hero === myId);
    let discovered = false;
    // Traps announce their own gas and flames.
    let trapped = false;
    const mobKind = (depth: number, id: string, fallback: MobKind): MobKind =>
      world.floors[depth]?.mobs.find((mob) => mob.id === id)?.kind ?? fallback;
    // What the party sees on the depth shown, worked out only if something needs it.
    let sight: readonly boolean[] | undefined;
    const seen = (cell: number): boolean => (sight ??= seenCells(world, this.depth))[cell] === true;
    const iconAt = (at: number): Icon | undefined => {
      const source = sources?.get(at);
      return source ? iconFor(source, world.run.labels) : undefined;
    };
    for (const [at, effect] of effects.entries()) {
      switch (effect.type) {
        case 'attack': {
          if (effect.depth !== this.depth) break;
          const attacker = this.puppets.get(effect.attacker);
          const target = this.puppets.get(effect.target);
          if (attacker) {
            attacker.anim = 'attack';
            attacker.animStart = now;
            if (target) turnAt(attacker, attacker.to, target.to, WIDTH, now);
          }
          if (effect.hit) {
            if (target) target.flashUntil = now + 160;
            const toHero = !effect.target.startsWith('#');
            this.float(effect.target, String(effect.damage), toHero ? COLORS.negative : COLORS.warning, now, false, iconAt(at));
            audio.play(blowSound(world, effect.attacker, this.puppets.get(effect.attacker)?.kind), 0.8 + Math.random() * 0.45, 1, this.placeOf(effect.target, now));
            if (effect.target === myId) {
              // A light tap for a hit taken, a heavy one for a crushing blow (a quarter of my health or more).
              const me = heroById(world, myId);
              haptic(me && effect.damage >= me.ht * 0.25 ? 'slam' : 'hit');
            } else if (effect.attacker === myId) {
              // My blow lands as a soft tap; one that kills as a light one.
              haptic(target && target.hp - effect.damage <= 0 ? 'hit' : 'tick');
            }
          } else {
            this.float(effect.target, t.miss, COLORS.neutral, now);
            audio.play('miss', 1, 1, this.placeOf(effect.target, now));
          }
          break;
        }
        case 'died': {
          if (effect.depth === this.depth) {
            const puppet = this.puppets.get(effect.who);
            if (puppet) {
              puppet.alive = false;
              puppet.anim = 'die';
              puppet.animStart = now;
              // The soft-bodied (the original's MobSprite fades every dead sprite over 3 s) take their time; the rest are quick.
              puppet.fadeMs = SPAWNED.has(puppet.kind) || puppet.kind === 'ghost' ? DEAD_FADE_MS : 700;
              puppet.removeAt = puppet.isHero ? Infinity : now + duration(puppet.sprite.anims.die) + puppet.fadeMs;
            }
          }
          if (effect.who.startsWith('#')) {
            const kind = this.puppets.get(effect.who)?.kind as MobKind | undefined;
            if (kind && effect.depth === this.depth) this.say(t.killed(t.mobs[kind]), COLORS.neutral, now);
            // Every kill I cause plays the effect of the one I wear, where the foe stood: the core's `died` says which hero slew it (`by`),
            // whether by a blow, a wand's bolt, a thrown weapon, a bomb or an enchantment's strike. A death by fire, poison, bleeding, a trap or
            // gas names nobody (the core keeps no account of who set it), and a monster's or an ally's kill has no hero in it: those play nothing.
            if (effect.by === myId && effect.depth === this.depth && seen(effect.pos)) {
              const fallen = this.puppets.get(effect.who);
              const at = fallen ? this.position(fallen, now) : { x: cellX(effect.pos) * TILE, y: cellY(effect.pos) * TILE };
              // A bolt or a missile in flight to that cell lands first.
              const flight = this.projectiles.find((p) => p.to === effect.pos && p.start === now);
              this.wearFx.kill(Math.round(at.x), Math.round(at.y), flight ? flight.start + flight.duration : now);
            }
          } else {
            if (effect.who === myId && effect.depth === this.depth) {
              const grave = this.puppets.get(effect.who);
              if (grave) this.wearFx.fall(cellX(grave.to) * TILE, cellY(grave.to) * TILE, now);
            }
            audio.play('death');
            if (effect.who === myId) audio.stinger('death');
            if (effect.who !== myId) this.say(t.heroDied(this.name(world, effect.who)), COLORS.negative, now);
          }
          break;
        }
        case 'noticed': {
          if (effect.depth !== this.depth) break;
          const puppet = this.puppets.get(effect.mob);
          if (puppet) puppet.alertUntil = now + 1200;
          const mob = world.floors[this.depth]?.mobs.find((m) => m.id === effect.mob);
          if (mob?.enemy === myId) this.say(capitalize(t.noticed(t.mobs[mob.kind])), COLORS.warning, now);
          break;
        }
        case 'exp':
          this.float(effect.hero, `+${effect.amount} XP`, COLORS.positive, now);
          break;
        case 'levelUp':
          this.float(effect.hero, t.levelUpFloat, COLORS.highlight, now);
          if (effect.hero === myId) {
            this.say(t.myLevelUp(effect.lvl), COLORS.highlight, now);
            audio.play('levelup');
            audio.duck(0.3, 1600);
            haptic('success');
          } else {
            this.say(t.levelUp(this.name(world, effect.hero), effect.lvl), COLORS.highlight, now);
          }
          break;
        case 'discovered':
          if (effect.depth === this.depth) this.flashes.push({ cell: effect.cell, start: now });
          if (!discovered) {
            this.say(t.found, COLORS.highlight, now);
            // The found chime when my own search found it; the old secret's chime for what turned up by itself.
            // The wall answers the knock of the search hollow, together with the find and never without it; a find that came of itself is only the chime.
            if (searchedByMe) {
              audio.play('knockHollow', 1, 0.9, cellMiddle(effect.cell));
              audio.later(150, 'found', 1, 1);
            } else audio.play('secret');
          }
          idleFx.noteFound(now);
          discovered = true;
          break;
        case 'searched': {
          const puppet = this.puppets.get(effect.hero);
          if (puppet?.alive) {
            puppet.anim = 'operate';
            puppet.animStart = now;
          }
          break;
        }
        case 'revived':
          this.say(t.revived(this.name(world, effect.hero)), COLORS.positive, now);
          break;
        case 'resurrected':
          // Up again at the stairs: no sliding across the map.
          this.puppets.delete(effect.hero);
          audio.play('levelup');
          this.say(effect.hero === myId ? t.resurrected : t.resurrectedCompanion(this.name(world, effect.hero)), COLORS.highlight, now);
          if (effect.hero === myId) haptic('success');
          break;
        case 'hurt':
          if (effect.depth === this.depth) this.float(effect.who, String(effect.damage), COLORS.negative, now, false, iconAt(at));
          break;
        case 'oozed':
          if (effect.hero === myId) this.say(t.oozed, COLORS.negative, now);
          break;
        case 'pumped':
          if (effect.depth !== this.depth) break;
          this.float(effect.mob, '!!!', COLORS.negative, now);
          this.say(t.gooPumps, COLORS.negative, now);
          break;
        case 'yell': {
          if (effect.depth !== this.depth) break;
          const hero = heroById(world, effect.hero ?? myId);
          const notice = effect.line === 'notice';
          const line =
            effect.kind === 'goo' ? notice ? t.gooNotice : t.gooDeath
            : effect.kind === 'dm300' ? notice ? t.dm300Notice : t.dm300Death
            : effect.kind === 'yog' ? notice ? t.yogNotice : t.yogDeath
            : effect.kind === 'king'
              ? effect.line === 'summon' ? t.kingSummon : notice ? t.kingNotice : t.kingDeath(hero ? t.classes[hero.heroClass] : '')
            : notice ? t.tenguNotice(hero ? t.classes[hero.heroClass] : '') : t.tenguDeath;
          this.say(`${t.mobs[effect.kind]}: «${line}»`, COLORS.negative, now);
          break;
        }
        case 'bossSlain':
          this.bannerStart = now;
          this.say(t.bossSlain[effect.kind] ?? '', COLORS.highlight, now);
          audio.play('boss');
          audio.duck(0.25, 2500);
          haptic('success');
          break;
        case 'opened':
          // Heap.open on a tomb or on remains: what rises from it (wraiths, Wraith.spawnAt) fades in.
          if (effect.depth === this.depth && (effect.heap === 'tomb' || effect.heap === 'skeleton')) this.risingUntil = now + RISING_MS;
          audio.play('item', 0.8);
          break;
        case 'pickedUp': {
          // Whoever takes something stoops for it.
          const taker = this.puppets.get(effect.hero);
          if (taker?.alive && taker.anim !== 'attack') {
            taker.anim = 'operate';
            taker.animStart = now;
          }
          if (effect.item.kind === 'gold') this.float(effect.hero, `+${effect.item.qty}`, COLORS.highlight, now, true);
          if (effect.hero !== myId) break;
          if (effect.item.kind === 'gold') {
            this.say(t.youFoundGold(effect.item.qty), COLORS.highlight, now);
            audio.play('gold', 1, 0.8);
            audio.coins(effect.item.qty);
          } else {
            // Hero.actPickUp: a known scroll of upgrade or potion of strength is told in the positive colour; anything unknown, plainly.
            const precious = (effect.item.kind === 'scroll.upgrade' || effect.item.kind === 'potion.strength') && world.known.includes(effect.item.kind);
            this.say(t.youPicked(itemName(world, effect.item)), precious ? COLORS.positive : COLORS.default, now);
            audio.play('item');
          }
          break;
        }
        case 'packFull':
          if (effect.hero === myId) this.say(t.packFull, COLORS.warning, now);
          break;
        case 'dropped':
          if (effect.hero === myId) audio.play('item', 0.7);
          break;
        case 'equipped':
          if (effect.hero === myId) {
            this.say(t.equippedItem(itemName(world, effect.item)), COLORS.default, now);
            audio.play('equip');
          }
          break;
        case 'used': {
          const potion = effect.kind.startsWith('potion.');
          audio.play(potion ? 'drink' : 'read', 1, 1, this.placeOf(effect.hero, now));
          this.busy(effect.hero, now);
          if (effect.identified) this.say(t.itWas(t.items[effect.kind]), COLORS.highlight, now);
          if (effect.hero === myId && effect.kind === 'potion.levitation') this.say(t.floating, COLORS.default, now);
          if (effect.hero === myId && effect.kind === 'potion.purity') this.say(t.noSmell, COLORS.default, now);
          break;
        }
        case 'scrollWasted':
          if (effect.hero === myId) this.say(t.scrollWasted, COLORS.warning, now);
          break;
        case 'identified':
          if (effect.hero === myId) this.say(t.identifiedAs(t.items[effect.kind]), COLORS.highlight, now);
          break;
        case 'revealed':
          // ScrollOfIdentify: "It is %s".
          if (effect.hero === myId) this.say(t.identifiedAs(itemName(world, effect.item)), COLORS.highlight, now);
          break;
        case 'familiar': {
          // Weapon.proc, Armor.proc, RingBuff.act: what it was called, and what it turns out to be; Wand.wandUsed: just its name.
          if (effect.hero !== myId) break;
          const item = effect.item;
          if (item.kind.startsWith('wand.')) {
            this.say(t.familiarWand(itemName(world, item)), COLORS.highlight, now);
          } else {
            const was = effect.learned ? t.unknownRing(t.gems[world.run.labels[item.kind] ?? 0]!) : plainName(world, item);
            this.say(t.familiar(was, itemName(world, item)), COLORS.highlight, now);
          }
          break;
        }
        case 'fizzled':
          if (effect.hero === myId) this.say(t.noCharges, COLORS.warning, now);
          break;
        case 'healed':
          if (effect.amount > 0) this.float(effect.hero, `+${effect.amount}`, COLORS.positive, now);
          break;
        case 'strength':
          this.float(effect.hero, `+1 ${t.strShort}`, COLORS.positive, now);
          if (effect.hero === myId) this.say(t.stronger, COLORS.positive, now);
          break;
        case 'upgraded':
          if (effect.hero === myId) this.say(t.upgradedItem(itemName(world, effect.item)), COLORS.highlight, now);
          break;
        case 'worn':
          // Item.use: the bearer hears of it, if they know the item's level; breaking is loud.
          if (effect.hero !== myId) break;
          if (effect.state === 'warning') {
            this.say(t.goingToBreak(itemName(world, { ...effect.item, durability: undefined })), COLORS.warning, now);
          } else {
            this.say(t.hasBroken(itemName(world, { ...effect.item, durability: undefined })), COLORS.negative, now);
            audio.play('degrade');
            haptic('error');
          }
          break;
        case 'mended':
          if (effect.hero === myId) this.say(t.mended(itemName(world, effect.item)), COLORS.positive, now);
          break;
        case 'teleported':
          // Appear at once in the new place rather than sliding across the map.
          this.puppets.delete(effect.hero);
          audio.play('teleport');
          if (effect.hero === myId) this.say(t.teleported, COLORS.default, now);
          break;
        case 'mapped':
          if (effect.hero === myId) this.say(t.mapped, COLORS.highlight, now);
          break;
        case 'scroll':
          if (effect.kind === 'removeCurse') {
            if (effect.hero === myId) this.say(effect.count > 0 ? t.uncursed : t.nothingCursed, COLORS.default, now);
          } else if (effect.kind === 'recharging') {
            if (effect.hero === myId) this.say(effect.count > 0 ? t.recharged : t.nothingToRecharge, COLORS.default, now);
          } else if (effect.kind === 'psionic') {
            // A whine that climbs, and the blast on its heels.
            audio.play('psiWarn');
            audio.later(170, 'psi');
            if (effect.hero === myId) this.say(t.psionic, COLORS.warning, now);
          } else {
            this.say(effect.kind === 'challenge' ? t.challenge : effect.kind === 'terror' ? t.terror : t.lullaby, COLORS.warning, now);
          }
          break;
        case 'enchanted':
          // The weapon's glow flares up on whoever it struck.
          if (effect.depth === this.depth) {
            this.flashes.push({ cell: effect.pos, start: now, color: ENCHANT_COLORS[effect.enchant], duration: 500 });
          }
          break;
        case 'glyph':
          if (effect.depth === this.depth) this.float(effect.hero, t.glyphShort[effect.glyph], COLORS.highlight, now);
          break;
        case 'pushed':
          break;
        case 'imbued':
          if (effect.hero === myId) this.say(t.imbued(itemName(world, effect.item)), COLORS.highlight, now);
          audio.play('evoke');
          break;
        case 'disenchanted':
          if (effect.hero === myId) this.say(t.disenchanted(itemName(world, effect.item)), COLORS.warning, now);
          break;
        case 'mobFell': {
          // Chasm.mobFall: the monster drops out of sight, spinning and shrinking (MobSprite.fall).
          if (effect.depth !== this.depth) break;
          const puppet = this.puppets.get(effect.mob);
          if (puppet) {
            puppet.alive = false;
            puppet.fallStart = now;
            puppet.removeAt = now + FALL_MS;
          }
          if (seen(effect.pos)) {
            audio.play('falling', 1, 1, { x: cellX(effect.pos) * TILE + TILE / 2, y: cellY(effect.pos) * TILE + TILE / 2 });
            this.say(t.mobFell(t.mobs[effect.kind]), COLORS.neutral, now);
          }
          break;
        }
        case 'fell':
          if (effect.hero !== myId && effect.depth === this.depth) {
            this.puppets.delete(effect.hero);
            this.say(t.fellCompanion(this.name(world, effect.hero)), COLORS.warning, now);
          }
          break;
        case 'shattered':
          audio.play('shatter');
          if (effect.identified) this.say(t.itWas(t.items[effect.kind]), COLORS.highlight, now);
          else if (effect.hero === myId && !HARMFUL.has(effect.kind)) this.say(t.splashes, COLORS.default, now);
          break;
        case 'burst':
          if (effect.depth !== this.depth) break;
          for (let y = -effect.radius; y <= effect.radius; y++) {
            for (let x = -effect.radius; x <= effect.radius; x++) {
              const cell = effect.pos + x + y * WIDTH;
              if (cellX(effect.pos) + x >= 0 && cellX(effect.pos) + x < WIDTH && cell >= 0 && cell < LENGTH) {
                this.flashes.push({ cell, start: now, color: BURST_COLORS[effect.kind], duration: 1400 });
              }
            }
          }
          if (effect.kind === 'fire') audio.play('burning');
          if (!trapped && !effect.silent) this.say(t.bursts[effect.kind], COLORS.warning, now);
          break;
        case 'unlocked':
          audio.play('unlock');
          if (effect.hero === myId) this.say(t.unlocked, COLORS.default, now);
          break;
        case 'well':
          audio.play('drink');
          if (effect.hero === myId) {
            this.say(
            effect.water === 'health' ? t.wellHealth : effect.water === 'awareness' ? t.wellAwareness : t.wellTransmutation,
            COLORS.positive, now,
          );
            haptic('success');
          }
          break;
        case 'thrown':
          if (effect.depth === this.depth) this.faceAway(effect.from, effect.to, now, effect.item);
          // The designer's flights (fx.json: boomerang, shuriken, tomahawk, javelin; the stones) take the place of the item in an arc.
          if (effect.depth === this.depth && !fxp.launch(effect, this.depth, now)) {
            this.shoot(effect.from, effect.to, itemSprite({ kind: effect.item, qty: 1, level: 0 }, world.run.labels), now);
          }
          break;
        case 'zapped':
          if (effect.depth === this.depth && effect.bolt === 'teleport') {
            for (const puppet of this.puppets.values()) if (!puppet.isHero && puppet.alive && puppet.to === effect.to) puppet.warpAt = now;
          }
          if (effect.depth === this.depth) this.faceAway(effect.from, effect.to, now);
          if (effect.depth === this.depth && !fxp.launch(effect, this.depth, now, (cell) => seenCells(world, this.depth)[cell] === true)) {
            this.shoot(effect.from, effect.to, null, now, BOLT_COLORS[effect.bolt ?? 'magic'], effect.bolt ?? 'magic');
          }
          audio.play(BOLT_SOUND[effect.bolt ?? 'magic'] ?? 'zap', 1, 1, effect.depth === this.depth ? cellMiddle(effect.from) : undefined);
          break;
        case 'avalanche':
          if (effect.depth !== this.depth) break;
          for (const cell of effect.cells) this.flashes.push({ cell, start: now, color: '150, 140, 120', duration: 900 });
          audio.play('rocks');
          break;
        case 'disarmed':
          if (effect.hero === myId) {
            this.say(t.disarmed(t.mobs[mobKind(effect.depth, effect.mob, 'monk')], itemName(world, effect.item)), COLORS.negative, now);
          }
          break;
        case 'transmuted':
          audio.play('evoke');
          if (effect.hero === myId) this.say(t.transmuted(itemName(world, effect.from), itemName(world, effect.to)), COLORS.highlight, now);
          break;
        case 'classArmor':
          audio.play('evoke');
          if (effect.hero === myId) this.say(t.classArmorMade(itemName(world, effect.item)), COLORS.highlight, now);
          break;
        case 'special':
          audio.play(effect.ability === 'smokeBomb' ? 'puff' : effect.ability === 'moltenEarth' ? 'burning' : effect.ability === 'leap' ? 'rocks' : 'miss');
          if (effect.ability === 'smokeBomb') {
            this.flashes.push({ cell: effect.from, start: now, color: '200, 200, 200', duration: 600 });
            this.puppets.delete(effect.hero);
          }
          if (effect.hero === myId) this.say(t.specialUsed[effect.ability]!, COLORS.highlight, now);
          break;
        case 'mined':
          if (effect.depth !== this.depth) break;
          // The swing with the pickaxe in hand (questfx.ts), the crunch of it on the rock and the gleam of the ore coming loose.
          swingPick(this, effect.hero, effect.pos, now);
          // (The glow of the blow is the designer's own light when its sheet is there.)
          if (!fxp.has('quest.ore.hit')) this.flashes.push({ cell: effect.pos, start: now, color: '255, 210, 90', duration: 500 });
          audio.play('pick', 1, 0.9, cellMiddle(effect.pos));
          audio.later(110, 'oreGleam', 1, 0.5, cellMiddle(effect.pos));
          break;
        case 'smith':
          // The errand handed in: the forge flares (and his reforging is on offer).
          if (effect.line === 'completed' && effect.hero === myId) forgeFlare(this, now);
          break;
        case 'wandmaker':
        case 'imp':
          // The wandmaker is off and the imp pops away once their word is kept (the ghost's leave-taking is below).
          if (effect.line === 'farewell') farewell(this, effect.type, now, effect.hero === myId);
          break;
        case 'mirrored':
          if (effect.depth !== this.depth) break;
          for (const cell of effect.cells) {
            if (!fxp.has('minor.mirror')) this.flashes.push({ cell, start: now, color: '200, 220, 255', duration: 500 });
            this.arrivals.set(cell, { at: now, how: 'shimmer' });
          }
          if (effect.hero === myId) this.say(t.mirrored(effect.cells.length), COLORS.default, now);
          break;
        case 'flock':
          if (effect.depth !== this.depth) break;
          for (const cell of effect.cells) {
            // (The white of the puff is the designer's poof of wool when its sheet is there: placefx.ts.)
            if (!fxp.has('minor.sheep.appear')) this.flashes.push({ cell, start: now, color: '255, 255, 255', duration: 500 });
            this.arrivals.set(cell, { at: now, how: 'pop' });
          }
          audio.play('puff');
          break;
        case 'faded':
          if (effect.depth !== this.depth) break;
          // A sheep's vanishing is the designer's minor.sheep.vanish (placefx.ts); the white flash of the cell stays for what else fades, and until it has come.
          if (!(this.puppets.get(effect.mob)?.kind === 'sheep' && fxp.has('minor.sheep.vanish'))) this.flashes.push({ cell: effect.pos, start: now, color: '255, 255, 255', duration: 500 });
          this.puppets.delete(effect.mob);
          break;
        case 'baa':
          if (effect.depth === this.depth) this.float(effect.mob, t.baa[Math.floor(Math.random() * t.baa.length)]!, COLORS.default, now);
          break;
        case 'missile':
          if (effect.depth === this.depth && !fxp.launch(effect, this.depth, now)) this.shoot(effect.from, effect.to, effect.sprite, now);
          audio.play('miss', 1.4, 0.6);
          break;
        case 'jumped':
          // Gone in a puff of smoke, and there at once in the new place.
          if (effect.depth !== this.depth) break;
          this.puppets.delete(effect.mob);
          this.flashes.push({ cell: effect.from, start: now, color: '220, 220, 220', duration: 500 });
          this.flashes.push({ cell: effect.to, start: now, color: '220, 220, 220', duration: 500 });
          audio.play('puff');
          break;
        case 'stole':
          if (effect.hero === myId) this.say(t.stole(t.mobs[mobKind(effect.depth, effect.mob, 'thief')], itemName(world, effect.item)), COLORS.warning, now);
          else if (effect.depth === this.depth) this.say(t.robbed(this.name(world, effect.hero)), COLORS.warning, now);
          break;
        case 'cornered':
          if (effect.depth === this.depth) this.say(t.cornered(t.mobs[effect.kind]), COLORS.warning, now);
          break;
        case 'enraged':
          if (effect.depth !== this.depth) break;
          this.float(effect.mob, '!!!', COLORS.negative, now);
          this.say(t.enraged(t.mobs[mobKind(effect.depth, effect.mob, 'brute')]), COLORS.warning, now);
          break;
        case 'bones':
          if (effect.depth !== this.depth) break;
          audio.play('bones', 1, 1, cellMiddle(effect.pos));
          this.flashes.push({ cell: effect.pos, start: now, color: '230, 225, 200', duration: 700 });
          break;
        case 'bought':
        case 'sold':
          if (effect.hero !== myId) break;
          audio.play('gold');
          this.say(
            (effect.type === 'bought' ? t.bought : t.sold)(itemName(world, effect.item), effect.price),
            COLORS.highlight, now,
          );
          break;
        case 'shopkeeperFled':
          if (effect.depth !== this.depth) break;
          this.puppets.delete(effect.mob);
          this.flashes.push({ cell: effect.pos, start: now, color: '220, 220, 220', duration: 600 });
          audio.play('puff');
          this.say(t.shopkeeperFled, COLORS.warning, now);
          break;
        case 'shop':
          break;
        case 'arena':
          if (effect.depth === this.depth && effect.sealed) {
            this.say(effect.depth === 15 ? t.lairSealed : t.arenaSealed, COLORS.warning, now);
            audio.play(effect.depth === 15 ? 'rocks' : 'door_close', 0.7);
          }
          break;
        case 'weakened':
          if (effect.hero === myId) this.say(t.weakened, COLORS.negative, now);
          break;
        case 'plantTriggered':
          if (effect.depth !== this.depth) break;
          this.flashes.push({ cell: effect.pos, start: now, color: '120, 220, 120', duration: 700 });
          if (effect.who === myId) this.say(t.plants[effect.kind], COLORS.warning, now);
          break;
        case 'planted':
          break;
        case 'combo':
          if (effect.hero === myId) this.float(effect.hero, t.combo(effect.count), COLORS.highlight, now);
          break;
        case 'mastered':
          if (effect.hero === myId) {
            this.say(t.mastered(t.subclasses[effect.subclass]), COLORS.highlight, now);
            audio.play('levelup');
          }
          break;
        case 'brewed':
          if (effect.depth !== this.depth) break;
          audio.play('puff');
          this.flashes.push({ cell: effect.pos, start: now, color: '255, 255, 255', duration: 700 });
          this.say(t.brewed, COLORS.highlight, now);
          break;
        case 'mimic':
          if (effect.depth !== this.depth) break;
          this.say(t.isMimic, COLORS.negative, now);
          audio.play('alert');
          if (effect.hero === myId) haptic('hurt');
          break;
        case 'charmed':
          if (effect.hero === myId) this.say(t.charmed, COLORS.negative, now);
          break;
        case 'crippled':
          if (effect.hero === myId) this.say(t.crippled, COLORS.negative, now);
          break;
        case 'lit':
          audio.play('burning', 1.4, 0.5);
          if (effect.hero === myId) this.say(t.lit, COLORS.default, now);
          break;
        case 'repaired':
          if (effect.depth !== this.depth) break;
          this.float(effect.mob, '+', COLORS.positive, now);
          this.say(t.repaired, COLORS.negative, now);
          break;
        case 'trap':
          trapped = true;
          if (effect.mob) {
            // Level.mobPress: a monster sets off a trap; heard and seen only where the party can see it
            // (but an alarm rings throughout the dungeon).
            const here = effect.depth === this.depth && seen(effect.pos);
            if (!here) {
              if (effect.kind === 'alarm' && effect.depth === this.depth) audio.play('alarm');
              break;
            }
            this.flashes.push({ cell: effect.pos, start: now });
            const at = { x: cellX(effect.pos) * TILE + TILE / 2, y: cellY(effect.pos) * TILE + TILE / 2 };
            audio.play('trap', 1, 1, at);
            audio.later(70, TRAP_SOUND[effect.kind] ?? 'trap', 1, 1, at);
            const kind = this.puppets.get(effect.mob)?.kind as MobKind | undefined;
            if (kind) this.say(t.mobTrap(t.mobs[kind]), COLORS.warning, now);
            if (effect.kind === 'alarm') {
              this.say(t.traps.alarm, COLORS.warning, now);
            }
            break;
          }
          if (effect.depth === this.depth) this.flashes.push({ cell: effect.pos, start: now });
          audio.play('trap');
          audio.later(70, TRAP_SOUND[effect.kind] ?? 'trap');
          if (effect.hero === myId) {
            this.say(t.plateClicks, COLORS.warning, now);
            this.say(t.traps[effect.kind], COLORS.negative, now);
            haptic('hurt');
          } else if (effect.depth === this.depth) {
            this.say(t.companionTrap(this.name(world, effect.hero)), COLORS.warning, now);
          }
          break;
        case 'ate':
          audio.play('eat', 1, 1, this.placeOf(effect.hero, now));
          this.busy(effect.hero, now);
          if (effect.hero === myId) {
            this.say(effect.kind === 'food.meat' ? t.ateMeat : effect.kind === 'food.overpriced' ? t.ateOk : t.ateFood, COLORS.default, now);
            // Mystery meat's surprises are bad ones; frozen carpaccio's are good.
            if (effect.outcome) this.say(t.meat[effect.outcome], effect.kind === 'food.meat' ? COLORS.warning : COLORS.positive, now);
          }
          break;
        case 'hunger':
          // Only full starvation is shown over the hero; mere hunger is left to the hunger icon and the log.
          if (effect.hero === myId && effect.state === 'starving') {
            this.say(t.starving, COLORS.negative, now);
            haptic('error');
          }
          break;
        case 'dew':
          audio.play('dewdrop');
          if (effect.amount > 0) this.float(effect.hero, `+${effect.amount}`, COLORS.positive, now);
          break;
        case 'burnt':
        case 'heapBurnt':
          if (effect.depth === this.depth) this.flashes.push({ cell: effect.pos, start: now });
          break;
        case 'burntUp':
          if (effect.hero === myId) this.say(t.burntUp(itemName(world, { kind: effect.kind, qty: 1, level: 0 })), COLORS.warning, now);
          break;
        case 'exploded':
          if (effect.depth === this.depth) {
            audio.play('blast', 1, 1, cellMiddle(effect.pos));
            this.flashes.push({ cell: effect.pos, start: now, duration: 400 });
          }
          break;
        case 'dewCollected':
          audio.play('dewdrop');
          if (effect.hero === myId) this.say(effect.full ? t.vialFull : t.dewCollected, effect.full ? COLORS.positive : COLORS.default, now);
          break;
        case 'vial':
          audio.play('drink');
          if (effect.amount > 0) this.float(effect.hero, `+${effect.amount}`, COLORS.positive, now);
          break;
        case 'vialSaved':
          if (effect.hero === myId) this.say(t.vialSaved, COLORS.warning, now);
          break;
        case 'greeting':
          if (effect.depth === this.depth) this.say(`${t.mobs.impShopkeeper}: «${t.impGreeting}»`, COLORS.default, now);
          break;
        case 'marked':
          if (effect.depth === this.depth) {
            audio.play('burning');
            this.float(effect.who, t.marked, COLORS.warning, now);
          }
          break;
        case 'sacrifice':
          if (effect.depth === this.depth) {
            this.say(t.sacrifice[effect.outcome], effect.outcome === 'reward' ? COLORS.highlight : COLORS.warning, now);
            this.flashes.push({ cell: effect.pos, start: now, color: '102, 255, 255', duration: 900 });
          }
          break;
        case 'wipedOut':
          if (effect.depth === this.depth) {
            audio.play('cursed');
            this.say(t.wipedOut, COLORS.negative, now);
          }
          break;
        case 'bee':
          if (effect.depth === this.depth) {
            audio.play('shatter');
            audio.play('bee');
          }
          break;
        case 'ghost':
          // WndSadGhost: «Farewell, adventurer!» and Ghost.die: its die frame, a shaft of light and specks (fx-events.ts), and the
          // sprite fades away over three seconds.
          if (effect.line === 'farewell') {
            for (const puppet of this.puppets.values()) {
              if (puppet.kind !== 'ghost' || !puppet.alive || puppet.id.endsWith('~was')) continue;
              puppet.alive = false;
              puppet.anim = 'die';
              puppet.animStart = now;
              puppet.fadeMs = DEAD_FADE_MS;
              puppet.removeAt = now + duration(puppet.sprite.anims.die) + DEAD_FADE_MS;
              this.departing = { x: this.position(puppet, now).x + TILE / 2, y: this.position(puppet, now).y + TILE / 2, start: now };
            }
          }
          break;
        case 'wraiths':
          this.risingUntil = now + RISING_MS;
          audio.play('cursed');
          if (effect.depth === this.depth) {
            this.flashes.push({ cell: effect.pos, start: now, duration: 500 });
            this.say(t.wraiths, COLORS.negative, now);
          }
          break;
        case 'cursed':
          this.risingUntil = now + RISING_MS;
          audio.play('ghost');
          if (effect.depth === this.depth) this.say(t.cursed, COLORS.negative, now);
          break;
        case 'beacon':
          audio.play(effect.mode === 'set' ? 'beacon' : 'teleport');
          if (effect.hero === myId && effect.mode === 'set') this.say(t.beaconDone, COLORS.default, now);
          break;
        case 'balanced':
          audio.play('miss');
          if (effect.hero === myId && effect.item.imbue) this.say(t.balanced[effect.item.imbue], COLORS.positive, now);
          break;
        case 'interrupted': {
          // Only the reasons worth telling: a refused move into a wall says nothing.
          const why = t.reasons[effect.reason];
          if (effect.hero === myId && why) this.say(why, COLORS.warning, now);
          break;
        }
        case 'cursedEquip':
          if (effect.hero === myId) this.say(t.cursedEquip(itemName(world, effect.item)), COLORS.negative, now);
          break;
        case 'victory':
          break;
      }
    }
    if (searchedByMe && !discovered) this.say(t.nothingFound, COLORS.neutral, now);
    const me = heroById(world, myId);
    if (me && !isAlive(me) && effects.some((e) => e.type === 'died' && e.who === myId)) haptic('error');
  }
}
