import { type Effect, type Hero, itemDef, type Item, type ItemKind, type Mob, type MobKind, MOBS, type World } from '@pd/core';
import { type ChronicleEntry, chronicleOf, descent } from './growth';
import { memoryPrefix } from './gore';
import type { StorageLike } from './savestore';

/*
 * What the client remembers of a run for the screens of part 11 (the core keeps none of it, and no rule changes): which things
 * are new in the pack, the looks of potions and scrolls (colours, runes, gems, woods) they have met,
 * how often each was used, the monsters met, the chronicle and the hero's growth by depth.
 *
 * Kept per run in local storage under one small key (a few KB): written a moment after a change and when the page is left,
 * never in the way of the saved run — a write that does not fit gives up in silence
 * (savestore.ts evictable lists these keys first). The pure part (reducers) takes the effects the core sends; nothing here asks the
 * world for what the player does not know: a look is kept as «potion:7», never joined with the kind it hides under.
 */

export const GROW_PREFIX = 'pd-grow:';
const MAX_CHRONICLE = 400;
const MAX_RUNS = 2;

export interface Beast {
  /** The first depth where the player saw it (0: not seen yet, only felt). */
  first: number;
  kills: number;
  /** The hardest blow of it the hero took. */
  hit: number;
}

export interface DepthSnap {
  depth: number;
  lvl: number;
  ht: number;
  str: number;
}

export interface GrowMem {
  v: 1;
  /** When it was last written (ms): the oldest run's record is the first to go. */
  at: number;
  /** Item keys not yet looked at since they were picked up. */
  fresh: string[];
  /** Keys (look or kind) of things ever held: stackable things are new once, gear every time. */
  had: string[];
  /** Looks met: «potion:7», «scroll:3», «ring:0», «wand:11». */
  looks: string[];
  /** Uses by look (drunk, read, thrown) and by kind for the rest. */
  uses: Record<string, number>;
  beasts: Partial<Record<MobKind, Beast>>;
  chronicle: ChronicleEntry[];
  depths: DepthSnap[];
}

export const emptyMem = (): GrowMem => ({ v: 1, at: 0, fresh: [], had: [], looks: [], uses: {}, beasts: {}, chronicle: [], depths: [] });

/* ---------- keys ---------- */

const HIDES = new Set(['potion', 'scroll', 'ring', 'wand']);

/** Whether a kind goes by a look until the party has learned it (potions, scrolls, rings, wands). */
export const hidesKind = (kind: ItemKind): boolean => HIDES.has(itemDef(kind).category);

/** «potion:7»: the look this run gives a kind (null for a kind with a face of its own). Never shown beside the kind of an unknown one. */
export function lookKey(world: World, kind: ItemKind): string | null {
  return hidesKind(kind) ? `${itemDef(kind).category}:${world.run.labels[kind] ?? 0}` : null;
}

/** What an item is remembered by: the look for a thing that hides its kind, the kind for the rest. */
export const itemKey = (world: World, item: Item): string => lookKey(world, item.kind) ?? item.kind;

/** Things that come in stacks: a second one of a kind already held is not new. */
const STACKS = new Set(['potion', 'scroll', 'food', 'seed', 'missile', 'gold']);
export const stacks = (kind: ItemKind): boolean => STACKS.has(itemDef(kind).category);

/* ---------- reducers (pure but for the memory they are handed) ---------- */

export interface Moment {
  depth: number;
  turn: number;
}

const add = <T>(list: T[], value: T): void => {
  if (!list.includes(value)) list.push(value);
};

/** Notes the look of a potion, scroll, ring or wand as seen; true if the memory did not have it. */
export function seeLook(mem: GrowMem, world: World, kind: ItemKind): boolean {
  const key = lookKey(world, kind);
  if (!key || mem.looks.includes(key)) return false;
  mem.looks.push(key);
  return true;
}

const use = (mem: GrowMem, world: World, kind: ItemKind): void => {
  const key = lookKey(world, kind) ?? kind;
  mem.uses[key] = (mem.uses[key] ?? 0) + 1;
};

