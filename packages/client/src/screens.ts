import {
  type Action, BACKPACK_SIZE, balanceTargets, kitTargets, scrollTargets, isBroken, isIdentified, type Hero, inBag, type HeroClass, type Item, itemDef, itemPrice, type ItemRef,
  heroStr, itemAt, itemSprite, type ItemKind, levelKnown, maxExp, type MobKind, SUBCLASSES, visiblyCursed, type World, CLASS_ARMOR_OF,
} from '@pd/core';
import { audio } from './audio';
import { adjacentFoes, backpackMustClose, gearDrops, keepsOpen, type Place, resolveDrop, SNAP_BACK_MS } from './bagflow';
import { seenEnemies } from './sight';
import { haptic } from './telegram';
import { chooseQuickslot, quickItem, quickUse } from './quickslot';
import { BADGES, type BadgeId, badgeText, earnedBadges, markBadgesSeen, unseenBadges } from './badges';
import { BUFF_ICONS, type BuffName } from './hud';
import { capitalize, locale, t } from './i18n';
import { WORDS } from './placetext';
import { I } from './i18n-info';
import { P } from './i18n-photo';
import { knowLine, wasteLine } from './infolines';
import { slotMarks } from './growth';
import { gi, enchantRgb, glyphRgb } from './growicons';
import { grow } from './growmem';
import { G } from './i18n-grow';
import { CHIPS, chipOf, type ChipId, chipCounts, chipsRow, type SortId, sortFresh } from './growchips';
import { compareBlock } from './growcard';
import { chargesOf, isKnown, itemInfo, itemName, plainName, strengthOf, wearOf } from './itemtext';
import { mart } from './mart';
import { labelWords } from './labels';
import { confirmRisky, drinkRisk, enchantLossChance, equipRisk, hasMagic, targetEffect } from './riskyuse';
import { quality } from './quality';
import { countChallenges } from './challenge-info';
import type { RunRecord } from './rankings';
import { type Assets, type CharSprite, heroSprite } from './sprites';
import type { LogLine } from './view';

/*
 * DOM windows over the game, in the design system's markup (docs/design/system):
 * a window has a head with a title and a cross, then text, then its actions,
 * the main one red and first, the dangerous ones last behind a line.
 */

const root = document.getElementById('overlay')!;
/** Heroes in avatars.png and in the heroes strip, in this order. */
export const AVATAR: Readonly<Record<HeroClass, number>> = { warrior: 0, mage: 1, rogue: 2, huntress: 3 };

let assets: Assets | null = null;

/** The sprite sheets portraits are cut from. */
export function setAssets(loaded: Assets): void {
  assets = loaded;
}

/** A monster's sprite (the sheet and its animations), once the assets have loaded: the dialogue frames of questui.ts are cut from it. */
export function mobSprite(kind: MobKind): CharSprite | undefined {
  return assets?.mobs[kind];
}

export type Child = Node | string | null | undefined | false;

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K, props: Partial<HTMLElementTagNameMap[K]> & { className?: string } = {}, ...children: Child[]
): HTMLElementTagNameMap[K] {
  const element = Object.assign(document.createElement(tag), props);
  for (const child of children) {
    if (child) element.append(child);
  }
  return element;
}

/** A button of the design system: '' secondary, 'primary' (one per window), 'danger', 'quiet', 'ally'. */
export function button(label: string, onClick: () => void, className = ''): HTMLButtonElement {
  const click = (): void => {
    audio.play('click');
    onClick();
  };
  return el('button', { className: `pd-button ${className}`.trim(), textContent: label, onclick: click });
}

/**
 * Lays out a window's actions as the design asks: the main one first, the
 * others two to a row, the dangerous ones last behind a line.
 */
function actions(primary: readonly HTMLElement[], secondary: readonly HTMLElement[], danger: readonly HTMLElement[] = []): HTMLElement {
  const box = el('div', { className: 'pd-actions' }, ...primary);
  // A label too long for half a row (Russian ones often are) takes a whole row.
  const short = (node: HTMLElement): boolean => (node.textContent ?? '').length <= 11;
  for (let i = 0; i < secondary.length; i++) {
    const node = secondary[i]!;
    const next = secondary[i + 1];
    if (next && short(node) && short(next)) {
      box.append(el('div', { className: 'pd-row' }, node, next));
      i++;
    } else {
      box.append(node);
    }
  }
  if (danger.length > 0) box.append(el('div', { className: 'pd-danger-zone' }, ...danger));
  return box;
}

/** What closes the window open now, by its cross, a tap beside it or Telegram's back button. */
let closer: (() => void) | null = null;

root.addEventListener('pointerdown', (event) => {
  if (event.target === root && closer) {
    audio.play('click');
    closer();
  }
});

export function show(content: HTMLElement, onClose: (() => void) | null, bare = false): void {
  closer = onClose;
  root.replaceChildren(content);
  root.classList.add('open');
  root.classList.toggle('bare', bare);
  sprites(content);
  windowListener?.(onClose !== null);
}

let windowListener: ((closable: boolean) => void) | null = null;

/** Told whenever a window is put up: whether it can be closed (Telegram's back button closes it on the title screen). */
export function onWindow(listener: (closable: boolean) => void): void {
  windowListener = listener;
}

export function hideOverlay(): void {
  closer = null;
  root.classList.remove('open', 'bare');
  root.replaceChildren();
}

export function overlayOpen(): boolean {
  return root.classList.contains('open');
}

/** A window over the map (not the title's bare screen): the map beneath needs fewer frames. */
export function windowOverMap(): boolean {
  return root.classList.contains('open') && !root.classList.contains('bare');
}

/** Closes the open window the way its cross would; false if it has none. */
export function closeOverlay(): boolean {
  if (!overlayOpen()) return false;
  if (closer) closer();
  else return false;
  return true;
}

/** Sets --ix/--iy (items.png, badges.png: 8 a row) and --bx/--by (buffs.png: 18 a row) from data-i and data-b. */
export function sprites(scope: ParentNode): void {
  scope.querySelectorAll<HTMLElement>('[data-i]').forEach((node) => {
    const i = Number(node.dataset.i);
    node.style.setProperty('--ix', String(i % 8));
    node.style.setProperty('--iy', String(Math.floor(i / 8)));
  });
  scope.querySelectorAll<HTMLElement>('[data-b]').forEach((node) => {
    const b = Number(node.dataset.b);
    node.style.setProperty('--bx', String(b % 18));
    node.style.setProperty('--by', String(Math.floor(b / 18)));
  });
}

function closeButton(onClose: () => void): HTMLButtonElement {
  return el('button', {
    className: 'pd-close',
    ariaLabel: t.close,
    onclick: () => {
      audio.play('click');
      onClose();
    },
  });
}

interface WindowOptions {
  title?: string;
  /** A line under the title. */
  sub?: string;
  /** An item slot or a portrait before the title. */
  icon?: HTMLElement | null;
  /** The cross; a window without one wants an answer. */
  onClose?: () => void;
  narrow?: boolean;
  className?: string;
}

/** A window: the head (icon, title, cross), then the body. */
export function windowOf(options: WindowOptions, ...body: Child[]): HTMLElement {
  // A giver's dialogue (part 13): the designer's frame, the portrait in its niche, the name and the role in their own type.
  const dialog = options.className?.split(' ').includes('fl-dialog') === true;
  // A place's card (part 13): its icon, and its name in the card's own type.
  const place = options.className?.split(' ').includes('fl-place-window') === true;
  const head =
    (options.title || options.icon || options.onClose) &&
    el(
      'header',
      { className: `pd-window-head${dialog ? ' fl-dialog-head' : ''}` },
      options.icon,
      el(
        'div',
        { className: 'pd-titles' },
        options.title && el('h2', { className: `pd-heading${dialog ? ' fl-dialog-name' : ''}${place ? ' fl-place-name' : ''}`, textContent: options.title }),
        options.sub && el('span', { className: `pd-note${dialog ? ' fl-dialog-role' : ''}`, textContent: options.sub }),
      ),
    );
  const box = el(
    'section',
    { className: `pd-window${options.narrow ? ' narrow' : ''}${options.className ? ` ${options.className}` : ''}` },
    head,
    ...body,
  );
  box.setAttribute('role', options.onClose ? 'dialog' : 'alertdialog');
  if (options.onClose) box.append(closeButton(options.onClose));
  return box;
}

export const info = (text: string, className = 'pd-info'): HTMLElement => el('p', { className, textContent: text });

/* Portraits */

/**
 * The first frame of a character's sprite, up to three times its size, on a
 * small canvas; for a hero, `row` is the armour's tier, as on the map.
 */
export function portrait(kind: MobKind | HeroClass, row = 0, skin?: string): HTMLElement {
  const box = el('div', { className: 'pd-portrait' });
  const sprite = assets && (kind in assets.heroes ? heroSprite(assets, kind as HeroClass, skin) : assets.mobs[kind as MobKind]);
  if (!sprite) return box;
  const { sheet } = sprite;
  const frame = sprite.anims.idle.frames[0] ?? 0;
  const canvas = el('canvas', { width: sheet.w, height: sheet.h });
  const scale = Math.max(1, Math.min(3, Math.floor(52 / Math.max(sheet.w, sheet.h))));
  canvas.style.width = `${sheet.w * scale}px`;
  canvas.style.height = `${sheet.h * scale}px`;
  const ctx = canvas.getContext('2d')!;
  const sy = (Math.floor(frame / sheet.cols) + row) * sheet.h;
  ctx.drawImage(sheet.image, (frame % sheet.cols) * sheet.w, sy, sheet.w, sheet.h, 0, 0, sheet.w, sheet.h);
  box.append(canvas);
  return box;
}

/** A health bar of the design system; `v` from 0 to 1. */
export function healthBar(hp: number, ht: number, text = true): HTMLElement {
  const bar = el('div', { className: `pd-bar${hp <= ht / 4 ? ' low' : ''}` }, text && el('span', { className: 'pd-bar-text', textContent: `${Math.max(0, hp)}/${ht}` }));
  bar.style.setProperty('--v', String(Math.max(0, Math.min(1, hp / ht))));
  return bar;
}

/* Item slots */

export function itemIcon(world: World, item: Item): HTMLElement {
  const icon = el('i', { className: 'pd-item' });
  icon.dataset.i = String(itemSprite(item, world.run.labels));
  return icon;
}

/** A sprite of the design system's own (--spr-*), at a size in CSS pixels. */
function picture(sprite: string, width?: number, height?: number): HTMLElement {
  const node = el('i', { className: 'pd-icon' });
  node.style.backgroundImage = `var(--spr-${sprite})`;
  if (width) node.style.width = `${width}px`;
  if (height) node.style.height = `${height}px`;
  return node;
}

/** An item's description, its curse set apart as a warning. */
function described(lines: readonly string[]): HTMLElement[] {
  return lines.filter(Boolean).map((line) =>
    line === t.cursedInfo ? el('p', { className: 'pd-callout cursed', textContent: line })
    : line === t.tooHeavy ? el('p', { className: 'pd-callout bad', textContent: line })
    : info(line));
}

interface SlotOptions {
  onClick?: () => void;
  /** Worn: the equipment row. */
  equipped?: boolean;
  hero?: Hero;
  /** An empty equipment place: the silhouette of what goes there (items.png 5, 6, 7). */
  placeholder?: number;
}

/** The order the feathers of a point of strength turn over in, 40 ms apart (reset when the pack is drawn). */
let featherOrder = 0;

/** A 52×52 slot: the sprite and up to three corner labels (level, strength, quantity). */
export function slot(world: World, item: Item | undefined, options: SlotOptions = {}): HTMLElement {
  if (!item) {
    if (options.placeholder !== undefined) {
      const icon = el('i', { className: 'pd-item' });
      icon.dataset.i = String(options.placeholder);
      return el('div', { className: 'pd-slot placeholder' }, icon);
    }
    return el('div', { className: 'pd-slot empty' });
  }
  // ItemSlot: the curse and the level only once they are known (Item.visiblyCursed, visiblyUpgraded).
  const cursed = visiblyCursed(item);
  const node = el('button', {
    className: `pd-slot${options.equipped ? ' equipped' : ''}${cursed ? ' cursed' : ''}`,
    ariaLabel: capitalize(itemName(world, item)),
  });
  node.append(itemIcon(world, item));
  const charges = chargesOf(item);
  if (charges !== null) {
    node.append(el('span', { className: 'pd-qty', textContent: charges }));
  } else if (item.qty > 1) {
    node.append(el('span', { className: 'pd-qty', textContent: String(item.qty) }));
  }
  // Part 11, corners: the level («?» while hidden), the strength, one mark at the bottom left (growth.ts slotMarks).
  const marks = options.hero
    ? slotMarks(world, options.hero, item, { fresh: grow.isFresh(world, item), light: grow.isLight(item) })
    : null;
  if (marks) {
    if (marks.level) node.append(el('span', { className: `pd-lvl ${marks.level.tone}`, textContent: marks.level.text }));
  } else if (item.level !== 0 && levelKnown(item)) {
    node.append(el('span', { className: `pd-lvl ${item.level > 0 ? 'up' : 'down'}`, textContent: `${item.level > 0 ? '+' : '−'}${Math.abs(item.level)}` }));
  }
  // WndBag's durability bars: how worn an upgraded item is; a broken one's level is struck through (it works as +0).
  const wear = wearOf(world, item);
  if (wear) {
    node.append(durabilityBar(wear.left, wear.max));
    markWear(node);
  }
  // ItemSlot's top right: the strength it wants, or the typical one with a «?» while its level is unknown.
  if (marks) {
    if (marks.strength && !options.equipped) {
      const { heft, light, text } = marks.strength;
      const tag = el('span', { className: `pd-tag${heft === 'heavy' ? ' bad' : ''}${light ? ' light fl-str-flip' : ''}`, textContent: text });
      if (light) {
        tag.style.setProperty('--k', String(featherOrder++));
        node.classList.add('fl-moment');
      }
      node.append(tag);
    }
    if (marks.mark) {
      const tint = marks.mark === 'enchant' && marks.enchant ? enchantRgb(marks.enchant) : marks.mark === 'glyph' ? glyphRgb() : undefined;
      const mark = gi(marks.mark, 8, 2, tint);
      mark.classList.add('fl-mark');
      node.append(mark);
      if (marks.mark === 'new') node.classList.add('fl-new');
    }
  } else {
    const strength = strengthOf(item);
    if (strength && !options.equipped) {
      const { str, known } = strength;
      node.append(el('span', { className: 'pd-tag', textContent: known ? String(str) : `${str}?` }));
    }
    if (cursed) node.append(gi('cursed', 8, 2));
  }
  if (options.hero && inQuickslot(options.hero, item)) node.append(el('span', { className: 'pd-mark quick' }));
  node.onclick = () => {
    audio.play('click');
    options.onClick?.();
  };
  return node;
}

/** The row of a hero's sprite sheet: the tier of the armour worn. */
export const armorTier = (hero: Hero): number => (hero.armor ? itemDef(hero.armor.kind).tier ?? 0 : 0);

/**
 * The design system's durability bar (PD.durability): filled in 2px steps, «low» at a quarter or less,
 * «broken» when worn out; its slot is marked so the corner digits rise above it.
 */
export function durabilityBar(left: number, max: number, big = false): HTMLElement {
  const bar = el('i', { className: `pd-dur${big ? ' big' : ''}` });
  const steps = big ? 40 : 21;
  const share = max > 0 ? Math.max(0, Math.min(1, left / max)) : 0;
  bar.style.setProperty('--v', String(left <= 0 ? 0 : Math.max(1 / steps, Math.round(share * steps) / steps)));
  bar.classList.toggle('low', left > 0 && share <= 0.25);
  bar.classList.toggle('broken', left <= 0);
  return bar;
}

/** A slot holding a durability bar lifts its corner digits; a broken one dims and strikes its level. */
export function markWear(node: HTMLElement): void {
  const bar = node.querySelector(':scope > .pd-dur');
  if (!bar) return;
  node.classList.add('has-dur');
  node.classList.toggle('broken', bar.classList.contains('broken'));
}

/** An item's description, its curse and weight set apart as warnings, and how worn it is under its numbers. */
function describedItem(world: World, hero: Hero, item: Item): HTMLElement[] {
  // How near a thing carried is to being known (a count, nothing hidden), and what a meal would waste (infolines.ts).
  // See the trade-off before spending either a turn in the pack or gold at a shop.
  const compared = compareBlock(hero, item, world);
  const extra = [knowLine(world, hero, item), compared, itemDef(item.kind).category === 'food' && inPack(hero, item) ? wasteLine(hero, item) : null].filter((n): n is HTMLElement => n !== null);
  const lines = itemInfo(world, hero, item);
  // The comparison already gives the first paragraph's numbers and shortage. Don't bury the
  // actions below duplicate text on a phone. Keep a known curse in view above the comparison.
  const base = described(compared ? lines.slice(1).filter((line) => line !== t.tooHeavy && line !== t.probablyTooHeavy && line !== t.cursedInfo) : lines);
  const nodes = compared
    ? [...(visiblyCursed(item) ? described([t.cursedInfo]) : []), ...extra, ...base]
    : [...base.slice(0, 1), ...extra, ...base.slice(1)];
  const wear = wearOf(world, item);
  if (!wear) return nodes;
  const line = el('div', { className: `pd-durability${wear.left > 0 && wear.left / wear.max <= 0.25 ? ' low' : ''}` },
    info(t.durability(wear.left, wear.max)), durabilityBar(wear.left, wear.max, true));
  const after = [line, ...(wear.left <= 0 ? [el('p', { className: 'pd-callout broken', textContent: t.brokenInfo })] : [])];
  return [nodes[0]!, ...after, ...nodes.slice(1)].filter(Boolean);
}

/** Whether the item is in the hero's pack (a thing for sale or lying on the floor is not). */
const inPack = (hero: Hero, item: Item): boolean => hero.items.includes(item);

/** A window title for an item: a broken item's level struck through rather than its name saying «broken». */
function titleFor(world: World, item: Item, box: HTMLElement): void {
  if (!isBroken(item) || item.level <= 0 || !levelKnown(item)) return;
  const heading = box.querySelector('.pd-heading');
  if (!heading) return;
  heading.textContent = `${capitalize(plainName(world, item))} `;
  heading.append(el('span', { className: 'pd-lvl-broken', textContent: `+${item.level}` }));
}

/** The item is the one the quickslot shows. */
const inQuickslot = (hero: Hero, item: Item): boolean => quickItem(hero) === item;

/* Menu */

export interface MenuOptions {
  onResume(): void;
  onHelp(): void;
  onBadges(): void;
  onJournal(): void;
  onSettings(): void;
  onMart(): void;
  onTreat(): void;
  /** The camera (photo mode); absent where there is no map to photograph. */
  onPhoto?: () => void;
  /** How this run counts (labels.ts) as a chip, and the rest of the subtitle («Daily dungeon · d7»); absent in co-op. */
  run?: { label: ReturnType<typeof labelWords>; sub: string };
  expedition?: HTMLElement;
  /** Sends the co-op session's log with a word from the player; absent alone. */
  onReport?: () => void;
  onExit(): void;
}

/**
 * The run label's chip (`.pd-runtag`): «counts» green, «repeat» blue, «own seed» purple, «not counted» grey; the full
 * meaning is its title and its aria-label.
 */
export function runTag(label: ReturnType<typeof labelWords>): HTMLElement {
  const ix = { counted: 0, repeat: 1, custom: 2, local: 3 }[label.kind];
  const cls = { counted: 'ranked', repeat: 'replay', custom: 'seed', local: 'unranked' }[label.kind];
  const dot = el('i');
  dot.style.setProperty('--ix', String(ix));
  const tag = el('span', { className: `pd-runtag ${cls}`, title: label.note }, dot, label.word);
  tag.setAttribute('aria-label', label.note);
  return tag;
}

export function showMenu(options: MenuOptions): void {
  const box = windowOf(
    { title: t.menu, onClose: options.onResume, narrow: true },
    el(
      'div',
      { className: 'pd-menu-list' },
      button(t.resume, options.onResume, 'primary'),
      options.expedition,
      el('div', { className: 'pd-row' }, button(t.meta.journal, options.onJournal), button(t.help, options.onHelp)),
      el('div', { className: 'pd-row' }, button(t.badges, options.onBadges), button(t.mart, options.onMart)),
      options.onPhoto
        ? el('div', { className: 'pd-row' }, button(t.meta.settings, options.onSettings), button(P.camera, options.onPhoto))
        : button(t.meta.settings, options.onSettings),
      options.onReport && button(t.reportProblem, options.onReport, 'quiet'),
      button(t.treat, options.onTreat, 'quiet'),
      button(t.toMenu, options.onExit, 'quiet'),
    ),
  );
  // The subtitle: the chip, then where the run is.
  if (options.run) box.querySelector('.pd-titles')?.append(el('span', { className: 'pd-sub pd-menu-sub' }, runTag(options.run.label), options.run.sub));
  show(box, options.onResume);
}

/* Badges */

/** WndBadges: every badge, the ones earned bright, new ones with a golden dot; a tap tells what each is for. */
export function showBadges(onClose: () => void): void {
  const earned = earnedBadges();
  const fresh = unseenBadges();
  markBadgesSeen();
  const big = el('i', { className: 'pd-badge big' });
  const name = el('span', { className: 'pd-badge-name' });
  const detail = el('div', { className: 'pd-badge-detail' }, big, name);
  const select = (id: BadgeId, image: number, node: HTMLElement | null): void => {
    big.className = 'pd-badge big';
    big.dataset.i = String(image);
    big.classList.toggle('dim', !earned.has(id));
    name.textContent = badgeText(id);
    detail.classList.toggle('locked', !earned.has(id));
    grid.querySelectorAll('.selected').forEach((n) => n.classList.remove('selected'));
    node?.classList.add('selected');
    sprites(detail);
  };
  const grid = el('div', { className: 'pd-grid c6' });
  for (const badge of BADGES) {
    const icon = el('i', { className: `pd-badge${earned.has(badge.id) ? '' : ' dim'}` });
    icon.dataset.i = String(badge.image);
    const node = el('button', { className: `pd-slot${fresh.has(badge.id) ? ' new' : ''}`, ariaLabel: badgeText(badge.id) }, icon);
    node.onclick = () => {
      audio.play('click');
      select(badge.id, badge.image, node);
    };
    grid.append(node);
  }
  // «Patron of the arts», outside the original's badges: for a tip or the patronage.
  if (mart.maecenas) {
    const node = el('button', { className: 'pd-slot', ariaLabel: t.maecenas }, el('i', { className: 'pd-offer-badge patron' }));
    node.onclick = () => {
      audio.play('click');
      grid.querySelectorAll('.selected').forEach((n) => n.classList.remove('selected'));
      node.classList.add('selected');
      big.className = 'pd-offer-badge patron';
      name.textContent = t.maecenas;
      detail.classList.remove('locked');
    };
    grid.append(node);
  }
  const first = BADGES.find((b) => fresh.has(b.id)) ?? BADGES.find((b) => earned.has(b.id)) ?? BADGES[0]!;
  show(
    windowOf(
      { title: t.badges, sub: t.badgesCount(earned.size, BADGES.length), onClose },
      el('div', { className: 'pd-scroll' }, grid),
      detail,
    ),
    onClose,
  );
  select(first.id, first.image, grid.children[BADGES.indexOf(first)] as HTMLElement);
}

/* Hero */

export interface HeroOptions {
  hero: Hero;
  /** Pixel-Mart's «Look» rows, if the shop is there. */
  looks?: HTMLElement;
  /** The look the hero wears, for their portrait. */
  skin?: string;
  buffs: ReadonlyArray<{ name: BuffName; turns?: number }>;
  /** Opens the feed of the last wounds (feedui.ts); a row under the health. */
  onFeed?: () => void;
  /** The hero's passport (growhero.ts, part 11): the numbers «since the start of the run» and what is worn; without it, the old rows stand. */
  passport?: HTMLElement;
  onClose(): void;
}

export function stats(rows: ReadonlyArray<readonly [string, string, string?]>): HTMLElement {
  return el(
    'dl',
    { className: 'pd-stats' },
    ...rows.map(([label, value, tone]) => el('div', {}, el('dt', { textContent: label }), el('dd', { className: tone ?? '', textContent: value }))),
  );
}

/** WndHero: the hero's numbers and what currently ails or helps them. */
export function showHero(options: HeroOptions): void {
  const { hero } = options;
  const buffs = options.buffs.map((buff) => {
    const icon = el('i');
    icon.dataset.b = String(BUFF_ICONS[buff.name]);
    const text = buff.turns ? `${t.buffs[buff.name]} (${t.turnsLeft(buff.turns)})` : t.buffs[buff.name];
    return el('div', { className: 'pd-row' }, el('span', { className: 'pd-buff' }, icon), info(text));
  });
  show(
    windowOf(
      {
        // (The passport has the portrait and the class in its own head.)
        title: options.passport ? G.passport.title : t.heroTitle(hero.subclass ? capitalize(t.subclasses[hero.subclass]) : t.classes[hero.heroClass], hero.lvl),
        icon: options.passport ? null : portrait(hero.heroClass, armorTier(hero), options.skin),
        onClose: options.onClose,
      },
      options.passport ?? stats([
        [t.strength, String(hero.str)],
        [t.health, `${Math.max(0, hero.hp)}/${hero.ht}`],
        [t.experience, `${hero.exp}/${maxExp(hero)}`],
        [t.goldLabel, String(hero.gold), 'gold'],
        [t.slain, String(hero.kills)],
      ]),
      options.onFeed && button(t.input.feed.open, options.onFeed, 'quiet'),
      el('h3', { className: 'pd-heading', textContent: t.conditions }),
      ...(buffs.length > 0 ? buffs : [info(t.noConditions, 'pd-note')]),
      options.looks && el('h3', { className: 'pd-subhead', textContent: t.looksTitle }),
      options.looks,
    ),
    options.onClose,
  );
}

/* Shops */

export interface TradeOptions {
  world: World;
  hero: Hero;
  item: Item;
  price: number;
  /** The price without the ring of haggler, when the ring is known: shown struck through beside the price asked. */
  was?: number;
  onBuy(): void;
  onClose(): void;
}

/** WndTradeItem for a shop's ware: what it is, and what it costs. */
export function showTrade(options: TradeOptions): void {
  const { world, hero, item, price } = options;
  const short = hero.gold < price;
  const buy = button(t.buyFor(price), () => {
    options.onBuy();
    options.onClose();
  }, 'primary');
  buy.disabled = short;
  const head = windowOf(
    { title: capitalize(itemName(world, item)), icon: slot(world, item, { hero }), onClose: options.onClose },
    // A long description scrolls; the price and «Buy» stay in reach.
    el('div', { className: 'pd-scroll pd-stack' }, ...describedItem(world, hero, item)),
    actions([buy], []),
    options.was !== undefined && options.was > price ? info(WORDS.haggled(Math.round((1 - price / options.was) * 100)), 'pd-note center pd-haggle') : null,
    info(t.yourGold(hero.gold), 'pd-note center'),
  );
  titleFor(world, item, head);
  const titles = head.querySelector('.pd-titles')!;
  // The ring of haggler, known: what the ware would cost without it, struck through, and then what it costs.
  if (options.was !== undefined && options.was > price) titles.append(el('span', { className: 'pd-price-was', textContent: String(options.was) }));
  titles.append(el('span', { className: `pd-price${short ? ' short' : ''}`, textContent: String(price) }));
  show(head, options.onClose);
}