/** What one of the core's effects does to the memory (only the hero's own, `me`). Returns the chronicle entry it wrote, if any. */
export function remember(mem: GrowMem, world: World, effect: Effect, me: string, at: Moment): ChronicleEntry | null {
  switch (effect.type) {
    case 'pickedUp': {
      if (effect.hero !== me || effect.item.kind === 'gold') break;
      const kind = effect.item.kind;
      seeLook(mem, world, kind);
      const key = itemKey(world, effect.item);
      if (!stacks(kind) || !mem.had.includes(key)) add(mem.fresh, key);
      add(mem.had, key);
      break;
    }
    case 'used':
      if (effect.hero === me) {
        use(mem, world, effect.kind);
        seeLook(mem, world, effect.kind);
      }
      break;
    case 'shattered':
      // A potion thrown: it was seen, and used.
      if (effect.hero === me) {
        use(mem, world, effect.kind);
        seeLook(mem, world, effect.kind);
      }
      break;
    case 'died':
      if (effect.who !== me && effect.by === me && effect.kind) {
        const beast = (mem.beasts[effect.kind] ??= { first: at.depth, kills: 0, hit: 0 });
        beast.kills++;
        if (!beast.first) beast.first = at.depth;
      }
      break;
    default:
      break;
  }
  const entry = chronicleOf(effect, me, at, mem.chronicle);
  if (entry) {
    mem.chronicle.push(entry);
    if (mem.chronicle.length > MAX_CHRONICLE) mem.chronicle.splice(0, mem.chronicle.length - MAX_CHRONICLE);
  }
  return entry;
}

/** A blow the hero took: the hardest of each kind of monster is remembered (true if this one is). */
export function remembersHit(mem: GrowMem, kind: MobKind | undefined, damage: number, depth: number): boolean {
  if (!kind || damage <= 0 || !isBeast(kind)) return false;
  const beast = (mem.beasts[kind] ??= { first: depth, kills: 0, hit: 0 });
  if (damage <= beast.hit) return false;
  beast.hit = damage;
  return true;
}

/** Monsters that are not met as foes (no experience, nothing to fight): the bestiary leaves them out. */
export const isBeast = (kind: MobKind): boolean => (MOBS[kind]?.exp ?? 0) > 0 || (MOBS[kind]?.maxLvl ?? 0) > 0;

/** What the hero sees on their floor: monsters (the bestiary) and the things lying in view (their looks). True if anything was new. */
export function sees(mem: GrowMem, world: World, hero: Hero, visible: readonly boolean[]): boolean {
  const floor = world.floors[hero.depth];
  if (!floor) return false;
  let news = false;
  for (const mob of floor.mobs) {
    if (!visible[mob.pos] || mob.hp <= 0 || (mob as Mob).image || !isBeast(mob.kind)) continue;
    const known = mem.beasts[mob.kind];
    if (!known) {
      mem.beasts[mob.kind] = { first: hero.depth, kills: 0, hit: 0 };
      news = true;
    } else if (!known.first) {
      known.first = hero.depth;
      news = true;
    }
  }
  for (const heap of floor.heaps) {
    if (!visible[heap.pos] || (heap.kind !== 'heap' && heap.kind !== 'forSale')) continue;
    for (const item of heap.items) if (seeLook(mem, world, item.kind)) news = true;
  }
  return news;
}

/** The hero arrives on a depth: a snapshot for «by depth», and the chronicle's line when it is the deepest yet. */
export function arrives(mem: GrowMem, hero: Hero, turn: number): boolean {
  const entry = descent(hero.depth, turn, mem.chronicle);
  if (entry) mem.chronicle.push(entry);
  const first = !mem.depths.some((d) => d.depth === hero.depth);
  if (first) mem.depths.push({ depth: hero.depth, lvl: hero.lvl, ht: hero.ht, str: hero.str });
  return !!entry || first;
}

/* ---------- the store ---------- */

/** The run a record belongs to is the rest of its key: «pd-grow:<seed>:<id>». */
export const growKeyInfo = (key: string): { run: string } | null => (key.startsWith(GROW_PREFIX) ? { run: key.slice(GROW_PREFIX.length) } : null);

export class GrowStore {
  constructor(private readonly storage: StorageLike | null) {}

  load(run: string): GrowMem {
    try {
      const raw = this.storage?.getItem(GROW_PREFIX + run);
      if (!raw) return emptyMem();
      const saved = JSON.parse(raw) as Partial<GrowMem>;
      if (saved?.v !== 1) return emptyMem();
      // (A record of an earlier build may hold notes and marks the player wrote: they are no more, and are left out.)
      const { fresh, had, looks, uses, beasts, chronicle, depths, at } = saved;
      return { ...emptyMem(), ...(fresh ? { fresh } : {}), ...(had ? { had } : {}), ...(looks ? { looks } : {}), ...(uses ? { uses } : {}), ...(beasts ? { beasts } : {}), ...(chronicle ? { chronicle } : {}), ...(depths ? { depths } : {}), at: at ?? 0 };
    } catch {
      return emptyMem();
    }
  }