export interface SellOptions {
  world: World;
  hero: Hero;
  onSell(index: number): void;
  onClose(): void;
}

/** Shopkeeper.sell: what the pack is worth to him, item by item. */
export function showSell(options: SellOptions): void {
  const { world, hero } = options;
  const cards = hero.items.flatMap((item, index) => {
    const price = itemPrice(item, world.known.includes(item.kind));
    if (price <= 0) return [];
    return [
      el(
        'div',
        { className: 'pd-reward' },
        slot(world, item, { hero }),
        el('div', { className: 'pd-reward-name', textContent: capitalize(itemName(world, item)) }),
        el('div', { className: 'pd-reward-desc' }),
        button(t.sellFor(price), () => options.onSell(index), 'danger small'),
      ),
    ];
  });
  show(
    windowOf(
      { title: capitalize(t.mobs.shopkeeper), icon: portrait('shopkeeper'), onClose: options.onClose },
      info(cards.length > 0 ? t.sellInfo : t.nothingToSell, 'pd-speech'),
      cards.length > 0 && el('div', { className: 'pd-scroll' }, el('div', { className: 'pd-rewards' }, ...cards)),
      info(t.yourGold(hero.gold), 'pd-note center'),
    ),
    options.onClose,
  );
}

/* Quests */

export interface QuestOptions {
  world: World;
  hero: Hero;
  /** Who is speaking: the sad ghost or the old wandmaker. */
  who: MobKind;
  text: string;
  /** Rewards on offer, one of which the hero may take. */
  offers?: readonly Item[];
  onChoose?(index: number): void;
  /** Answers to give instead of just closing (WndQuest's buttons), each closing the window. */
  answers?: ReadonlyArray<{ label: string; onAnswer(): void }>;
  onClose(): void;
}

/** A word with a quest giver (WndQuest, WndSadGhost, WndWandmaker): portrait, name, speech, rewards or answers. */
export function showQuest(options: QuestOptions): void {
  const { hero, offers = [] } = options;
  // The rewards are shown for what they are.
  const world = { ...options.world, known: [...options.world.known, ...offers.map((item) => item.kind)] };
  const card = (item: Item, index: number): HTMLElement =>
    el(
      'div',
      { className: 'pd-reward' },
      slot(world, item, { hero }),
      el('div', { className: 'pd-reward-name', textContent: capitalize(itemName(world, item)) }),
      el('div', { className: 'pd-reward-desc', textContent: itemInfo(world, hero, item).join(' ') }),
      button(t.take, () => {
        options.onChoose?.(index);
        options.onClose();
      }, offers.length === 1 ? 'primary small' : 'small'),
    );
  const answers = options.answers ?? [];
  // A question wants an answer: no cross. The first answer is the yes.
  const answerRow =
    answers.length > 0 &&
    // One above the other, the yes first, so a long answer is never cut off.
    el(
      'div',
      { className: 'pd-confirm-actions' },
      ...answers.map((answer, i) =>
        button(answer.label, () => {
          answer.onAnswer();
          options.onClose();
        }, i === 0 ? 'primary' : 'quiet')),
    );
  const box = windowOf(
    { title: capitalize(t.mobs[options.who]), icon: portrait(options.who), onClose: answers.length > 0 ? undefined : options.onClose },
    // The words and the rewards scroll on a short screen; the answers stay in reach below.
    el('div', { className: 'pd-scroll pd-stack' }, info(options.text, 'pd-speech'), offers.length > 0 && el('div', { className: 'pd-rewards' }, ...offers.map(card))),
    answerRow,
  );
  show(box, answers.length > 0 ? null : options.onClose);
}

/* The Amulet of Yendor */

/**
 * AmuletScene: the Amulet in hand, «Let's call it a day» ends the run as won; «I'm not done yet»
 * goes on (up to the surface, for the happy end). With its words the first time it is taken;
 * from the backpack («End the game») only the question.
 */
export function showAmulet(world: World, hero: Hero, withText: boolean, onEnd: () => void, onStay: () => void): void {
  const amulet = hero.items.find((item) => item.kind === 'quest.amulet');
  const box = windowOf(
    { title: t.items['quest.amulet'], icon: slot(world, amulet, { hero }) },
    withText && info(t.amuletText, 'pd-speech'),
    info(t.amuletWayUp, 'pd-note'),
    el(
      'div',
      { className: 'pd-confirm-actions' },
      button(t.amuletEnd, () => {
        hideOverlay();
        onEnd();
      }, 'primary'),
      button(t.amuletStay, () => {
        hideOverlay();
        onStay();
      }, 'quiet'),
    ),
  );
  show(box, null);
}

/* Examine */

export interface InfoExtras {
  /** A portrait or an item slot beside the title. */
  icon?: HTMLElement;
  /** A creature's health, as a bar under its name. */
  health?: readonly [number, number];
  /** Classes of the window (a place's card: `fl-place-window`). */
  className?: string;
}

/** A few lines about something looked at (the examine tool's windows). */
export function showInfo(title: string, lines: readonly string[], onClose: () => void, extras: InfoExtras = {}): void {
  const box = windowOf(
    { title: capitalize(title), icon: extras.icon, onClose, ...(extras.className ? { className: extras.className } : {}) },
    ...described(lines),
  );
  if (extras.health) box.querySelector('.pd-titles')!.append(healthBar(extras.health[0], extras.health[1]));
  show(box, onClose);
}

/* The blacksmith */

export interface ReforgeOptions {
  world: World;
  hero: Hero;
  text: string;
  /** The blacksmith's word as the dialogue draws it (questui.ts: a portrait frame, a typewriter): in place of the plain portrait and text. */
  talk?: { icon: HTMLElement; speech: HTMLElement; sub?: string };
  onReforge(first: ItemRef, second: ItemRef): void;
  onClose(): void;
}

/**
 * WndBlacksmith: two items of one kind become one, a level better. Rather
 * than picking two items one after the other, each possible pair is offered
 * at once: the better item, and what would be melted down with it.
 */
export function showReforge(options: ReforgeOptions): void {
  const { world, hero } = options;
  const owned: Array<{ ref: ItemRef; item: Item }> = [
    ...(hero.weapon ? [{ ref: 'weapon' as ItemRef, item: hero.weapon }] : []),
    ...(hero.armor ? [{ ref: 'armor' as ItemRef, item: hero.armor }] : []),
    ...hero.items.map((item, index) => ({ ref: index as ItemRef, item })),
  ].filter(({ item }) => {
    const category = itemDef(item.kind).category;
    // Blacksmith.verify: he works only with what is identified.
    return (category === 'weapon' || category === 'armor' || category === 'wand' || category === 'ring') &&
      isIdentified(world, item) && item.level >= 0 && item.kind !== 'weapon.pickaxe';
  });
  const pairs: Array<{ first: ItemRef; second: ItemRef; better: Item; worse: Item }> = [];
  owned.forEach((a, i) => {
    for (const b of owned.slice(i + 1)) {
      if (a.item.kind !== b.item.kind) continue;
      // What is melted down comes from the pack.
      const [keep, melt] = typeof b.ref !== 'number' || (typeof a.ref === 'number' && a.item.level < b.item.level) ? [b, a] : [a, b];
      if (typeof melt.ref !== 'number') continue;
      const better = keep.item.level >= melt.item.level ? keep.item : melt.item;
      pairs.push({ first: keep.ref, second: melt.ref, better, worse: better === keep.item ? melt.item : keep.item });
    }
  });
  const card = (pair: (typeof pairs)[number]): HTMLElement =>
    el(
      'div',
      { className: 'pd-reward' },
      el('div', { className: 'pd-reforge' }, slot(world, pair.better, { hero }), el('span', { className: 'pd-reforge-arrow' }), slot(world, pair.worse, { hero })),
      el('div', { className: 'pd-reward-name', textContent: capitalize(itemName(world, pair.better)) }),
      el('div', { className: 'pd-reward-desc', textContent: t.reforgePair(itemName(world, pair.better), itemName(world, pair.worse)) }),
      button(t.reforge, () => {
        options.onReforge(pair.first, pair.second);
        options.onClose();
      }, pairs.length === 1 ? 'primary small' : 'small'),
    );
  show(
    windowOf(
      { title: capitalize(t.mobs.blacksmith), ...(options.talk?.sub ? { sub: options.talk.sub } : {}), icon: options.talk?.icon ?? portrait('blacksmith'), onClose: options.onClose, ...(options.talk ? { className: 'fl-smith-window fl-dialog' } : {}) },
      el(
        'div',
        { className: 'pd-scroll pd-stack' },
        options.talk?.speech ?? info(options.text, 'pd-speech'),
        pairs.length === 0 ? info(t.nothingToReforge, 'pd-note') : el('div', { className: 'pd-rewards pd-reforges' }, ...pairs.map(card)),
      ),
    ),
    options.onClose,
  );
}

/* Small windows */

/** The tip on a level's sign (Sign.read): no cross, a tap anywhere closes it. */
export function showSign(text: string, onClose: () => void): void {
  const sign = el('div', { className: 'pd-sign' }, info(t.signTitle, 'pd-note'), info(text));
  show(sign, onClose);
  sign.onclick = () => {
    audio.play('click');
    onClose();
  };
}

/** An extra answer under the two of a confirmation. `then`: the confirmed action follows (a «don't ask again» does the action too). */
export interface ConfirmExtra {
  label: string;
  onPress: () => void;
  then?: boolean;
}

export interface ConfirmOptions {
  /** More answers under the others, such as «Throw it instead». */
  extras?: readonly ConfirmExtra[];
  /** The action wants a hold of this many ms (a run being replaced): a tap fills a bar and does nothing else. */
  hold?: number;
  /** The action is no danger: a plain button rather than a red one. */
  calm?: boolean;
}

/**
 * Hold to confirm: while a finger (or Space / Enter) stays down the fill climbs in 12 steps over `ms` (3 with reduced
 * motion); letting go early empties it at once; at the top the button turns, says «Replaced», and the action follows 300 ms
 * later. A bare tap only makes the hint under the row blink.
 */
function holdButton(label: string, ms: number, done: () => void, className: string, hint: HTMLElement): HTMLButtonElement {
  const fillBar = el('span', { className: 'pd-hold-fill' });
  fillBar.setAttribute('aria-hidden', 'true');
  const text = el('span', { className: 'pd-hold-text', textContent: label });
  const node = el('button', { className: `pd-button hold ${className}`.trim() }, fillBar, text);
  node.style.setProperty('--p', '0');
  node.setAttribute('aria-label', label);
  node.setAttribute('aria-description', t.safe.verbs.holdHint);
  const steps = quality.reducedMotion ? 3 : 12;
  let step = 0;
  let timer = 0;
  let finished = false;
  const stop = (): void => {
    if (finished) return;
    window.clearInterval(timer);
    timer = 0;
    step = 0;
    node.classList.remove('holding');
    node.style.setProperty('--p', '0');
    text.textContent = label;
  };
  const tick = (): void => {
    step++;
    node.style.setProperty('--p', String(step / steps));
    if (step < steps) {
      audio.play('tick', 1 + (step / steps) * 0.6, 0.4);
      return;
    }
    window.clearInterval(timer);
    finished = true;
    node.classList.remove('holding');
    node.classList.add('done');
    text.textContent = t.safe.verbs.replaced;
    audio.play('click');
    window.setTimeout(done, 300);
  };
  const begin = (): void => {
    if (timer || finished) return;
    node.classList.add('holding');
    text.textContent = t.safe.verbs.holding;
    timer = window.setInterval(tick, ms / steps);
  };
  node.addEventListener('pointerdown', begin);
  for (const event of ['pointerup', 'pointerleave', 'pointercancel', 'blur'] as const) node.addEventListener(event, stop);
  node.addEventListener('keydown', (event) => {
    if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault();
      begin();
    }
  });
  node.addEventListener('keyup', stop);
  // A bare click (a tap, a screen reader, a script) does nothing: the hold is the confirmation; the hint blinks once.
  node.addEventListener('click', (event) => {
    event.preventDefault();
    hint.classList.remove('blink');
    void hint.offsetWidth;
    hint.classList.add('blink');
  });
  return node;
}

/**
 * A question with two answers (Chasm.heroJump's WndOptions and the rest): a quiet cancel at the left sized to its word, the
 * action at the right as a verb; more answers under a rule, a whole row each (`options.extras`, the «don't ask again» of
 * `never`). `onClose` runs on any answer first.
 */
export function showConfirm(
  title: string, text: string, yes: string, no: string, onYes: () => void, onClose: () => void,
  /** A third answer under the others: «don't ask again». */
  never?: { label: string; onPress: () => void },
  options: ConfirmOptions = {},
): void {
  const tone = options.calm ? 'primary' : 'danger';
  const doIt = (): void => {
    onClose();
    onYes();
  };
  const hint = options.hold ? el('p', { className: 'pd-hold-hint', textContent: t.safe.holdFor((options.hold / 1000).toFixed(1)) }) : null;
  // The hold button is the window's one action; a plain answer is red only if it is a danger.
  const answer = hint ? holdButton(yes, options.hold!, doIt, 'danger', hint) : button(yes, doIt, tone);
  const extras: ConfirmExtra[] = [...(options.extras ?? []), ...(never ? [{ ...never, then: true }] : [])];
  show(
    windowOf(
      { narrow: true, className: 'pd-confirm2' },
      el('h2', { className: 'pd-heading center', textContent: title }),
      info(text, 'pd-info center'),
      el('div', { className: 'pd-confirm-row' }, button(no, onClose, 'quiet'), answer),
      hint,
      extras.length > 0 && el(
        'div',
        { className: 'pd-confirm-more' },
        ...extras.map((extra) => button(extra.label, () => {
          onClose();
          extra.onPress();
          if (extra.then) onYes();
        })),
      ),
    ),
    onClose,
  );
}

/** The help's controls: the button each line is about, and which line of the help text it is. */
const CONTROLS: ReadonlyArray<{ sprite?: string; item?: number; w: number; h: number; line?: number }> = [
  { sprite: 'target', w: 16, h: 16, line: 0 },
  { sprite: 'tool-backpack', w: 14, h: 15, line: 1 },
  { item: 31, w: 16, h: 16, line: 3 },
  { sprite: 'tool-search', w: 12, h: 12, line: 4 },
  { sprite: 'tool-wait', w: 12, h: 12, line: 5 },
  { sprite: 'tool-info', w: 8, h: 12, line: 6 },
  { sprite: 'map-all', w: 12, h: 12 },
  { sprite: 'menu', w: 6, h: 5 },
];
/** The rest of the help text: tips rather than controls. */
const TIPS = [11, 2, 7, 8, 9, 10];

/** The help: «Controls», each line beside the button it is about, and «Tips»; only the list scrolls. */
export function showHelp(onClose: () => void): void {
  const controls = el(
    'ul',
    { className: 'pd-tips' },
    ...CONTROLS.map((control) => {
      let glyph: HTMLElement;
      if (control.item !== undefined) {
        glyph = el('i', { className: 'pd-item' });
        glyph.dataset.i = String(control.item);
      } else {
        glyph = picture(control.sprite!);
        glyph.style.setProperty('--w', String(control.w));
        glyph.style.setProperty('--h', String(control.h));
      }
      const text = control.sprite === 'map-all' ? t.input.path.help : control.line === undefined ? t.helpHud : t.helpText[control.line] ?? '';
      return el('li', { className: 'pd-tip' }, el('span', { className: 'pd-tip-ico' }, glyph), info(text));
    }),
  );
  const tips = el('ul', { className: 'pd-tips plain' }, ...TIPS.map((i) => el('li', { className: 'pd-tip' }, info(t.helpText[i] ?? ''))));
  const scroll = el('div', { className: 'pd-scroll' }, controls);
  const tabs = el('div', { className: 'pd-tabs' });
  tabs.setAttribute('role', 'tablist');
  const tab = (label: string, list: HTMLElement): HTMLButtonElement => {
    const node = el('button', { className: 'pd-tab', textContent: label });
    node.setAttribute('role', 'tab');
    node.onclick = () => {
      audio.play('click');
      for (const other of tabs.children) other.setAttribute('aria-selected', String(other === node));
      scroll.replaceChildren(list);
      scroll.scrollTop = 0;
      sprites(scroll);
    };
    return node;
  };
  const first = tab(t.helpControls, controls);
  first.setAttribute('aria-selected', 'true');
  const second = tab(t.helpTips, tips);
  second.setAttribute('aria-selected', 'false');
  tabs.append(first, second);
  show(windowOf({ title: t.help, onClose }, tabs, scroll), onClose);
}

/** The log's history: every message kept, newest last, depths marked. */
export function showHistory(lines: readonly LogLine[], onClose: () => void): void {
  const list = el('div', { className: 'pd-history' });
  let depth = -1;
  for (const line of lines) {
    if (line.depth !== undefined && line.depth !== depth) {
      depth = line.depth;
      list.append(el('div', { className: 'pd-depth-mark', textContent: t.newDepth(depth) }));
    }
    const row = el('div', { className: `pd-log-line ${line.tone ?? ''}`.trim(), textContent: line.text });
    if ((line.count ?? 1) > 1) row.append(el('span', { className: 'pd-n', textContent: `×${line.count}` }));
    list.append(row);
  }
  const scroll = el('div', { className: 'pd-scroll' }, list);
  show(windowOf({ title: t.history, onClose }, scroll), onClose);
  scroll.scrollTop = scroll.scrollHeight;
}

/* The end of a run */

export interface EndOptions {
  victory: boolean;
  title: string;
  /** What befell the hero: where and by what. */
  cause: string;
  /** What that cause means, and what the pack held (deathcopy.ts): a line each, under the cause. */
  notes?: readonly string[];
  /** One actionable clue from the hero's last stand, never shown on a win. */
  lesson?: string;
  /** How the run counted — «counts», «repeat», «not counted» — and what that means for the boards (labels.ts). */
  label?: ReturnType<typeof labelWords>;
  hero: { name: string; heroClass: HeroClass; lvl: number; depth: number; gold: number; kills: number };
  /** The hero as he stood at the end, dressed (a hero card, herocard.ts); without it the old class portrait stands in. */
  card?: HTMLElement;
  onRestart: () => void;
  restartLabel: string;
  onExit: () => void;
  /** The run's place among this device's best, if it made the table. */
  place?: number | null;
  /** The run's score. */
  score: number;
  /** How the server scored it (rankui.ts rankingBlock). */
  ranking?: HTMLElement;
  /** The growth card of part 11 (growend.ts): «was → is», the best worn, the finds. */
  growth?: HTMLElement;
  /** The ways to share the result (shareButton). */
  share?: readonly ShareChoice[];
  /** Opens the boards; absent without checked runs. */
  onBoards?: () => void;
  /** «What happened»: opens the feed of the last wounds, and comes back here when it is closed. */
  onWhat?: () => void;
}

/** The end of a run: the whole party fell, or it won. */
export function showRunEnd(options: EndOptions): void {
  const { hero } = options;
  const avatar = el('i');
  avatar.style.setProperty('--av', String(AVATAR[hero.heroClass]));
  const rows: Array<readonly [string, string, string?]> = [
    [t.statDepth, String(hero.depth)],
    [t.statLevel, String(hero.lvl)],
    [t.goldLabel, String(hero.gold), 'gold'],
    [t.slain, String(hero.kills)],
    [t.scoreLabel, options.score.toLocaleString(locale), 'ally'],
  ];
  show(
    el(
      'section',
      { className: `pd-window pd-runend${options.victory ? ' win' : ''}` },
      // Everything above the buttons scrolls on a short screen, so «Again», «Boards» and «Menu» always stay in reach.
      el(
        'div',
        { className: 'pd-scroll' },
        el('h2', { className: 'pd-display', textContent: options.title }),
        // Under the title: how the run counted, as a chip with its meaning beside it.
        options.label && el('div', { className: 'pd-runtag-line' }, runTag(options.label), el('span', { textContent: options.label.note })),
        options.cause && el('p', { className: 'pd-cause', textContent: options.cause }),
        !options.victory && options.lesson && el('p', { className: 'pd-info center' },
          el('span', { className: 'pd-gold', textContent: t.safe.death.lesson.title + ': ' }), options.lesson),
        ...(options.notes ?? []).filter(Boolean).map((note) => el('p', { className: 'pd-info center pd-note', textContent: note })),
        options.place && !options.ranking ? el('p', { className: 'pd-info center pd-gold', textContent: options.place === 1 ? t.newRecord : t.rankPlace(options.place) }) : null,
        el(
          'div',
          { className: `pd-runend-hero${options.card ? ' card' : ''}` },
          options.card ?? el('div', { className: 'pd-avatar' }, avatar),
          el('div', { className: 'pd-info', textContent: `${hero.name} · ${t.classes[hero.heroClass]}` }),
        ),
        options.growth,
        stats(rows),
        options.ranking,
      ),
      actions(
        [button(options.restartLabel, options.onRestart, 'primary')],
        [
          ...(options.onWhat ? [button(t.input.feed.deathLink, options.onWhat)] : []),
          ...(options.share?.length ? [shareButton(options.share)] : []),
          ...(options.onBoards ? [button(t.ranked.title, options.onBoards)] : []),
        ],
      ),
      button(t.toMenu, options.onExit, 'quiet'),
    ),
    null,
  );
}

/** A way to share a result: a story, a chat, a link. */
export interface ShareChoice {
  label: string;
  run(): void;
}

/** «Share»: one way, at once; several, and it opens into a row of them in its place. */
export function shareButton(choices: readonly ShareChoice[], label = t.shareResult, className = ''): HTMLElement {
  if (choices.length === 1) return button(label, () => choices[0]!.run(), className);
  const node = button(label, () => {
    node.replaceWith(el('div', { className: 'pd-row pd-share-row' }, ...choices.map((choice) => button(choice.label, () => choice.run()))));
  }, className);
  return node;
}

/** A window with only a word in it, while something is on its way (a new run from the server). */
export function showWaiting(text: string): void {
  show(el('section', { className: 'pd-window narrow pd-waiting' }, el('p', { className: 'pd-info center', textContent: text })), null);
}

/** Rankings: the best runs on this device; `latest` is highlighted. */
export function showRankings(records: readonly RunRecord[], onClose: () => void, latest?: string): void {
  const ranks = el('div', { className: 'pd-ranks' });
  records.forEach((record, i) => {
    const face = el('i', { className: 'pd-rank-face' });
    face.style.setProperty('--av', String(AVATAR[record.heroClass]));
    const what = record.won ? `★ ${t.won}` : record.cause;
    ranks.append(
      el(
        'div',
        { className: `pd-rank${record.key === latest ? ' me' : ''}` },
        el('span', { className: 'pd-rank-n', textContent: String(i + 1) }),
        face,
        el(
          'span',
          { className: 'pd-rank-name', textContent: `${record.name} · ${t.classes[record.heroClass]}` },
          el('small', {
            textContent: `${t.levelShort} ${record.lvl} · ${t.depthShort(record.depth)}${what ? ` · ${what}` : ''}`,
          }),
        ),
        el('span', { className: 'pd-rank-score', textContent: record.score.toLocaleString(locale) }),
      ),
    );
  });
  show(
    windowOf(
      { title: t.rankings, onClose },
      records.length === 0 ? info(t.noRankings, 'pd-note') : el('div', { className: 'pd-scroll' }, ranks),
    ),
    onClose,
  );
}

/** Scrolls read on one thing the player picks. */
const TARGETED_SCROLLS = ['scroll.upgrade', 'scroll.enchantment', 'scroll.identify'] as const;

/* Backpack */

export interface BackpackOptions {
  world: World;
  hero: Hero;
  onAction(action: Action): void;
  /** Throw or zap the item at a cell the player picks next. */
  /** `at`: a pack slot, or something worn (a throw takes it off first). */
  onAim(at: number | 'weapon' | 'armor' | 'ring0' | 'ring1', kind: 'throw' | 'zap' | 'special'): void;
  onClose(): void;
  /**
   * WndBag's selector: the backpack with only what a scroll can be read on to tap (worn
   * things too); the rest dimmed. A tap reads the scroll on it.
   */
  pick?: { title: string; targets: readonly ItemRef[]; onPick(ref: ItemRef): void; onCancel(): void; /** What the panel says: what to tap (the scroll's by default). */ hint?: string };
}

/** What is chosen in the backpack: an item in the pack (by slot) or one worn. */
type BagChoice = Place;

/** The backpack's filters (design system v10): the rest dims but stays where it is. */
type BagFilter = ChipId;
/** The pack's order in the grid (growchips.ts): the game's own, or the new things first. Kept for the session. */
let bagSort: SortId = 'type';

/** The backpack open now, what is chosen in it and how it is filtered, so it can be drawn again as the world changes. */
let openBag: { options: BackpackOptions; choice: BagChoice | null; filter: BagFilter; adjacent: ReadonlySet<string> } | null = null;

/** The filter of a backpack that stepped aside for a question (a window over it), to put back with it. */
let pausedFilter: { hero: Hero; filter: BagFilter } | null = null;

/** Steps the backpack aside for a question; what it was filtered by is kept for its return. */
function pauseBag(): void {
  if (openBag) pausedFilter = { hero: openBag.options.hero, filter: openBag.filter };
  openBag = null;
}

/** The backpack is closed for good (the dungeon answers, or the player left). */
function closeBag(): void {
  // The pack was looked at: what was new in it is new no more, and the feathers of a point of strength have been seen.
  if (openBag) grow.seenAll();
  openBag = null;
  pausedFilter = null;
}

/** Whether the backpack (and not a question over it) is on screen. */
export function backpackOpen(): boolean {
  return openBag !== null && overlayOpen() && root.querySelector('.pd-window.bag') !== null;
}

/**
 * Draws the open backpack again (after an action that keeps it open, or anything that changed the pack). It closes instead
 * if the hero has gone or a foe has come next to them since it was drawn last (bagflow.ts mustClose): the player is not
 * left in a menu while something bites.
 */
export function refreshBackpack(world: World, hero: Hero): void {
  if (!openBag || !overlayOpen() || !root.querySelector('.pd-window.bag')) {
    closeBag();
    return;
  }
  const { options } = openBag;
  if (backpackMustClose(world, hero, openBag.adjacent)) {
    closeBag();
    options.onClose();
    return;
  }
  showBackpack({ ...options, world, hero }, openBag.choice);
}

/* Feedback in the backpack: what was just done, shown on the slots the next drawing makes (it is drawn anew after each action). */

type FxKind =
  /** A thing put on or taken off: the slot flashes gold with a shine. */
  | 'equip'
  /** A drop that landed: the slot bounces. */
  | 'land'
  /** An item used: its icon pops, the count ticks down; if it is gone, its icon pops and fades where it was. */
  | 'used'
  /** A flourish over the slot of the thing a scroll was read on, with a flash. */
  | 'plus'
  /** Part 11, the moments of truth (≤ 400 ms): the level ticks up with sparks, the face turns over, the rune is drawn, the curse shatters. */
  | 'upgrade'
  | 'reveal'
  | 'enchant'
  | 'uncurse';

interface BagFx {
  kind: FxKind;
  /** The item whose slot it is, as the core holds it (the world is changed in place, so it is the same object after the action). */
  item?: Item;
  text?: string;
  /** A moment that belongs to every thing of a kind (a kind learned), and, for an uncurse, the things that were cursed before it. */
  kindOf?: string;
  cursed?: readonly Item[];
  /** For a reveal: what the thing was called before (its «?» face). */
  was?: string;
  /** For a used item that is gone: its sprite and where its slot was among the loose ones. */
  sprite?: number;
  pos?: number;
  at: number;
}