  /** A refused cache write must not erase the other slots' chronicles. The game save may reclaim space via savestore. */
  save(run: string, mem: GrowMem): boolean {
    const s = this.storage;
    if (!s) return false;
    mem.at = Date.now();
    const text = JSON.stringify(mem);
    const key = GROW_PREFIX + run;
    try {
      s.setItem(key, text);
      return true;
    } catch {
      return false;
    }
  }

  /** One run per save slot. Older unscoped records stay available until their first resume. */
  prune(run: string, slot = ''): void {
    const s = this.storage;
    if (!s) return;
    try {
      const prefix = GROW_PREFIX + memoryPrefix(slot);
      if (slot) {
        for (const key of this.keys()) {
          if (key.startsWith(prefix) && key !== GROW_PREFIX + run) s.removeItem(key);
        }
        return;
      }
      const others = this.keys()
        .filter((k) => !k.startsWith(GROW_PREFIX + '@') && k !== GROW_PREFIX + run)
        .map((key) => ({ key, at: (JSON.parse(s.getItem(key) ?? '{}') as { at?: number }).at ?? 0 }))
        .sort((a, b) => b.at - a.at);
      for (const old of others.slice(MAX_RUNS - 1)) s.removeItem(old.key);
    } catch {
      // Nothing to prune.
    }
  }

  forget(run: string): void {
    try {
      this.storage?.removeItem(GROW_PREFIX + run);
    } catch {
      // Gone anyway.
    }
  }

  private keys(): string[] {
    const s = this.storage;
    const out: string[] = [];
    if (!s) return out;
    try {
      for (let i = 0; i < s.length; i++) {
        const k = s.key(i);
        if (k?.startsWith(GROW_PREFIX)) out.push(k);
      }
    } catch {
      // Nothing to list.
    }
    return out;
  }
}

/* ---------- the memory of the run being played ---------- */

type Listener = () => void;

export class Grow {
  private store = new GrowStore(null);
  private run = '';
  private timer: ReturnType<typeof setTimeout> | null = null;
  private mem: GrowMem = emptyMem();
  private readonly listeners = new Set<Listener>();
  /** Bumped by every change: screens that cache can tell. */
  version = 0;

  setStore(store: GrowStore): void {
    this.store = store;
  }

  /** The run being played (null before one is bound). */
  where(): string | null {
    return this.run || null;
  }

  /** Brings the run's record up; the run left is saved first. `fresh`: a run just begun, any record under its key is stale. */
  bind(run: string, fresh: boolean, slot = ''): void {
    const scoped = memoryPrefix(slot) + run;
    if (scoped === this.run && !fresh) return;
    this.flush();
    this.run = scoped;
    this.lights.clear();
    this.store.prune(scoped, slot);
    if (fresh) {
      this.store.forget(scoped);
      if (slot) this.store.forget(run);
      this.mem = emptyMem();
    } else {
      this.mem = this.store.load(scoped);
      if (slot && !this.mem.at) {
        const old = this.store.load(run);
        if (old.at) {
          this.mem = old;
          if (this.store.save(scoped, old)) this.store.forget(run);
        }
      }
    }
    this.version++;
    this.changed();
  }

  get data(): GrowMem {
    return this.mem;
  }

  onChange(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Something changed in the memory: screens are told, the store is written in a moment. */
  touch(): void {
    this.version++;
    this.changed();
    this.saveSoon();
  }

  private changed(): void {
    for (const l of this.listeners) l();
  }

  flush(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.run) this.store.save(this.run, this.mem);
  }

  private saveSoon(): void {
    if (this.timer !== null) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.run) this.store.save(this.run, this.mem);
    }, 1500);
  }

  /* — what the screens ask — */

  isFresh(world: World, item: Item): boolean {
    return this.mem.fresh.includes(itemKey(world, item));
  }

  /** Things a point of strength just made light enough (a feather by their strength until the first look): this session only. */
  private lights = new Set<Item>();

  setLight(items: readonly Item[]): void {
    this.lights = new Set(items);
    this.version++;
  }

  isLight(item: Item): boolean {
    return this.lights.has(item);
  }

  /** The whole pack has been looked at: the fresh marks and the feathers go. */
  seenAll(): void {
    this.lights = new Set();
    if (this.mem.fresh.length === 0) return;
    this.mem.fresh = [];
    this.touch();
  }

  seenItem(world: World, item: Item): void {
    const at = this.mem.fresh.indexOf(itemKey(world, item));
    if (at < 0) return;
    this.mem.fresh.splice(at, 1);
    this.touch();
  }
}

export const grow = new Grow();