/** How long (ms) a note of what was done lives on, over all the drawings that follow. */
const FX_MS = 600;
const NOTE_MS = 2600;
let bagFx: BagFx[] = [];
/** The result of the last action, said inside the backpack (the log is behind it). */
let bagNote: { text: string; at: number } | null = null;

const addFx = (fx: Omit<BagFx, 'at'>): void => {
  bagFx.push({ ...fx, at: performance.now() });
};

/** The things drawn as known-cursed the last time the pack was drawn (an uncurse shatters what has stopped being one). */
let lastCursed: Item[] = [];

/** What an item was called just before an action done in the pack (a scroll of identify read on it), for the face that turns over. */
const wasNames = new Map<Item, string>();

/**
 * A moment of truth for the pack (part 11): the item (or every item of a kind) and what happened to it. Shown on the slot when the pack
 * is open; when it is not, it is gone with its 400 ms. The open pack is drawn again at once to show it.
 */
export function bagMoment(kind: 'upgrade' | 'reveal' | 'enchant' | 'uncurse', item: Item | null, kindOf?: string): void {
  const was = item ? wasNames.get(item) : undefined;
  addFx({ kind, ...(item ? { item } : {}), ...(kindOf ? { kindOf } : {}), ...(was ? { was } : {}), ...(kind === 'uncurse' ? { cursed: lastCursed } : {}) });
  if (openBag && backpackOpen()) refreshBackpack(openBag.options.world, openBag.options.hero);
}

/** Says what happened in the backpack's own line, for a moment. */
export function bagSay(text: string): void {
  if (text) bagNote = { text, at: performance.now() };
}

/** Where an item is now: a pack slot, the weapon in hand, the armour, a ring; null if it is gone. */
function locate(hero: Hero, item: Item): BagChoice | null {
  const i = hero.items.indexOf(item);
  if (i >= 0) return { index: i };
  if (hero.weapon === item) return { worn: 'weapon' };
  if (hero.armor === item) return { worn: 'armor' };
  const ring = hero.rings.indexOf(item);
  return ring >= 0 ? { ring } : null;
}

/** An item's place among the loose ones of the grid (those not in another bag), or undefined. */
function loosePosition(hero: Hero, index: number): number | undefined {
  const item = hero.items[index];
  if (!item || inBag(hero, item)) return undefined;
  return hero.items.slice(0, index).filter((other) => !inBag(hero, other)).length;
}

/** What a scroll adds on the slot of the thing it was read on. */
function flourish(kind: ItemKind): string | undefined {
  return kind === 'scroll.upgrade' ? t.bagPlus : kind === 'scroll.identify' ? t.bagIdentified : kind === 'scroll.enchantment' ? t.bagEnchanted : undefined;
}

/**
 * An action done in the backpack that leaves it open (bagflow.ts keepsOpen): done, then the pack drawn anew with the thing it
 * was about still chosen (`follow`, or what a scroll was read on, or what was used if some is left), and the slots saying what
 * happened. `fx` is what the caller knows to say besides.
 */
function keepOpen(options: BackpackOptions, action: Action, follow?: Item | null, fx: Array<Omit<BagFx, 'at'>> = []): void {
  const { hero, world } = options;
  const used = action.type === 'use' ? hero.items[action.item] : undefined;
  const kind = used?.kind;
  const qty = used?.qty ?? 0;
  const sprite = used ? itemSprite(used, world.run.labels) : undefined;
  const pos = used && action.type === 'use' ? loosePosition(hero, action.item) : undefined;
  // A scroll read before (its kind learned by reading) and now used on what was chosen: the scroll is spoken of by the hero's pending one.
  const pending = action.type === 'scrollTarget' ? hero.pendingScroll : undefined;
  const target = action.type === 'use' && action.on !== undefined ? itemAt(hero, action.on) : action.type === 'scrollTarget' ? itemAt(hero, action.on) : undefined;
  if (target) {
    wasNames.set(target, itemName(world, target));
    window.setTimeout(() => wasNames.delete(target), 2000);
  }
  options.onAction(action);
  // A use the core refused changed nothing: nothing to celebrate.
  const spent = used !== undefined && (!hero.items.includes(used) || used.qty < qty);
  if (used && spent) addFx({ kind: 'used', item: used, sprite, pos });
  const text = kind && spent ? flourish(kind) : pending && !hero.pendingScroll ? flourish(pending.kind) : undefined;
  if (target && text) addFx({ kind: 'plus', item: target, text });
  for (const one of fx) addFx(one);
  const chosen = follow ?? target ?? (used && hero.items.includes(used) ? used : undefined);
  const choice = chosen ? locate(hero, chosen) : null;
  const frozen = openBag;
  if (frozen) frozen.choice = choice;
  // Drawn anew: from the open backpack, or (after a question, a pick) from the options in hand.
  if (frozen) refreshBackpack(world, hero);
  else showBackpack(options, choice);
}

/**
 * InventoryScroll.doRead for a scroll the party did not know: it was read and learned already (Hero.pendingScroll), and what to read
 * it on is asked now, in the selector a known scroll uses (the backpack with only what the scroll can act on to tap). A choice is
 * the scroll read on it (and the backpack stays open, as after a known scroll); backing out asks «Are you sure? The scroll will be
 * wasted» (confirmCancelation): yes gives the scroll up, no asks again. The pending scroll is part of the run, not of this window:
 * main.ts asks again whenever it is pending and no window is open (a reload, a window that went away).
 */
export function askPendingScroll(options: BackpackOptions): void {
  const { world, hero } = options;
  const pending = hero.pendingScroll;
  if (!pending) return;
  const targets = scrollTargets(world, hero, pending.kind);
  // Nothing to put back with the window memo: the run itself remembers.
  pickOrigin = null;
  const again = (): void => askPendingScroll(options);
  showBackpack({
    ...options,
    pick: {
      title: t.pickTitle[pending.kind],
      targets,
      onPick: (on) => askTarget(options, pending.kind, on, () => keepOpen(options, { type: 'scrollTarget', on }), again),
      onCancel: () => askWaste(options, again),
    },
  });
}

/** InventoryScroll.confirmCancelation. */
function askWaste(options: BackpackOptions, again: () => void): void {
  const F = t.scrollWaste;
  let given = false;
  pauseBag();
  // (The question closes itself before its yes is answered: the pick comes back only if it was a no.)
  showConfirm(F.title, F.text, F.yes, F.no, () => {
    given = true;
    closeBag();
    options.onAction({ type: 'scrollCancel' });
    options.onClose();
  }, () => {
    setTimeout(() => {
      if (!given) again();
    }, 0);
  });
}

/**
 * The window that is open now, as far as it can be put back: the backpack with its choice and filter, or a target being
 * picked (the item and the button of its panel that asked) — a pending pick is never lost to a turn of the phone, a reload
 * of the Mini App or a window that went away. A question asked in the middle of either (put on? upgrade?) is part of it.
 * Null: no such window.
 */
export type WindowState =
  | { w: 'bag'; choice: BagChoice | null; filter: BagFilter }
  | { w: 'pick'; index: number; button: number };

/** The item panel's last pressed button, and the one that opened the pick now. */
let lastUse: { index: number; button: number } | null = null;
let pickOrigin: { index: number; button: number } | null = null;

export function windowState(): WindowState | null {
  if (!overlayOpen()) return null;
  if (root.querySelector('.pd-window.bag.targeting')) return pickOrigin && pickOrigin.button >= 0 ? { w: 'pick', ...pickOrigin } : null;
  if (root.querySelector('.pd-window.bag') && openBag) return { w: 'bag', choice: openBag.choice, filter: openBag.filter };
  return null;
}

/** Puts a window back as it was (windowState); false if the item it is about is not what it was. */
export function reopenWindow(state: WindowState, options: BackpackOptions, kind?: ItemKind): boolean {
  if (state.w === 'pick') {
    const item = options.hero.items[state.index];
    if (!item || (kind && item.kind !== kind)) return false;
    showBackpack(options, { index: state.index });
    const { main, more } = itemActions({ ...options, item, index: state.index });
    const node = [...main, ...more][state.button];
    if (node instanceof HTMLButtonElement) node.click();
    return true;
  }
  if (state.choice && !chosenItem(options.hero, state.choice)) state = { ...state, choice: null };
  showBackpack(options, state.choice);
  if (openBag && state.filter !== 'all') {
    openBag.filter = state.filter;
    showBackpack(options, state.choice);
  }
  return true;
}

/** The item a choice points at, if it is still there. */
function chosenItem(hero: Hero, choice: BagChoice | null): Item | undefined {
  if (!choice) return undefined;
  if ('index' in choice) return hero.items[choice.index];
  if ('ring' in choice) return hero.rings[choice.ring];
  return (choice.worn === 'weapon' ? hero.weapon : hero.armor) ?? undefined;
}

/** Whether an item passes a chip (growchips.ts); a filter an older window memo kept («potions», «gear») counts as «all». */
function passes(filter: BagFilter, item: Item, world: World): boolean {
  return chipOf(filter, world, item, (one) => grow.isFresh(world, one));
}

/**
 * The backpack (WndBag) as one window (design system v10): the worn things and the key ring in
 * a row, the pack in a 5×4 grid, and the chosen item's panel — what it is, what can be done with
 * it — below (beside, on a wide screen), without leaving the backpack. Putting on, taking off,
 * dropping or setting a quick slot keeps it open; drinking, eating, reading, throwing and zapping
 * close it, for the dungeon to answer. Holding an item does its first action on release.
 */
export function showBackpack(options: BackpackOptions, choice: BagChoice | null = null): void {
  const { world, hero, pick } = options;
  featherOrder = 0;
  const targets = new Set((pick?.targets ?? []).map(String));
  const wanted: BagFilter = pick ? 'all'
    : openBag && openBag.options.hero === hero ? openBag.filter
    : pausedFilter && pausedFilter.hero === hero ? pausedFilter.filter
    : 'all';
  // (A window memo of an older build may name a filter that is no more.)
  const filter: BagFilter = CHIPS.includes(wanted) ? wanted : 'all';
  if (!pick) {
    openBag = { options, choice, filter, adjacent: new Set(adjacentFoes(world, hero)) };
    pausedFilter = null;
  }
  // A choice that no longer holds (the item went) is forgotten.
  if (!chosenItem(hero, choice)) choice = null;
  /** The slot drawn for each item, for the feedback of what was just done (bagFx). */
  const slotOf = new Map<Item, HTMLElement>();
  const choose = (next: BagChoice): void => {
    if (pick) {
      const ref: ItemRef = 'index' in next ? next.index : 'ring' in next ? (next.ring === 0 ? 'ring0' : 'ring1') : next.worn;
      if (targets.has(String(ref))) pick.onPick(ref);
      return;
    }
    showBackpack(options, next);
  };
  const same = (a: BagChoice | null, b: BagChoice): boolean => JSON.stringify(a) === JSON.stringify(b);
  /** The chosen item framed in gold; filtered out or no target, dimmed; a target, blinking. */
  const mark = (node: HTMLElement, ref: ItemRef, here: BagChoice, item: Item): HTMLElement => {
    if (node.tagName !== 'BUTTON') return node;
    slotOf.set(item, node);
    if (pick) node.classList.add(targets.has(String(ref)) ? 'can' : 'dim');
    else {
      if (same(choice, here)) node.classList.add('selected');
      if (!passes(filter, item, world)) node.classList.add('dim');
      const opts = { ...options, item, ...where(here) };
      holdToUse(node, () => firstActionName(opts), () => firstAction(opts));
      // What can be dragged: anything in the pack, and anything worn (to take it off).
      node.dataset.from = JSON.stringify(here);
    }
    node.dataset.drop = String(ref);
    return node;
  };
  // The backpack's own slots; keys go on the key ring, and other bags' contents in a row below.
  const entries = hero.items.map((item, index) => ({ item, index, bagged: inBag(hero, item) }));
  lastCursed = [...entries.map((entry) => entry.item), ...(hero.weapon ? [hero.weapon] : []), ...(hero.armor ? [hero.armor] : []), ...hero.rings].filter(visiblyCursed);
  const keys = entries.filter((entry) => itemDef(entry.item.kind).category === 'key');
  const looseOrder = entries.filter((entry) => !entry.bagged);
  const loose = bagSort === 'fresh' ? sortFresh(looseOrder, (entry) => grow.isFresh(world, entry.item)) : looseOrder;
  const bagged = entries.filter((entry) => entry.bagged && itemDef(entry.item.kind).category !== 'key');
  const grid = el('div', { className: 'pd-bag-grid' });
  for (let i = 0; i < Math.max(BACKPACK_SIZE, loose.length); i++) {
    const entry = loose[i];
    if (!entry) {
      const empty = el('div', { className: 'pd-slot empty' });
      empty.dataset.drop = 'pack';
      grid.append(empty);
      continue;
    }
    grid.append(mark(slot(world, entry.item, { hero, onClick: () => choose({ index: entry.index }) }), entry.index, { index: entry.index }, entry.item));
  }
  const coin = picture('coin', 16, 14);
  const close = pick ? pick.onCancel : (): void => {
    closeBag();
    options.onClose();
  };
  const head = el(
    'header',
    { className: 'pd-bag-head' },
    el('h2', { className: 'pd-heading', textContent: t.backpack }),
    // A foe in view while the pack is open: a small pulsing reminder that the dungeon is not waiting politely.
    seenEnemies(world, hero).length > 0 && el('span', { className: 'pd-bag-foe', role: 'status', textContent: t.bagFoe }),
    el('span', { className: 'pd-stat gold' }, coin, String(hero.gold)),
    el('span', { className: `pd-stat${hero.weakened > 0 ? ' weakened' : ''}`, title: hero.weakened > 0 ? t.buffs.weakness : '' }, el('span', { className: 'pd-stat-label', textContent: t.strength }), String(heroStr(hero))),
    closeButton(close),
  );
  // Filters, or in a scroll's choice the question and «cancel».
  const bar = pick
    ? el(
      'div',
      { className: 'pd-bag-target' },
      el('span', { textContent: pick.title }),
      button(t.cancel, pick.onCancel, 'quiet'),
    )
    : chipsRow({
      current: filter,
      sort: bagSort,
      counts: chipCounts(world, hero, (one) => grow.isFresh(world, one)),
      onFilter: (next) => {
        audio.play('click');
        if (openBag) openBag.filter = next;
        showBackpack(options, choice);
      },
      onSort: (next) => {
        audio.play('click');
        bagSort = next;
        showBackpack(options, choice);
      },
    });
  if (pick) bar.setAttribute('role', 'status');
  const worn = (item: Item | undefined, placeholder: number, ref: ItemRef, here: BagChoice): HTMLElement =>
    item
      ? mark(slot(world, item, { hero, equipped: true, onClick: () => choose(here) }), ref, here, item)
      : withDrop(slot(world, undefined, { hero, equipped: true, placeholder }), String(ref));
  // The key ring: how many keys there are; what they open is said on the map.
  const keyCount = keys.reduce((sum, entry) => sum + entry.item.qty, 0);
  const keyring = el(
    'div',
    { className: `pd-slot keys${keyCount ? '' : ' placeholder'}`, ariaLabel: t.keysCount(keyCount) },
    keyringIcon(),
    keyCount > 0 && el('span', { className: 'pd-qty', textContent: String(keyCount) }),
  );
  const equip = el(
    'div',
    { className: 'pd-bag-equip' },
    // Bare-handed after a monk's blow: the weapon's silhouette.
    worn(hero.weapon ?? undefined, 5, 'weapon', { worn: 'weapon' }),
    worn(hero.armor ?? undefined, 6, 'armor', { worn: 'armor' }),
    ...[0, 1].map((i) => worn(hero.rings[i], 7, i === 0 ? 'ring0' : 'ring1', { ring: i })),
    keyring,
  );
  const item = chosenItem(hero, choice);
  const panel = pick
    ? el('div', { className: 'pd-pick empty' }, info(pick.hint ?? t.pickTarget))
    : item && choice
      ? itemDetail({ ...options, item, ...where(choice) })
      : el(
        'div',
        { className: 'pd-pick empty' },
        info(t.bagHint),
        el(
          'div',
          { className: 'pd-hold-hint' },
          el('span', { className: 'pd-hold-demo' }, el('span', { className: 'pd-hold-label', textContent: t.drink }), el('span', { className: 'pd-slot holding' }, itemIconAt(57))),
          el('span', {}, el('b', { textContent: t.holdTitle }), ` ${t.holdText}`),
        ),
      );
  const side = el(
    'div',
    { className: 'pd-bag-side' },
    equip,
    grid,
    ...(bagged.length > 0
      ? [
          el('div', { className: 'pd-bagrow-title' }, info(t.inBags, 'pd-note')),
          el('div', { className: 'pd-bagrow' }, ...bagged.map(({ item: bagItem, index }) => mark(slot(world, bagItem, { hero, onClick: () => choose({ index }) }), index, { index }, bagItem))),
        ]
      : []),
  );
  // Where a dragged item is let go of to drop it on the floor (shown only while dragging).
  const away = el('div', { className: 'pd-bag-away', textContent: t.dragToDrop });
  away.dataset.drop = 'away';
  // The quick slots, as places to let a dragged item go (shown only while dragging).
  const wide = Boolean(document.querySelector('#ui.pd-wide'));
  const quicks = el('div', { className: 'pd-bag-quick' });
  for (const n of wide ? [0, 1] : [0]) {
    const held = quickItem(hero, n);
    const place = el('div', { className: 'pd-slot pd-quick-drop', ariaLabel: wide ? t.quickslotN(n + 1) : t.quickslotShort }, held ? itemIcon(world, held) : el('span', { className: 'pd-quick-bolt' }));
    place.dataset.drop = `quick${n}`;
    quicks.append(place, el('span', { className: 'pd-quick-name', textContent: wide ? t.quickslotN(n + 1) : t.quickslotShort }));
  }
  const dock = el('div', { className: 'pd-bag-dock' }, quicks, away);
  const note = bagNote && performance.now() - bagNote.at < NOTE_MS ? bagNote : null;
  const body = el('div', { className: 'pd-bag-body' }, side, panel);
  const box = el(
    'section',
    { className: `pd-window bag${pick ? ' targeting' : ''}${quality.light ? ' lite' : ''}` },
    head,
    bar,
    body,
    dock,
  );
  box.setAttribute('role', 'dialog');
  if (!pick) dragAndDrop(box, options);
  // What was just done, shown on the slots it was done to; the drawings that follow carry it on from where it stood.
  const floats = showFx(body, slotOf, grid, note);
  // Drawn again over itself (a choice, an action), it does not come in again.
  if (root.querySelector('.pd-window.bag')) box.classList.add('still');
  show(box, close);
  placeFloats(box, floats);
}

/** A flourish waiting to be set over a slot once the window is laid out. */
interface Float {
  node: HTMLElement;
  text: string;
  age: number;
}

/** Six sparks, scattered by fixed numbers (the same every time, so a drawing in the middle of one carries it on). */
const SPARKS: ReadonlyArray<readonly [number, number, number]> = [[-18, -22, 0], [-8, -28, 20], [4, -24, 0], [14, -30, 30], [22, -20, 10], [0, -16, 40]];
const SHARDS: ReadonlyArray<readonly [number, number, number]> = [[-20, 8, 0], [-12, 20, 20], [-4, 14, 0], [6, 24, 30], [14, 12, 10], [22, 22, 40], [0, 10, 50], [18, 16, 0]];

function burst(slotNode: HTMLElement, kind: 'fl-sparks' | 'fl-shatter', spec: ReadonlyArray<readonly [number, number, number]>): HTMLElement {
  const box = el('span', { className: kind });
  spec.forEach(([dx, dy, delay], k) => {
    const i = el('i');
    i.style.setProperty('--dx', `${dx}px`);
    i.style.setProperty('--dy', `${dy}px`);
    i.style.left = `${14 + ((k * 7) % 22)}px`;
    i.style.top = `${18 + ((k * 5) % 16)}px`;
    i.style.animationDelay = `calc(${delay}ms - var(--age, 0) * 1ms)`;
    box.append(i);
  });
  void slotNode;
  return box;
}
const shards = (slotNode: HTMLElement): HTMLElement => burst(slotNode, 'fl-shatter', SHARDS);

/** An upgrade or an enchantment shown on its slot: the number ticks, the rune is drawn, sparks fly, the slot flashes (once). */
function truth(node: HTMLElement, kind: 'upgrade' | 'enchant', age: number): void {
  node.classList.add('fl-moment');
  node.style.setProperty('--age', String(age));
  if (!node.classList.contains('fx-plus')) node.classList.add('fl-flashcell');
  if (kind === 'upgrade') node.querySelector('.pd-lvl')?.classList.add('fl-tickup');
  else node.querySelector('.fl-mark')?.classList.add('fl-runedraw');
  node.append(burst(node, 'fl-sparks', SPARKS));
}

/**
 * Applies the live feedback (bagFx) to the slots just drawn: classes on the slot the animation runs on, each started at its
 * age so a drawing in the middle of one carries it on instead of starting it over; the pack's note of the last result.
 */
function showFx(body: HTMLElement, slotOf: ReadonlyMap<Item, HTMLElement>, grid: HTMLElement, note: { text: string; at: number } | null): Float[] {
  const now = performance.now();
  // (Under reduced motion the highlight is held a little longer, so that it is seen: there is no movement to catch the eye.)
  const life = quality.reducedMotion ? 1200 : FX_MS;
  bagFx = bagFx.filter((fx) => now - fx.at < life);
  const floats: Float[] = [];
  for (const fx of bagFx) {
    const age = Math.round(now - fx.at);
    const node = fx.item ? slotOf.get(fx.item) : undefined;
    if (node) node.style.setProperty('--age', String(age));
    if (fx.kind === 'equip' && node) node.classList.add('fx-equip');
    else if (fx.kind === 'land' && node) node.classList.add('fx-land');
    else if (fx.kind === 'plus' && node) {
      node.classList.add('fx-plus');
      if (fx.text) floats.push({ node, text: fx.text, age });
    } else if (fx.kind === 'upgrade' || fx.kind === 'enchant') {
      if (node) truth(node, fx.kind, age);
    } else if (fx.kind === 'reveal') {
      const hit = fx.kindOf ? [...slotOf].filter(([item]) => item.kind === fx.kindOf).map(([, n]) => n) : node ? [node] : [];
      for (const n of hit) {
        n.classList.add('fl-moment', 'fl-reveal');
        n.style.setProperty('--age', String(age));
      }
    } else if (fx.kind === 'uncurse') {
      for (const item of fx.cursed ?? []) {
        const n = slotOf.get(item);
        if (!n || visiblyCursed(item)) continue;
        n.classList.add('fl-moment');
        n.style.setProperty('--age', String(age));
        n.append(shards(n));
      }
    } else if (fx.kind === 'used') {
      if (node) node.classList.add('fx-used');
      else if (fx.sprite !== undefined && fx.pos !== undefined && grid.children[fx.pos]) {
        // The last of a stack: its icon pops and fades where it was.
        const ghost = el('i', { className: 'pd-item pd-vanish' });
        ghost.dataset.i = String(fx.sprite);
        ghost.style.setProperty('--age', String(age));
        grid.children[fx.pos]!.append(ghost);
      }
    }
  }
  if (note) {
    const line = el('div', { className: 'pd-bag-note', textContent: note.text, role: 'status' });
    line.style.setProperty('--age', String(Math.round(now - note.at)));
    body.append(line);
  }
  return floats;
}

/** Sets the floating flourishes over their slots (a slot clips what rises out of it, so they live on the window). */
function placeFloats(box: HTMLElement, floats: readonly Float[]): void {
  const frame = box.getBoundingClientRect();
  for (const { node, text, age } of floats) {
    const at = node.getBoundingClientRect();
    if (at.width === 0) continue;
    const word = el('span', { className: 'pd-float', textContent: text });
    word.style.left = `${at.left - frame.left - box.clientLeft + at.width / 2}px`;
    word.style.top = `${at.top - frame.top - box.clientTop + at.height * 0.2}px`;
    word.style.setProperty('--age', String(age));
    box.append(word);
  }
}

/** Marks an empty place as somewhere a dragged item can be let go of. */
function withDrop(node: HTMLElement, key: string): HTMLElement {
  node.dataset.drop = key;
  return node;
}

/**
 * Dragging in the backpack: a weapon, armour or ring onto its place among the worn things puts
 * it on; a worn ring back into the pack takes it off; a known scroll of upgrade, enchantment or
 * identify onto an item reads it on that item; anything onto the strip at the bottom drops it.
 * While dragging, every place that would take the item is lit. A drag starts once the finger
 * has moved a little, so a tap still chooses and a hold still uses.
 */
function dragAndDrop(box: HTMLElement, options: BackpackOptions): void {
  const { world, hero } = options;
  const SLOP = 8;
  /** What letting go on a place does: an action for the dungeon, or setting a quick slot. */
  type Drop = { act: Action } | { quick: number };
  let drag: { from: BagChoice; item: Item; node: HTMLElement; x: number; y: number; ghost: HTMLElement | null; ok: Map<string, Drop> } | null = null;
  const reduced = (): boolean => quality.reducedMotion;
  /** What letting go of `from` on each place would do. */
  const dropsFor = (from: BagChoice, item: Item): Map<string, Drop> => {
    const drops = new Map<string, Drop>();
    const act = (action: Action): Drop => ({ act: action });
    // What is worn, back into the pack; what is in the pack, onto its place among the worn things.
    for (const [place, action] of gearDrops(hero, from, item)) drops.set(place, act(action));
    // The quick slots take what has a use (and on a phone there is one), worn things too (a stack of darts in the hand).
    const quickDrops = (): void => {
      if (!quickUse(item.kind)) return;
      const wide = Boolean(document.querySelector('#ui.pd-wide'));
      for (const n of wide ? [0, 1] : [0]) drops.set(`quick${n}`, { quick: n });
    };
    if (!('index' in from)) {
      quickDrops();
      return drops;
    }
    const index = from.index;
    const category = itemDef(item.kind).category;
    if (category === 'scroll' && isKnown(world, item) && (TARGETED_SCROLLS as readonly string[]).includes(item.kind)) {
      for (const ref of scrollTargets(world, hero, item.kind)) drops.set(String(ref), act({ type: 'use', item: index, on: ref }));
    }
    quickDrops();
    drops.set('away', act({ type: 'drop', item: index }));
    return drops;
  };
  /** Ends the drag: the places stop glowing; the ghost goes (or, `home`, flies back to where the item came from). */
  const end = (home?: HTMLElement): void => {
    const lifted = drag?.node;
    const ghost = drag?.ghost;
    box.classList.remove('dragging');
    box.querySelectorAll('.drop-ok, .drop-over').forEach((node) => node.classList.remove('drop-ok', 'drop-over'));
    drag = null;
    if (!ghost) return;
    const settle = (): void => {
      ghost.remove();
      lifted?.classList.remove('lifted');
      if (home) {
        home.classList.remove('fx-land');
        void home.offsetWidth;
        home.classList.add('fx-land');
      }
    };
    if (!home || reduced() || !home.isConnected) {
      settle();
      return;
    }
    // Not taken: it flies back to its slot.
    const at = home.getBoundingClientRect();
    ghost.style.transition = `transform ${SNAP_BACK_MS}ms cubic-bezier(0.2, 0.8, 0.3, 1)`;
    ghost.style.transform = `translate(${at.left + at.width / 2}px, ${at.top + at.height / 2}px) scale(1)`;
    window.setTimeout(settle, SNAP_BACK_MS + 20);
  };
  const placeAt = (x: number, y: number): HTMLElement | null => {
    const under = document.elementFromPoint(x, y);
    return (under?.closest('[data-drop]') as HTMLElement | null) ?? null;
  };
  box.addEventListener('pointerdown', (event) => {
    const node = (event.target as HTMLElement).closest<HTMLElement>('[data-from]');
    if (!node) return;
    const from = JSON.parse(node.dataset.from!) as BagChoice;
    const item = chosenItem(hero, from);
    if (!item) return;
    drag = { from, item, node, x: event.clientX, y: event.clientY, ghost: null, ok: dropsFor(from, item) };
  });
  box.addEventListener('pointermove', (event) => {
    if (!drag) return;
    if (!drag.ghost) {
      if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < SLOP) return;
      // It is a drag: no hold, no tap; the places that take it light up.
      drag.node.dispatchEvent(new Event('pointercancel'));
      drag.node.setPointerCapture?.(event.pointerId);
      const size = drag.node.getBoundingClientRect().width || 62;
      const ghost = el('div', { className: `pd-drag-ghost${quality.light ? ' lite' : ''}` }, slot(world, drag.item, { hero }));
      ghost.style.setProperty('--size', `${size}px`);
      sprites(ghost);
      document.body.append(ghost);
      drag.ghost = ghost;
      drag.node.classList.add('lifted');
      box.classList.add('dragging');
      haptic('tick');
      box.querySelectorAll<HTMLElement>('[data-drop]').forEach((place) => {
        if (drag!.ok.has(place.dataset.drop!)) place.classList.add('drop-ok');
      });
    }
    drag.ghost!.style.transform = `translate(${event.clientX}px, ${event.clientY}px) scale(1.1)`;
    const over = placeAt(event.clientX, event.clientY);
    box.querySelectorAll('.drop-over').forEach((place) => place !== over && place.classList.remove('drop-over'));
    if (over && drag.ok.has(over.dataset.drop!) && !over.classList.contains('drop-over')) over.classList.add('drop-over');
  });
  const release = (event: PointerEvent): void => {
    if (!drag?.ghost) {
      drag = null;
      return;
    }
    const placeNode = placeAt(event.clientX, event.clientY);
    const result = resolveDrop(drag.ok, placeNode?.dataset.drop);
    const node = drag.node;
    const dragged = drag.item;
    // The click that ends a drag is not a tap on the item.
    const swallow = (click: Event): void => {
      click.stopImmediatePropagation();
      click.preventDefault();
    };
    node.addEventListener('click', swallow, { capture: true, once: true });
    window.setTimeout(() => node.removeEventListener('click', swallow, { capture: true }), 50);
    if (result.type === 'snap') {
      end(node);
      return;
    }
    end();
    audio.play('click');
    const drop = result.value;
    if ('quick' in drop) {
      // Kept one tap away: the place it was let go on bounces; the pack is drawn again once that has been seen.
      chooseQuickslot(dragged.kind, drop.quick);
      haptic('success');
      if (placeNode) {
        placeNode.classList.add('fx-land');
        box.classList.add('landing');
      }
      window.setTimeout(() => {
        addFx({ kind: 'land', item: dragged });
        if (openBag) refreshBackpack(options.world, options.hero);
      }, reduced() ? 0 : 200);
      return;
    }
    const action = drop.act;
    const back = (): void => showBackpack(options, null);
    if (action.type === 'use') {
      // Reading a scroll: asked first what it will do to the item, then the dungeon answers; the backpack stays.
      const done = (): void => keepOpen(options, action);
      if (action.on !== undefined) askTarget(options, dragged.kind, action.on, done, back);
      else done();
      return;
    }
    const go = (): void => {
      if (keepsOpen(action)) {
        if (action.type === 'equip') haptic('success');
        keepOpen(options, action, dragged, [{ kind: 'equip', item: dragged }, { kind: 'land', item: dragged }]);
      } else {
        // A drop onto the floor: the dungeon answers.
        closeBag();
        options.onAction(action);
        options.onClose();
      }
    };
    if (action.type === 'equip') askEquip(dragged, options.world, options.hero, go, back, action.replace);
    else go();
  };
  box.addEventListener('pointerup', release);
  box.addEventListener('pointercancel', (event) => {
    if (event.target === box) end();
  });
}

/** The key ring's picture. */
function keyringIcon(): HTMLElement {
  const icon = el('i', { className: 'pd-icon' });
  icon.style.cssText = 'width:30px;height:30px;background-image:var(--spr-keyring)';
  return icon;
}

/** An items.png sprite on its own. */
function itemIconAt(sprite: number): HTMLElement {
  const icon = el('i', { className: 'pd-item' });
  icon.dataset.i = String(sprite);
  return icon;
}

/** Where a choice sits, as the item window's options say it. */
function where(choice: BagChoice): { index: number | null; ring?: number } {
  return 'index' in choice ? { index: choice.index } : 'ring' in choice ? { index: null, ring: choice.ring } : { index: null };
}

/**
 * Holding a slot (design system v10): after 0.4 s it lifts (`.holding`) with the action's name
 * above it; let go on it and the action is done, slide off and it is not. A short tap only chooses.
 */
function holdToUse(node: HTMLElement, name: () => string | null, act: () => void): void {
  let timer = 0;
  let held = false;
  let label: HTMLElement | null = null;
  const reset = (): void => {
    window.clearTimeout(timer);
    node.classList.remove('holding', 'charging');
    label?.remove();
    label = null;
  };
  node.addEventListener('pointerdown', () => {
    held = false;
    reset();
    const what = name();
    if (!what) return;
    // A pixel ring fills round the slot while the finger stays (game.css).
    node.classList.add('charging');
    timer = window.setTimeout(() => {
      held = true;
      node.classList.remove('charging');
      node.classList.add('holding');
      haptic('hit');
      label = el('span', { className: 'pd-hold-label', textContent: what });
      node.append(label);
    }, 400);
  });
  node.addEventListener('pointerleave', () => {
    held = false;
    reset();
  });
  node.addEventListener('pointercancel', () => {
    held = false;
    reset();
  });
  // The click that ends a hold does the action instead of choosing.
  node.addEventListener('click', (event) => {
    const was = held;
    held = false;
    reset();
    if (!was) return;
    event.stopImmediatePropagation();
    event.preventDefault();
    audio.play('click');
    act();
  }, { capture: true });
}

interface ItemOptions extends BackpackOptions {
  item: Item;
  /** Backpack slot, or null for equipped items. */
  index: number | null;
  /** For a worn ring: which of the two it is. */
  ring?: number;
}

/** The chosen item's panel: its picture and name («worn»), what it is, «drop» in the corner, and its actions. */
function itemDetail(options: ItemOptions): HTMLElement {
  const { world, hero, item, index } = options;
  const { main, more, danger } = itemActions(options);
  // A cursed thing one knows about: nothing urges putting it on (the callout says why).
  const knownCurse = visiblyCursed(item) && index !== null;
  if (knownCurse) main[0]?.classList.remove('primary');
  if (main[0]?.classList.contains('primary')) main[0].append(el('span', { className: 'pd-btn-sub', textContent: t.orHold }));
  const all = [...main, ...more];
  if (all.length % 2 === (main[0]?.classList.contains('primary') ? 0 : 1) && all.length > 0) all[all.length - 1]!.classList.add('wide');
  const title = el(
    'div',
    { className: 'pd-titles' },
    el('h3', { className: 'pd-heading', textContent: capitalize(itemName(world, item)) }),
    index === null && el('span', { className: 'pd-chip', textContent: t.wornChip }),
  );
  const drop = danger[0];
  drop?.classList.add('pd-pick-dropbtn');
  // Opening the card is looking at the thing: it is new no more.
  grow.seenItem(world, item);
  // A thing just identified turns its face over on the card (part 11, «the card», B): the «?» face goes edge-on, the real one comes.
  const turning = bagFx.find((fx) => fx.kind === 'reveal' && fx.was && (fx.item === item || fx.kindOf === item.kind) && performance.now() - fx.at < (quality.reducedMotion ? 1200 : FX_MS));
  let headRow: HTMLElement = el('div', { className: 'pd-pick-head' }, slot(world, item, { hero, equipped: index === null }), title, drop);
  if (turning) {
    const was = el('div', { className: 'pd-pick-head fl-face-was' }, el('div', { className: 'pd-slot' }, gi('unknown', 8, 3)), el('div', { className: 'pd-titles' }, el('h3', { className: 'pd-heading', textContent: capitalize(turning.was ?? '') })));
    headRow.classList.add('fl-face-is');
    const age = Math.round(performance.now() - turning.at);
    headRow = el('div', { className: 'fl-faces fl-reveal' }, was, headRow);
    headRow.style.setProperty('--age', String(age));
  }
  const box = el(
    'div',
    { className: 'pd-pick' },
    headRow,
    ...describedItem(world, hero, item),
    all.length > 0 && el('div', { className: 'pd-pick-actions' }, ...all),
  );
  box.setAttribute('aria-live', 'polite');
  titleFor(world, item, box);
  return box;
}

/** The name of an item's first action (drink, eat, read, put on...), if it has one. */
function firstActionName(options: ItemOptions): string | null {
  return itemActions(options).main[0]?.textContent ?? null;
}

/** Holding an item: its first action, done. */
function firstAction(options: ItemOptions): void {
  const first = itemActions(options).main[0];
  if (first instanceof HTMLButtonElement) first.click();
}

/**
 * Putting on what is not known not to be cursed asks first (riskyuse.ts): a cursed thing will not come off. `go` puts it
 * on; `back` is where a no returns to.
 */
function askEquip(item: Item, world: World, hero: Hero, go: (replace?: 0 | 1) => void, back: () => void, replace?: 0 | 1): void {
  const F = t.safe.ask;
  const category = itemDef(item.kind).category;
  // MissileWeapon.doEquip: «Do you really want to equip it as a melee weapon?»
  if (category === 'missile') {
    pauseBag();
    showConfirm(F.missileTitle, F.missileText, F.missileYes, F.missileNo, () => go(), back, undefined, { calm: true });
    return;
  }
  const risky = (which?: 0 | 1): void => {
    if (!confirmRisky.on || !equipRisk(item)) {
      go(which);
      return;
    }
    pauseBag();
    showConfirm(
      F.putOnTitle(itemName(world, item)), F.putOnText(t.items['scroll.identify'], t.items['scroll.removeCurse']), F.putOn, F.cancel, () => go(which), back,
      { label: F.putOnNever, onPress: () => confirmRisky.set(false) }, { calm: true },
    );
  };
  // Ring.doEquip: both hands full, WndOptions asks which ring comes off (a drop on a ring's place has said it already).
  if (category === 'ring' && hero.rings.length >= 2 && replace === undefined) {
    pauseBag();
    show(
      windowOf(
        { narrow: true, className: 'pd-confirm2' },
        el('h2', { className: 'pd-heading center', textContent: F.ringTitle }),
        info(F.ringText, 'pd-info center'),
        el('div', { className: 'pd-confirm-more' }, ...hero.rings.map((ring, i) => button(capitalize(itemName(world, ring)), () => risky(i === 0 ? 0 : 1)))),
        button(F.cancel, back, 'quiet'),
      ),
      back,
    );
    return;
  }
  risky(replace);
}

/**
 * An unknown potion with an enemy in sight asks first (riskyuse.ts): drink, cancel, or throw it instead. `back` is where
 * a no returns to (the backpack, or nothing when it was a quick slot).
 */
export function askDrink(world: World, hero: Hero, item: Item, drink: () => void, throwIt: () => void, back: () => void): void {
  if (!confirmRisky.on || !drinkRisk(world, hero, item)) {
    drink();
    return;
  }
  const F = t.safe.ask;
  pauseBag();
  showConfirm(
    F.drinkTitle(itemName(world, item)), F.drinkText, F.drink, F.cancel, drink, back,
    { label: F.drinkNever, onPress: () => confirmRisky.set(false) }, { calm: true, extras: [{ label: F.throwInstead, onPress: throwIt }] },
  );
}

/**
 * «Upgrade X?» before a scroll does for good what it does to the item picked: the scroll stays in the pack until the
 * answer is yes. Nothing is sent to the dungeon before it, so a cancel (or a window lost to a turn of the phone) spends
 * nothing: the core takes a scroll only with the action that reads it. `again` is where a no returns to.
 */
function askTarget(options: BackpackOptions, kind: ItemKind, on: ItemRef, go: () => void, again: () => void): void {
  const { world, hero } = options;
  const effect = confirmRisky.on ? targetEffect(kind) : undefined;
  const target = itemAt(hero, on);
  if (!effect || !target) {
    go();
    return;
  }
  const F = t.safe.target;
  const name = itemName(world, target);
  const never = { label: t.safe.ask.never, onPress: () => confirmRisky.set(false) };
  pauseBag();
  if (effect === 'upgrade') {
    // ScrollOfUpgrade: the enchantment may be driven out. The exact chance gives the level away, so it is told only when the level is known.
    const loss = levelKnown(target) ? enchantLossChance(target) : 0;
    const maybe = loss > 0 ? F.upgradeLoss(loss) : !levelKnown(target) && hasMagic(target) ? F.upgradeMaybe : '';
    showConfirm(F.upgradeTitle(name), F.upgradeText + maybe, F.upgrade, t.safe.ask.cancel, go, again, never, { calm: true });
    return;
  }
  showConfirm(
    F.enchantTitle(name), hasMagic(target) ? F.enchantReplace : F.enchantPlain, F.enchant, t.safe.ask.cancel, go, again, never, { calm: true },
  );
}

/**
 * WndBag's selector for an item's own action (the armour kit, the weightstone): the backpack with only what the item can act on
 * to tap; a tap does `done` with it, «cancel» goes back to the item. Returns what the item's button does.
 */
function chooseFrom(options: ItemOptions, index: number, title: string, hint: string, targets: readonly ItemRef[], done: (on: ItemRef) => void): () => void {
  const pick = (): void => {
    // The button of the item's panel that asked, for the window to come back after a reload (windowState).
    pickOrigin = lastUse;
    showBackpack({ ...options, pick: { title, hint, targets, onPick: done, onCancel: () => showBackpack(options, { index }) } });
  };
  return pick;
}

/** Weightstone.WndBalance: how the weapon chosen is to be balanced, the way it is not yet; «never mind» goes back to the pack. */
function showBalance(options: ItemOptions, index: number, on: ItemRef): void {
  const { world, hero } = options;
  const weapon = itemAt(hero, on);
  if (!weapon) return;
  const back = (): void => showBackpack(options, { index });
  // The bag steps aside for the question, so that a choice draws it again (kept open, as after an upgrade) over this window.
  pauseBag();
  const balance = (imbue: 'speed' | 'accuracy'): void => {
    // A weapon in hand is the stone's default; one in the pack is named.
    keepOpen(options, { type: 'balance', item: index, imbue, ...(typeof on === 'number' ? { weapon: on } : {}) }, weapon);
  };
  show(
    windowOf(
      { title: capitalize(itemName(world, weapon)), icon: el('div', { className: 'pd-slot' }, itemIcon(world, weapon)) },
      info(t.balanceAsk(itemName(world, weapon)), 'pd-info'),
      ...(['speed', 'accuracy'] as const).filter((imbue) => weapon.imbue !== imbue).map((imbue) => button(t.balanceImbue[imbue], () => balance(imbue), 'primary')),
      button(t.balanceNever, back, 'quiet'),
    ),
    back,
  );
}

/**
 * A known scroll of upgrade, enchantment or identify asked for from outside the backpack (a quick slot): the same selector of items
 * the backpack opens, and the scroll read on the one chosen; «cancel» leaves the scroll where it is. False if the item is no such scroll.
 */
export function askKnownScroll(options: BackpackOptions, index: number): boolean {
  const { world, hero } = options;
  const item = hero.items[index];
  if (!item || !isKnown(world, item) || !(TARGETED_SCROLLS as readonly string[]).includes(item.kind)) return false;
  const kind = item.kind as (typeof TARGETED_SCROLLS)[number];
  pickOrigin = null;
  const again = (): void => {
    askKnownScroll(options, index);
  };
  showBackpack({
    ...options,
    pick: {
      title: t.pickTitle[kind],
      targets: scrollTargets(world, hero, kind),
      onPick: (on) => askTarget(options, kind, on, () => {
        closeBag();
        options.onAction({ type: 'use', item: index, on });
        options.onClose();
      }, again),
      onCancel: () => {
        closeBag();
        options.onClose();
      },
    },
  });
  return true;
}

/** The old item window, kept for what still opens an item on its own: now the backpack with it chosen. */
function showItem(options: ItemOptions): void {
  const choice: BagChoice = options.index !== null ? { index: options.index } : options.ring !== undefined ? { ring: options.ring } : { worn: options.item === options.hero.armor ? 'armor' : 'weapon' };
  showBackpack(options, choice);
}

/**
 * What can be done with an item, as the design lays out actions: the first red, the rest
 * stone, dropping last. `act` closes the backpack (the dungeon answers); `stay` keeps it open.
 */
function itemActions(options: ItemOptions): { main: HTMLElement[]; more: HTMLElement[]; danger: HTMLElement[] } {
  const { world, hero, item, index } = options;
  const category = itemDef(item.kind).category;
  /**
   * Done. The backpack stays open if the action only changes the hero or the pack (bagflow.ts keepsOpen), the item chosen
   * and the slots saying what happened; else it closes for the dungeon to answer.
   */
  const act = (action: Action): void => {
    if (keepsOpen(action, { kind: item.kind, known: isKnown(world, item) })) {
      keepOpen(options, action, action.type === 'use' ? undefined : item);
      return;
    }
    closeBag();
    options.onAction(action);
    options.onClose();
  };
  /** Putting on or taking off: the item stays chosen, wherever it went, and its slot flashes gold. */
  const stay = (action: Action): void => keepOpen(options, action, item, [{ kind: 'equip', item }]);
  const aimWith = (kind: 'throw' | 'zap' | 'special', at: number | 'weapon' | 'armor' | 'ring0' | 'ring1'): void => {
    closeBag();
    options.onClose();
    options.onAim(at, kind);
  };
  const main: HTMLElement[] = [];
  const more: HTMLElement[] = [];
  const danger: HTMLElement[] = [];
  const use = (label: string, onClick: () => void): void => {
    // Which button of the item's panel was pressed, for a window that must come back (windowState).
    const node: HTMLButtonElement = button(label, () => {
      lastUse = options.index === null ? null : { index: options.index, button: [...main, ...more].indexOf(node) };
      onClick();
    }, main.length === 0 ? 'primary' : '');
    (main.length === 0 ? main : more).push(node);
  };
  /** QuickSlot: any item with a use can be kept one tap away (one slot on a phone; a wide screen has two, keys 1 and 2), worn or not. */
  const addQuickslots = (): void => {
    if (!quickUse(item.kind)) return;
    const wide = Boolean(document.querySelector('#ui.pd-wide'));
    for (const slotNo of wide ? [0, 1] : [0]) {
      if (quickItem(hero, slotNo) === item) continue;
      more.push(button(wide ? t.quickslotN(slotNo + 1) : t.quickslotShort, () => {
        chooseQuickslot(item.kind, slotNo);
        refreshBackpack(world, hero);
      }));
    }
  };
  if (index !== null) {
    if (category === 'potion') {
      const back = (): void => showBackpack(options, { index });
      use(t.drink, () => askDrink(world, hero, item, () => act({ type: 'use', item: index }), () => aimWith('throw', index), back));
    }
    if (category === 'food' || item.kind === 'quest.fish') use(t.eat, () => act({ type: 'use', item: index }));
    if (category === 'torch') use(t.light, () => act({ type: 'use', item: index }));
    if (category === 'tome') use(t.readTome, () => showWays(options, index, act));
    if (item.kind === 'weapon.pickaxe') use(t.mine, () => act({ type: 'mine' }));
    if (item.kind === 'quest.amulet') {
      use(t.amuletEndGame, () => {
        closeBag();
        showAmulet(world, hero, false, () => options.onAction({ type: 'endGame' }), options.onClose);
      });
    }
    // ArmorKit: WndBag's selector of armours, worn and in the pack; the kit goes on the one chosen.
    if (category === 'kit') {
      use(t.applyKit, chooseFrom(options, index, t.pickKit, t.pickKitHint, kitTargets(hero), (on) => act({ type: 'use', item: index, on })));
    }
    // Plant.Seed: its default action is THROW (it takes root where it lands); AC_PLANT sets one down at the hero's feet.
    if (category === 'seed') {
      use(t.throwItem, () => aimWith('throw', index));
      use(t.plantSeed, () => act({ type: 'use', item: index }));
      // What the seeds brew in an alchemy pot, as odds (infoui.ts): a calculator, nothing is thrown.
      more.push(button(I.pot.open, () => {
        const back = (): void => showBackpack(options, { index });
        pauseBag();
        void import('./infoui').then(({ showPot }) => showPot({ world, hero, start: item.kind, onClose: back, cell: hero.pos }), back);
      }, 'quiet'));
    }
    if (category === 'scroll') {
      // A known scroll that acts on one thing asks which, from the whole pack and what is worn (WndBag's selector).
      const targeted = isKnown(world, item) && (TARGETED_SCROLLS as readonly string[]).includes(item.kind);
      const targets = targeted ? scrollTargets(world, hero, item.kind) : [];
      if (targeted) {
        /** The pick of a target, then «Upgrade X?» (askTarget): a no goes back to the pick; the scroll is spent by the yes alone. */
        const pickSure = (): void => {
          pickOrigin = lastUse;
          showBackpack({
            ...options,
            pick: {
              title: t.pickTitle[item.kind as 'scroll.upgrade' | 'scroll.enchantment' | 'scroll.identify'] ?? t.read,
              targets,
              onPick: (on) => askTarget(options, item.kind, on, () => act({ type: 'use', item: index, on }), pickSure),
              onCancel: () => showBackpack(options, { index }),
            },
          });
        };
        use(t.readOn, pickSure);
      } else {
        use(t.read, () => act({ type: 'use', item: index }));
      }
    }
    if (category === 'weapon' || category === 'armor' || category === 'ring') {
      use(category === 'ring' ? t.putOn : t.equip, () =>
        askEquip(item, world, hero, (replace) => stay({ type: 'equip', item: index, ...(replace === undefined ? {} : { replace }) }), () => showBackpack(options, { index })));
    }
    if (category === 'beacon') {
      // LloydsBeacon: set it here, or go back to where it was set.
      if (item.returnTo) use(t.beaconReturn, () => act({ type: 'beacon', item: index, mode: 'return' }));
      use(t.beaconSet, () => act({ type: 'beacon', item: index, mode: 'set' }));
    }
    if (category === 'weightstone') {
      // Weightstone: WndBag's selector of weapons, the one in hand and those in the pack, then WndBalance for the one chosen.
      use(t.balance, chooseFrom(options, index, t.pickWeapon, t.pickWeaponHint, balanceTargets(hero), (on) => showBalance(options, index, on)));
    }
    if (category === 'wipeout') use(t.read, () => act({ type: 'use', item: index }));
    if (category === 'vial' && item.volume) use(t.drink, () => act({ type: 'use', item: index }));
    if (category === 'missile' || category === 'wand' || category === 'bomb' || category === 'honeypot') {
      const kind = category === 'wand' ? 'zap' : 'throw';
      use(kind === 'throw' ? t.throwItem : t.zap, () => aimWith(kind, index));
    }
    // MissileWeapon.actions: a huntress and a rogue may also hold the thrown ones in hand, as a melee weapon.
    if (category === 'missile' && (hero.heroClass === 'huntress' || hero.heroClass === 'rogue')) {
      use(t.equip, () => askEquip(item, world, hero, () => stay({ type: 'equip', item: index }), () => showBackpack(options, { index })));
    }
    if (category === 'potion') use(t.throwItem, () => aimWith('throw', index));
    if (category === 'honeypot') use(t.shatterPot, () => act({ type: 'use', item: index }));
    // Item.AC_THROW: anything in the pack can be thrown where the player taps (a bag would scatter what it holds).
    if (!['bag', 'missile', 'bomb', 'honeypot', 'potion', 'seed'].includes(category)) use(t.throwItem, () => aimWith('throw', index));
    addQuickslots();
    danger.push(button(t.dropItem, () => act({ type: 'drop', item: index }), 'danger'));
  } else {
    // Worn: taken off (UNEQUIP), or thrown (every item has AC_THROW; EquipableItem.cast takes it off first).
    const ref = options.ring !== undefined ? (options.ring === 0 ? 'ring0' : 'ring1') : item === hero.weapon ? 'weapon' : 'armor';
    if (ref === 'armor' && item.kind === CLASS_ARMOR_OF[hero.heroClass]) {
      // ClassArmor.doSpecial: the leap and the smoke bomb want a cell; the others act at once.
      const aimed = hero.heroClass === 'warrior' || hero.heroClass === 'rogue';
      use(t.specials[hero.heroClass], () => (aimed ? aimWith('special', -1) : act({ type: 'special' })));
    }
    const ring = options.ring;
    if (ring !== undefined) use(t.takeOff, () => stay({ type: 'remove', ring }));
    else use(t.takeOff, () => stay(ref === 'weapon' ? { type: 'unequip' } : { type: 'unequip', slot: 'armor' }));
    use(t.throwItem, () => aimWith('throw', ref));
    addQuickslots();
    // EquipableItem.doDrop: taken off first, then dropped.
    danger.push(button(t.dropItem, () => act({ type: 'drop', item: ref }), 'danger'));
  }
  return { main, more, danger };
}

/** TomeOfMastery: the two ways of the hero's class, as equal cards; the choice can wait. */
function showWays(options: ItemOptions, index: number, act: (action: Action) => void): void {
  const { hero } = options;
  const back = (): void => showBackpack(options);
  const book = el('div', { className: 'pd-slot' }, itemIcon(options.world, hero.items[index]!));
  show(
    windowOf(
      { title: t.chooseWay, icon: book },
      el(
        'div',
        { className: 'pd-choices' },
        ...SUBCLASSES[hero.heroClass].map((way) =>
          el(
            'div',
            { className: 'pd-choice' },
            el('span', { className: 'pd-choice-name', textContent: capitalize(t.subclasses[way]) }),
            el('p', { className: 'pd-choice-desc', textContent: t.subclassInfo[way] }),
            button(t.choose, () => act({ type: 'master', item: index, subclass: way }), 'small'),
          )),
      ),
      button(t.later, back, 'quiet'),
    ),
    back,
  );
}

/* Toast */

let toastTimer = 0;

export interface ToastOptions {
  tone?: 'good' | 'warn' | 'ally' | 'badge' | 'update';
  /** An item sprite or a badge image beside the text. */
  item?: number;
  badge?: number;
}

/** One message at a time under the HUD; it fades out by itself. */
export function toast(text: string, options: ToastOptions = {}): void {
  const node = document.getElementById('toast')!;
  const icon = options.badge !== undefined ? el('i', { className: 'pd-badge' }) : options.item !== undefined ? el('i', { className: 'pd-item' }) : null;
  if (icon) icon.dataset.i = String(options.badge ?? options.item);
  node.className = `pd-toast${options.tone ? ` ${options.tone}` : ''}`;
  node.replaceChildren(...[icon, el('span', { textContent: text })].filter((n): n is HTMLElement => n !== null));
  sprites(node);
  node.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    node.classList.add('hide');
    toastTimer = window.setTimeout(() => {
      node.hidden = true;
    }, 260);
  }, 2400);
}
