import { MEMORY_DESATURATE } from './r3d/memory';
import { heapDrawn } from './heapsight';
import { figureShown } from './figuresight';
import { drawVignette } from './vignette';
import { HEIGHT, type Level, LENGTH, T, WIDTH } from '@pd/core';
import { type Assets, frameAt, ICONS, levelRegion } from './sprites';
import { FALL_MS, type Puppet, TILE, type View } from './view';
import { type Figure, figureOf } from './dirs';
import { heldFigure } from './heldart';
import type { Held } from './held';
import { puppetAlpha } from './puppetfade';
import { idleFx, MARK_HOURGLASS, MARK_START } from './idlefx';
import { bossCard, depthCard, type FloatIcon, floatGlyphs, floatNumber, floorTitle, levelCard, nameplate, slainCard } from './cards';
import { drawSourceIcon, type Icon } from './srcicon';

import { fx } from './fx';
import { drawFx2D } from './fxdraw2d';
import { FEET_PX } from './r3d/project';
import { CHEST_ANIMS, type HeapLook } from './motion';
import { drawFrame, frameAt as sheetFrame, lookIndex, regionIndex, sheet, tintedImage } from './worldsheets';
import { quality } from './quality';
import { BOSS_CARD_MS } from './bosscard';
import { t } from './i18n';
import type { WearQuad } from './wearfx';

/* Canvas renderer for the world, using the original 16px tiles and sprites. */

export const FONT = '"Galmuri11", "Galmuri9", ui-monospace, monospace';
/** How long a boss's title card stays up. */

export interface Camera {
  /** World pixel shown at the canvas's top-left corner. */
  x: number;
  y: number;
  zoom: number;
  /** The new renderer's view squeezes the ground up and down by this (project.ts YS); 1 (absent) in 2D. */
  ys?: number;
}

const isWater = (terrain: number): boolean => terrain >= T.WATER_TILES && terrain <= T.WATER;

/** Draws the static tile layer; water is animated underneath it. Redraw when terrain changes. */
export function bakeLevel(level: Level, assets: Assets): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH * TILE;
  canvas.height = HEIGHT * TILE;
  const ctx = canvas.getContext('2d')!;
  const tiles = assets.tiles[levelRegion(level)]!;
  const columns = tiles.width / TILE;
  for (let i = 0; i < LENGTH; i++) {
    const terrain = level.map[i]!;
    const sx = (terrain % columns) * TILE;
    const sy = Math.trunc(terrain / columns) * TILE;
    ctx.drawImage(tiles, sx, sy, TILE, TILE, (i % WIDTH) * TILE, Math.trunc(i / WIDTH) * TILE, TILE, TILE);
  }
  return canvas;
}

/**
 * Brings a baked tile layer up to date with the level, redrawing only the cells that changed
 * (a door opened, grass trampled) rather than all of them; `seen` is the map it was baked from.
 */
export function patchLevel(baked: HTMLCanvasElement, seen: Uint8Array, level: Level, assets: Assets): void {
  const ctx = baked.getContext('2d')!;
  const tiles = assets.tiles[levelRegion(level)]!;
  const columns = tiles.width / TILE;
  for (let i = 0; i < LENGTH; i++) {
    const terrain = level.map[i]!;
    if (seen[i] === terrain) continue;
    seen[i] = terrain;
    const x = (i % WIDTH) * TILE;
    const y = Math.trunc(i / WIDTH) * TILE;
    ctx.clearRect(x, y, TILE, TILE);
    ctx.drawImage(tiles, (terrain % columns) * TILE, Math.trunc(terrain / columns) * TILE, TILE, TILE, x, y, TILE, TILE);
  }
}

function drawIcon(ctx: CanvasRenderingContext2D, assets: Assets, icon: readonly [number, number, number, number], x: number, y: number): void {
  const [sx, sy, w, h] = icon;
  ctx.drawImage(assets.icons, sx, sy, w, h, Math.round(x - w / 2), Math.round(y - h), w, h);
}

/**
 * What the hero does while waiting, resting and being startled, over its head (idlefx.ts): the turn's hourglass flipping, a «z» drifting up,
 * a «!» popping. They are the original's own little icons, flipped, drifted and faded.
 */
function drawIdleMarks(ctx: CanvasRenderingContext2D, assets: Assets, id: string, cx: number, top: number, now: number): void {
  idleFx.marksOf(id, now, (kind, rise, side, alpha, sx, sy) => {
    const [ix, iy, w, h] = kind === MARK_HOURGLASS ? ICONS.busy : kind === MARK_START ? ICONS.alert : ICONS.sleep;
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
    ctx.translate(Math.round(cx + side), Math.round(top - 3 - rise));
    ctx.scale(sx, sy);
    ctx.drawImage(assets.icons, ix, iy, w, h, -w / 2, -h, w, h);
    ctx.restore();
  });
}

/** One texel per cell. Keep both masks across frames and floors: resizing a canvas
 * clears it, and only the alpha of these fixed black and grey pixels ever changes. */
function fogMask(grey: boolean) {
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const ctx = canvas.getContext('2d')!;
  const image = ctx.createImageData(WIDTH, HEIGHT);
  if (grey) image.data.fill(128);
  canvas.addEventListener('contextrestored', () => { fogLevel = null; });
  return { canvas, ctx, image };
}
let shadowMask: ReturnType<typeof fogMask> | undefined;
let memoryMask: ReturnType<typeof fogMask> | undefined;
const fogDark = new Float32Array(LENGTH);
let fogLevel: Level | null = null;
let fogTime = 0;
/** How quickly a cell comes out of the dark, and how slowly it sinks back (ms to close most of the gap). */
const FOG_REVEAL_MS = 70;
const FOG_FORGET_MS = 260;

function drawFog(ctx: CanvasRenderingContext2D, level: Level, visible: readonly boolean[], explored: readonly boolean[], now: number): void {
  if (typeof document === 'undefined') return;
  // The title and connecting screens share one all-visible mask. Both fog layers
  // would be transparent, including the expensive full-screen saturation blend.
  if (visible === explored && visible.length === LENGTH && visible.every(Boolean)) {
    fogLevel = null;
    return;
  }
  const fog = shadowMask ??= fogMask(false);
  const mem = memoryMask ??= fogMask(true);
  const fresh = fogLevel !== level;
  fogLevel = level;
  const dt = fresh ? 0 : Math.min(100, Math.max(0, now - fogTime));
  fogTime = now;
  const black = fog.image.data;
  const grey = mem.image.data;
  let fogChanged = fresh;
  let memChanged = fresh;
  const reveal = 1 - Math.exp(-dt / FOG_REVEAL_MS);
  const forget = 1 - Math.exp(-dt / FOG_FORGET_MS);
  // The explored mask can change in place. Compare cells, not array identities.
  for (let i = 0; i < LENGTH; i++) {
    const target = visible[i] ? 0 : explored[i] ? 0.55 : 1;
    const dark = fogDark[i]!;
    if (!fresh && dark === Math.fround(target)) continue;
    fogDark[i] = fresh ? target : dark + (target - dark) * (target < dark ? reveal : forget);
    const a = i * 4 + 3;
    const shade = Math.round(fogDark[i]! * 255);
    const drain = Math.round(255 * MEMORY_DESATURATE * Math.min(1, fogDark[i]! / 0.55));
    if (black[a] !== shade) {
      black[a] = shade;
      fogChanged = true;
    }
    if (grey[a] !== drain) {
      grey[a] = drain;
      memChanged = true;
    }
  }
  if (fogChanged) fog.ctx.putImageData(fog.image, 0, 0);
  if (memChanged) mem.ctx.putImageData(mem.image, 0, 0);
  // Drawn up with smoothing: the darkness fades from cell to cell instead of stopping at tile edges.
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(fog.canvas, 0, 0, WIDTH, HEIGHT, 0, 0, WIDTH * TILE, HEIGHT * TILE);
  // What is only remembered is drained of colour (the same share as the 3D view's, r3d/memory.ts), over the same fade at the edge of sight.
  ctx.globalCompositeOperation = 'saturation';
  ctx.drawImage(mem.canvas, 0, 0, WIDTH, HEIGHT, 0, 0, WIDTH * TILE, HEIGHT * TILE);
  ctx.restore();
}

/**
 * The finest step on screen, in world pixels: one device pixel. Walkers and
 * the camera move by it rather than by the art's own (much coarser) pixel, so
 * motion glides; every sprite still lands on whole device pixels and stays crisp.
 */
let fine = 1;
const snap = (v: number): number => Math.round(v / fine) * fine;

/** A spinner's cobweb over a cell, 16×16: pale threads from a hub out to the edges, and two rings (made once). */
let web: HTMLCanvasElement | undefined;
function webImage(): HTMLCanvasElement {
  if (web) return web;
  web = document.createElement('canvas');
  web.width = web.height = 16;
  const g = web.getContext('2d')!;
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const dx = x - 7;
      const dy = y - 7;
      const d = Math.hypot(dx, dy);
      const spoke = dx === 0 || dy === 0 || Math.abs(dx) === Math.abs(dy);
      const ring = (Math.round(d) === 3 || Math.round(d) === 6) && (x * 3 + y) % 4 !== 0;
      if (!spoke && !ring) continue;
      g.fillStyle = `rgba(232, 232, 222, ${spoke ? (d < 2 ? 0.95 : 0.7) : 0.5})`;
      g.fillRect(x, y, 1, 1);
    }
  }
  return web;
}

/** A soft pixel puff of gas, 12×12, in a colour (made once per colour). */
const puffs = new Map<string, HTMLCanvasElement>();
function puffImage(color: string): HTMLCanvasElement {
  let image = puffs.get(color);
  if (image) return image;
  image = document.createElement('canvas');
  image.width = image.height = 12;
  const g = image.getContext('2d')!;
  for (let y = 0; y < 12; y++) {
    for (let x = 0; x < 12; x++) {
      const d = Math.hypot(x - 5.5, y - 5.5);
      if (d > 5.6) continue;
      // Thick in the middle, dithered thin at the rim.
      const a = d < 3 ? 0.85 : d < 4.6 ? 0.55 : (x + y) % 2 === 0 ? 0.35 : 0;
      if (!a) continue;
      g.fillStyle = `rgba(${color}, ${a})`;
      g.fillRect(x, y, 1, 1);
    }
  }
  puffs.set(color, image);
  return image;
}

function drawPuppet(ctx: CanvasRenderingContext2D, puppet: Puppet, x: number, y: number, now: number): void {
  const { sheet, anims } = puppet.sprite;
  // The view to draw (dirs.ts): side, front or back, in the same layout.
  const fig = figureOf(puppet, now);
  const anim = puppet.anim === 'idle' && puppet.pumped ? 'pump' : puppet.anim;
  const frame = frameAt(anims[anim], now - puppet.animStart);
  const sx = (frame % sheet.cols) * sheet.w;
  const sy = (Math.floor(frame / sheet.cols) + puppet.row) * sheet.h;
  // A melee lunge: forward and back again in a blink.
  const lunge = puppet.lungeStart !== undefined && now - puppet.lungeStart < LUNGE_MS ? Math.sin((Math.PI * (now - puppet.lungeStart)) / LUNGE_MS) : 0;
  const knock = knockback(puppet, now);
  const dx = snap(x + (TILE - sheet.w) / 2 + lunge * (puppet.lungeX ?? 0)) + knock * (puppet.knockX ?? 0);
  // Floating: a few pixels up, bobbing slowly, with its shadow left on the floor.
  const hover = puppet.levitating && puppet.alive ? 4 + Math.round(Math.sin(now / 320)) : 0;
  const dy = snap(y + TILE - sheet.h + lunge * (puppet.lungeY ?? 0)) + knock * (puppet.knockY ?? 0) - hover;
  if (hover) {
    ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
    ctx.fillRect(snap(x + 4), snap(y + TILE - 2), 8, 2);
    ctx.fillRect(snap(x + 5), snap(y + TILE - 3), 6, 1);
  }

  ctx.save();
  if (puppet.invisible) ctx.globalAlpha = 0.4;
  if (puppet.fallStart !== undefined) {
    // MobSprite.fall: into a chasm, spinning (720 degrees a second, one way or the other) and
    // shrinking away to nothing about the middle of its feet' cell, fading as it goes.
    const k = Math.min(1, Math.max(0, (now - puppet.fallStart) / FALL_MS));
    const cx = x + TILE / 2;
    const cy = y + TILE / 2;
    const turn = (puppet.id.charCodeAt(puppet.id.length - 1) % 2 === 0 ? -1 : 1) * 4 * Math.PI * ((now - puppet.fallStart) / 1000);
    ctx.globalAlpha = 1 - k;
    ctx.translate(cx, cy);
    ctx.rotate(quality.reducedMotion ? 0 : turn);
    ctx.scale(1 - k, 1 - k);
    ctx.translate(-cx, -cy);
  } else if (!puppet.alive) {
    if (puppet.isHero) {
      ctx.globalAlpha = 0.75;
    } else if (!puppet.laid) {
      const left = puppet.removeAt - now;
      ctx.globalAlpha = Math.max(0, Math.min(1, left / (puppet.fadeMs ?? 700)));
    }
  }
  // AlphaTweener: a wraith rising, a ghost turning into its curse and back.
  if (puppet.fade) ctx.globalAlpha *= puppetAlpha(puppet, now, false);
  if (fig.flip) {
    ctx.translate(dx + sheet.w, dy);
    ctx.scale(-1, 1);
  } else {
    ctx.translate(dx, dy);
  }
  // Crouching to search, settled to rest (idlefx.ts): lower, its feet where they were.
  if (puppet.squash !== undefined && puppet.squash !== 1) {
    ctx.translate(0, sheet.h);
    ctx.scale(1, puppet.squash);
    ctx.translate(0, -sheet.h);
  }
  const worn = puppet.worn;
  // A legendary look's aura stands behind the hero (24 x 28, its feet at (12, 26); the hero's at (6, 14)).
  const aura = worn?.look?.aura;
  if (aura) ctx.drawImage(aura.image, (Math.floor(now / aura.ms) % aura.frames) * aura.w, 0, aura.w, aura.h, 6 - aura.feetX, 14 - aura.feetY, aura.w, aura.h);
  // The weapon in the hand (held.ts): behind the body, or in front of it and its hat; at the cell's place in this frame (the mirror is the
  // context's).
  const held = puppet.isHero ? heldFigure(puppet, fig, frame, now) : null;
  if (held && held.held.layer === 'back') drawHeld(ctx, held.image, held.held);
  ctx.drawImage(fig.image, sx, sy, sheet.w, sheet.h, 0, 0, sheet.w, sheet.h);
  if (worn) drawWorn(ctx, puppet, fig, frame, now);
  if (held && held.held.layer === 'front') drawHeld(ctx, held.image, held.held);
  if (now < puppet.flashUntil) {
    // Hit flash: adding the sprite onto itself brightens only its own pixels.
    ctx.globalCompositeOperation = 'lighter';
    ctx.drawImage(fig.image, sx, sy, sheet.w, sheet.h, 0, 0, sheet.w, sheet.h);
    ctx.drawImage(fig.image, sx, sy, sheet.w, sheet.h, 0, 0, sheet.w, sheet.h);
  } else if (puppet.pumped && puppet.alive) {
    // A pumped-up Goo throbs.
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 0.35 + 0.35 * Math.sin(now / 60);
    ctx.drawImage(fig.image, sx, sy, sheet.w, sheet.h, 0, 0, sheet.w, sheet.h);
  }
  ctx.restore();
}

/** The weapon's cell (and the trail of a blow) in the hero's frame, the context at the frame's corner (mirrored if it faces left). */
function drawHeld(ctx: CanvasRenderingContext2D, image: HTMLImageElement, h: Held): void {
  ctx.drawImage(image, h.sx, h.sy, h.w, h.h, h.left, h.top, h.w, h.h);
  if (h.trailSx >= 0) ctx.drawImage(image, h.trailSx, h.trailSy, h.w, h.h, h.left, h.top, h.w, h.h);
}

/**
 * The hat and the glow of what my hero wears, over the body just drawn (the context is at the sprite's corner, mirrored if it faces
 * left): the hat is a second picture by the same frame and armour, in a cell 16 x 22 with the hero's frame at (2, 7); a legendary look's
 * mask of what glows is added onto itself, pulsing; a crown or a halo glows too.
 */
function drawWorn(ctx: CanvasRenderingContext2D, puppet: Puppet, fig: Figure, frame: number, now: number): void {
  const worn = puppet.worn!;
  const { sheet } = puppet.sprite;
  const col = frame % sheet.cols;
  const row = Math.floor(frame / sheet.cols) + puppet.row;
  const look = worn.look;
  if (look && fig.glow) {
    const k = 0.5 + 0.5 * Math.sin((now / 1000) * look.pulse.hz * Math.PI * 2);
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = look.pulse.min + (look.pulse.max - look.pulse.min) * k;
    ctx.drawImage(fig.glow, col * sheet.w, row * sheet.h, sheet.w, sheet.h, 0, 0, sheet.w, sheet.h);
    ctx.restore();
  }
  const hat = worn.hat;
  if (hat && fig.hat) {
    ctx.drawImage(fig.hat, col * hat.w, row * hat.h, hat.w, hat.h, -hat.heroX, -hat.heroY, hat.w, hat.h);
    if (fig.hatGlow) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.7;
      ctx.drawImage(fig.hatGlow, col * hat.w, row * hat.h, hat.w, hat.h, -hat.heroX, -hat.heroY, hat.w, hat.h);
      ctx.restore();
    }
  }
}

/** One of the pictures my hero's cosmetics put on the floor (wearfx.ts): a footprint, a puff, a pet, drawn flat in 2D. */
function drawWearQuad(ctx: CanvasRenderingContext2D, q: WearQuad): void {
  const fx0 = q.x + TILE / 2;
  const fy0 = q.y + TILE;
  if (q.shade > 0) {
    ctx.fillStyle = `rgba(0, 0, 0, ${q.shadeAlpha})`;
    const w = Math.round(q.shade);
    ctx.fillRect(snap(fx0 - w / 2), snap(fy0 - 2), w, 2);
    ctx.fillRect(snap(fx0 - w / 2 + 1), snap(fy0 - 3), Math.max(1, w - 2), 1);
  }
  const dx = snap(fx0 + q.ox - q.ax);
  const dy = snap(fy0 + q.oy - q.ay - Math.round(q.lift));
  ctx.save();
  ctx.globalAlpha = q.alpha;
  if (q.flip) {
    ctx.translate(dx + q.w, dy);
    ctx.scale(-1, 1);
  } else {
    ctx.translate(dx, dy);
  }
  ctx.drawImage(q.image, q.sx, q.sy, q.w, q.h, 0, 0, q.w, q.h);
  if (q.glow) {
    ctx.globalCompositeOperation = 'lighter';
    ctx.drawImage(q.glow, q.sx, q.sy, q.w, q.h, 0, 0, q.w, q.h);
  }
  ctx.restore();
}

export const LUNGE_MS = 150;
/** A blow knocks the struck back and they spring back in this long. */
const KNOCK_MS = 120;

/**
 * How far along its knock-back a struck character is, 1 to 0: thrown the whole
 * way at once, held a moment, then back in whole steps (knockX and knockY are
 * whole pixels), as pixel art moves.
 */
export function knockback(puppet: Puppet, now: number): number {
  if (puppet.knockStart === undefined) return 0;
  const k = (now - puppet.knockStart) / KNOCK_MS;
  if (k < 0 || k >= 1) return 0;
  const back = k < 0.25 ? 1 : 1 - (k - 0.25) / 0.75;
  const reach = Math.max(Math.abs(puppet.knockX ?? 0), Math.abs(puppet.knockY ?? 0)) || 1;
  return Math.round(back * reach) / reach;
}

function drawHealth(ctx: CanvasRenderingContext2D, puppet: Puppet, left: number, top: number): void {
  const width = TILE - 4;
  ctx.fillStyle = '#000';
  ctx.fillRect(left - 0.5, top - 0.5, width + 1, 2);
  ctx.fillStyle = '#cc0000';
  ctx.fillRect(left, top, width, 1);
  ctx.fillStyle = '#00ee00';
  ctx.fillRect(left, top, Math.max(0, Math.round((width * puppet.hp) / puppet.ht)), 1);
}

export interface Scene {
  level: Level;
  baked: HTMLCanvasElement;
  visible: readonly boolean[];
  explored: readonly boolean[];
  /** Items lying around, with their sprite index in items.png, and the colour of their glow, if magic. */
  heaps: ReadonlyArray<{ pos: number; sprite: number; aura?: string }>;
  /** Plants growing here, with their index in plants.png. */
  plants?: ReadonlyArray<{ pos: number; index: number }>;
  /** Clouds of gas: how much is in each cell, and its colour. */
  gas?: ReadonlyArray<{ pos: number; volume: number; color: string }>;
  /** Spinners' webs, and how much is left of each. */
  webs?: ReadonlyArray<{ pos: number; volume: number }>;
  /** Mind vision: every monster on the level shows. */
  seeAll: boolean;
  /** Where an altar's sacrificial fire burns, while it does. */
  altar?: number;
  /** The hero's position in world pixels, around which the view is lit. */
  focus?: { x: number; y: number };
  /** Pools of light: torches and whatever burns. */
  lights?: ReadonlyArray<{ x: number; y: number; radius: number; color: string; strength: number }>;
  /** The hero's light: the view's edges sink into the dark (off on the light effects). */
  vignette?: boolean;
  /** The hero has fallen: how far the world has drained of colour, 0 to 1. */
  mourning?: number;
  /** The middle of the band the HUD and toolbar leave free, in device pixels. */
  middle?: number;
  /** Where the cards (a new region, a boss) go, in device pixels: above the hero, in the band's upper part. */
  cardY?: number;
  /** How each heap moves this frame: dropping in, bouncing (motion.ts). */
  heapLook?: (pos: number, now: number) => HeapLook;
  /** Drawn over the floor, under what lies on it: doors swinging, grass swaying, rings on water (motion.ts). */
  under?: (ctx: CanvasRenderingContext2D) => void;
  /** Drawn over what lies on the floor, under the characters: glints, coins in the air (motion.ts). */
  over?: (ctx: CanvasRenderingContext2D) => void;
  /** Drawn flat on the floor over everything of the ground, in 2D and in 3D alike: the route waiting for its second tap (pathpreview.ts). */
  plan?: (ctx: CanvasRenderingContext2D) => void;
  /** The whole-level view is showing, 0..1 (camcontrol.ts): the map is read from afar, so the hero and the foes are marked. */
  overview?: number;
}

export function render(
  ctx: CanvasRenderingContext2D,
  scene: Scene,
  view: View,
  myId: string,
  assets: Assets,
  camera: Camera,
  now: number,
): void {
  const { level, baked, visible, explored } = scene;
  const { canvas } = ctx;
  assetsNow = assets;
  ctx.imageSmoothingEnabled = false;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  fine = 1 / camera.zoom;
  ctx.setTransform(camera.zoom, 0, 0, camera.zoom, -Math.round(camera.x * camera.zoom), -Math.round(camera.y * camera.zoom));

  // Slowly drifting water under the transparent parts of water tiles.
  const water = assets.water[levelRegion(level)]!;
  const pattern = ctx.createPattern(water, 'repeat');
  if (pattern) {
    const drift = quality.reducedMotion ? 0 : (now / 120) % water.width;
    pattern.setTransform(new DOMMatrix().translate(drift, drift * 0.5));
    ctx.fillStyle = pattern;
    // Clip to the actual pixel-snapped viewport. The pattern is world-aligned,
    // so a horizontal strip looks the same as its tiles drawn separately.
    const unit = camera.zoom * TILE;
    const px = Math.round(camera.x * camera.zoom);
    const py = Math.round(camera.y * camera.zoom);
    const left = Math.max(0, Math.floor(px / unit));
    const right = Math.min(WIDTH, Math.ceil((px + canvas.width) / unit));
    const bottom = Math.min(HEIGHT, Math.ceil((py + canvas.height) / unit));
    for (let y = Math.max(0, Math.floor(py / unit)); y < bottom; y++) {
      const row = y * WIDTH;
      for (let x = left; x < right; x++) {
        if (!isWater(level.map[row + x]!)) continue;
        const start = x;
        while (x + 1 < right && isWater(level.map[row + x + 1]!)) x++;
        ctx.fillRect(start * TILE, y * TILE, (x + 1 - start) * TILE, TILE);
      }
    }
  }
  ctx.drawImage(baked, 0, 0);

  // Plants and items on the floor are drawn where they are in sight (heapsight.ts), not in the rooms remembered.
  for (const plant of scene.plants ?? []) {
    if (!heapDrawn(visible, plant.pos)) continue;
    ctx.drawImage(assets.plants, plant.index * 16, 0, 16, 16, (plant.pos % WIDTH) * TILE, Math.trunc(plant.pos / WIDTH) * TILE, 16, 16);
  }
  // What fights left on the floor (blood, chunks, bodies), under what lies there: remembered
  // where the party has been, and dimmed with the rest of it by the fog.
  fx.drawWaterRed(ctx, now, (x, y) => explored[Math.trunc(y / TILE) * WIDTH + Math.trunc(x / TILE)] === true);
  fx.drawDecals(ctx, now, (x, y) => explored[Math.trunc(y / TILE) * WIDTH + Math.trunc(x / TILE)] === true);
  scene.under?.(ctx);
  for (const heap of scene.heaps) {
    if (!heapDrawn(visible, heap.pos)) continue;
    const look = visible[heap.pos] ? scene.heapLook?.(heap.pos, now) : undefined;
    if (look?.hidden) continue;
    const x = (heap.pos % WIDTH) * TILE;
    const y = Math.trunc(heap.pos / WIDTH) * TILE;
    // Things on the floor breathe a little (by device pixels, so smoothly), and cast a soft shadow.
    const breath = visible[heap.pos] && !quality.reducedMotion ? Math.sin(now / 520 + heap.pos) * 0.5 : 0;
    const lift = -(look?.dy ?? 0) - breath;
    ctx.fillStyle = `rgba(0, 0, 0, ${0.3 - Math.min(0.2, lift * 0.02)})`;
    ctx.beginPath();
    ctx.ellipse(x + TILE / 2, y + TILE - 2.5, 4.5 - Math.min(2, lift * 0.2), 1.3, 0, 0, Math.PI * 2);
    ctx.fill();
    // Magic lying about (rings, wands) glows softly from below, in its colour.
    const glints = sheet('glint');
    if (heap.aura && glints?.anims.aura && visible[heap.pos]) {
      const frame = sheetFrame(glints.anims.aura, quality.reducedMotion ? 0 : now + heap.pos * 97, true);
      ctx.globalAlpha = 0.8;
      ctx.drawImage(tintedImage(glints, heap.aura), frame.x, frame.y, frame.w, frame.h, x, y - 1, 16, 16);
      ctx.globalAlpha = 1;
    }
    ctx.save();
    ctx.translate(snap(x + TILE / 2 + (look?.dx ?? 0)), snap(y + TILE - 1 - lift));
    if (look) ctx.scale(look.scaleX, look.scaleY);
    // A closed chest, tomb or remains is drawn from the sheet its opening plays from, so the two match.
    const chests = sheet('chests');
    const closed = CHEST_ANIMS.get(heap.sprite);
    const first = closed ? chests?.anims[closed]?.[0] : undefined;
    if (chests && first) ctx.drawImage(chests.image, first.x, first.y, 16, 16, -8, -16, 16, 16);
    else ctx.drawImage(assets.items, (heap.sprite % 8) * 16, Math.floor(heap.sprite / 8) * 16, 16, 16, -8, -16, 16, 16);
    ctx.restore();
  }
  scene.over?.(ctx);
  scene.plan?.(ctx);

  // The sacrificial fire: a flickering blue flame on its pedestal (SacrificialParticle).
  const ambient = sheet(`ambient${levelRegion(level)}`);
  if (scene.altar !== undefined && explored[scene.altar] && ambient?.anims.altar) {
    drawFrame(ctx, ambient, sheetFrame(ambient.anims.altar, now, true), (scene.altar % WIDTH) * TILE, Math.trunc(scene.altar / WIDTH) * TILE - 4);
  } else if (scene.altar !== undefined && explored[scene.altar]) {
    const x = (scene.altar % WIDTH) * TILE + TILE / 2;
    const y = Math.trunc(scene.altar / WIDTH) * TILE + TILE / 2;
    const flicker = 0.75 + 0.25 * Math.sin(now / 90) * Math.sin(now / 37);
    const glow = ctx.createRadialGradient(x, y - 3, 0, x, y - 3, 9);
    glow.addColorStop(0, `rgba(200, 240, 255, ${0.9 * flicker})`);
    glow.addColorStop(0.4, `rgba(68, 136, 238, ${0.6 * flicker})`);
    glow.addColorStop(1, 'rgba(68, 136, 238, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(x - 9, y - 12, 18, 18);
  }

  // Freshly discovered secrets glow for a moment.
  for (const flash of view.flashes) {
    const fade = 1 - (now - flash.start) / (flash.duration ?? 600);
    // (A cell lit a moment ahead, the search's ring going round, waits its turn.)
    if (fade > 1) continue;
    ctx.fillStyle = `rgba(${flash.color ?? '255, 255, 200'}, ${0.6 * fade})`;
    ctx.fillRect((flash.cell % WIDTH) * TILE, Math.trunc(flash.cell / WIDTH) * TILE, TILE, TILE);
  }

  // Spinners' webs where they can be seen (Web, a WebParticle in the original): a pale cobweb over
  // the cell, fading as it wears away.
  for (const strand of scene.webs ?? []) {
    if (!visible[strand.pos]) continue;
    ctx.globalAlpha = Math.min(0.85, 0.3 + strand.volume * 0.1);
    const flip = strand.pos % 2 === 0;
    const wx = (strand.pos % WIDTH) * TILE;
    const wy = Math.trunc(strand.pos / WIDTH) * TILE;
    if (flip) {
      ctx.save();
      ctx.translate(wx + TILE, wy);
      ctx.scale(-1, 1);
      ctx.drawImage(webImage(), 0, 0);
      ctx.restore();
    } else {
      ctx.drawImage(webImage(), wx, wy);
    }
  }
  ctx.globalAlpha = 1;

  // Gas where it can be seen: a faint haze over the cell and puffs drifting in it, thicker where
  // there is more (the original's Speck clouds), never flat squares.
  for (const cloud of scene.gas ?? []) {
    if (!visible[cloud.pos]) continue;
    const cx = (cloud.pos % WIDTH) * TILE;
    const cy = Math.trunc(cloud.pos / WIDTH) * TILE;
    const thick = Math.min(1, 0.25 + cloud.volume / 60);
    ctx.fillStyle = `rgba(${cloud.color}, ${0.1 * thick})`;
    ctx.fillRect(cx, cy, TILE, TILE);
    const puff = puffImage(cloud.color);
    const drift = quality.reducedMotion ? 0 : now;
    const puffs = quality.light ? 1 : 2;
    for (let i = 0; i < puffs; i++) {
      const seed = cloud.pos * 7 + i * 13;
      const px = cx + 2 + Math.sin(drift / (900 + i * 300) + seed) * 4;
      const py = cy + 1 + Math.cos(drift / (1100 + i * 250) + seed * 1.3) * 3 - i * 2;
      ctx.globalAlpha = Math.min(0.75, 0.3 + 0.45 * thick) * (0.8 + 0.2 * Math.sin(drift / 500 + seed));
      ctx.drawImage(puff, Math.round(px), Math.round(py));
    }
    ctx.globalAlpha = 1;
  }

  // The region's mist, drifting slowly over what can be seen (the dark of the fog covers the rest).
  const mist = sheet(`fog${levelRegion(level)}`);
  const afar = (scene.overview ?? 0) > 0.05;
  if (mist && !quality.light && !afar) {
    const pattern = ctx.createPattern(mist.image, 'repeat');
    if (pattern) {
      const drift = quality.reducedMotion ? 0 : now / 1000;
      pattern.setTransform(new DOMMatrix().translate(drift * 6, drift * 3));
      ctx.fillStyle = pattern;
      const left = Math.max(0, camera.x);
      const top = Math.max(0, camera.y);
      ctx.fillRect(left, top, Math.min(WIDTH * TILE, camera.x + canvas.width / camera.zoom) - left, Math.min(HEIGHT * TILE, camera.y + canvas.height / camera.zoom) - top);
    }
  }

  // Pools of warm light, added onto what is lit (the dark then covers what is not in sight): the
  // design's dithered light, tinted the fire's colour; a gradient until it has loaded.
  ctx.globalCompositeOperation = 'lighter';
  const lightSheet = sheet('light');
  const lightFrame = lightSheet?.anims.light?.[0];
  for (const light of quality.light || afar ? [] : scene.lights ?? []) {
    if (lightSheet && lightFrame) {
      ctx.globalAlpha = Math.min(1, light.strength * 2.6);
      ctx.drawImage(
        tintedImage(lightSheet, `rgb(${light.color})`), lightFrame.x, lightFrame.y, lightFrame.w, lightFrame.h,
        light.x - light.radius, light.y - light.radius, light.radius * 2, light.radius * 2,
      );
      ctx.globalAlpha = 1;
      continue;
    }
    const glow = ctx.createRadialGradient(light.x, light.y, 0, light.x, light.y, light.radius);
    glow.addColorStop(0, `rgba(${light.color}, ${light.strength})`);
    glow.addColorStop(1, `rgba(${light.color}, 0)`);
    ctx.fillStyle = glow;
    ctx.fillRect(light.x - light.radius, light.y - light.radius, light.radius * 2, light.radius * 2);
  }
  ctx.globalCompositeOperation = 'source-over';

  // Fog of war: unexplored cells are black, remembered ones are dimmed, and the
  // edges between are soft. Each cell's darkness eases toward what it should be,
  // so what comes into sight surfaces quickly and what leaves it sinks slowly.
  drawFog(ctx, level, visible, explored, now);

  const seen = (x: number, y: number): boolean => visible[Math.trunc(y / TILE) * WIDTH + Math.trunc(x / TILE)] === true;

  // Characters, back to front. Monsters only show where the party can see.
  const shown = [...view.puppets.values()]
    .filter((puppet) => figureShown(puppet, visible, scene.seeAll))
    .map((puppet) => {
      // On whole screen pixels, as the map is: a walker between them shimmered against the floor.
      const at = view.position(puppet, now);
      return { puppet, x: Math.round(at.x * camera.zoom) / camera.zoom, y: Math.round(at.y * camera.zoom) / camera.zoom };
    })
    .sort((a, b) => Number(a.puppet.alive) - Number(b.puppet.alive) || a.y - b.y);
  // What my hero's cosmetics put down: footprints under everyone, then the pet among the walkers by its feet, then the effects over all.
  const wear = view.wearQuads(myId, now);
  for (let i = 0; i < wear.count; i++) if (wear.quads[i]!.kind === 'trail') drawWearQuad(ctx, wear.quads[i]!);
  let pet = -1;
  for (let i = 0; i < wear.count; i++) if (wear.quads[i]!.kind === 'pet') pet = i;
  for (const { puppet, x, y } of shown) {
    if (pet >= 0 && puppet.alive && wear.quads[pet]!.y <= y) {
      drawWearQuad(ctx, wear.quads[pet]!);
      pet = -1;
    }
    drawPuppet(ctx, puppet, x, y, now);
  }
  if (pet >= 0) drawWearQuad(ctx, wear.quads[pet]!);
  for (let i = 0; i < wear.count; i++) if (wear.quads[i]!.kind === 'kill' || wear.quads[i]!.kind === 'death') drawWearQuad(ctx, wear.quads[i]!);

  // From afar the sprites are a few pixels: the hero is a gold mark in a ring, foes red, companions teal, whatever the zoom
  // (the dot fades out as the zoom brings the sprites up to size; the ring stays).
  if (afar) {
    const px = canvas.width / (canvas.clientWidth || canvas.width);
    const css = px / camera.zoom;
    const dots = Math.min(1, Math.max(0, 2.4 - camera.zoom));
    ctx.lineJoin = 'round';
    for (const { puppet, x, y } of shown) {
      if (!puppet.alive) continue;
      const mine = puppet.isHero && puppet.id === myId;
      const colour = mine ? '#ffd23f' : puppet.isHero ? '#4fd8c4' : '#ff4a3a';
      const cx = x + TILE / 2;
      const cy = y + TILE / 2;
      const ring = Math.max(TILE * (mine ? 0.95 : 0.75), (mine ? 10 : 8) * css);
      ctx.globalAlpha = Math.min(1, (scene.overview ?? 0) * 1.5);
      ctx.strokeStyle = '#000';
      ctx.lineWidth = 4.5 * css;
      ctx.beginPath();
      ctx.arc(cx, cy, ring, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = colour;
      ctx.lineWidth = 2 * css;
      ctx.beginPath();
      ctx.arc(cx, cy, ring, 0, Math.PI * 2);
      ctx.stroke();
      if (dots > 0) {
        ctx.globalAlpha *= dots;
        ctx.fillStyle = '#000';
        ctx.beginPath();
        ctx.arc(cx, cy, (mine ? 5 : 4) * css + 1.5 * css, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = colour;
        ctx.beginPath();
        ctx.arc(cx, cy, (mine ? 5 : 4) * css, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
  }

  for (const { puppet, x, y } of shown) {
    if (!puppet.alive) continue;
    const top = y + TILE - puppet.sprite.sheet.h - 1;
    if (puppet.sleeping) {
      drawIcon(ctx, assets, ICONS.sleep, x + TILE - 2, top + Math.sin(now / 400) * 1.5);
    } else if (now < puppet.alertUntil) {
      drawIcon(ctx, assets, ICONS.alert, x + TILE / 2, top - 2);
    }
    if (puppet.isHero) drawIdleMarks(ctx, assets, puppet.id, x + TILE / 2, top, now);
    if (puppet.hp < puppet.ht && !(puppet.isHero && puppet.id === myId)) drawHealth(ctx, puppet, snap(x + 2), snap(y + TILE - puppet.sprite.sheet.h - 3));
  }

  // Thrown weapons and magic bolts in flight.
  for (const p of view.projectiles) {
    const k = Math.min(1, (now - p.start) / p.duration);
    const x = ((p.from % WIDTH) + ((p.to % WIDTH) - (p.from % WIDTH)) * k) * TILE + TILE / 2;
    const y = (Math.trunc(p.from / WIDTH) + (Math.trunc(p.to / WIDTH) - Math.trunc(p.from / WIDTH)) * k) * TILE + TILE / 2;
    if (p.sprite === null) {
      ctx.fillStyle = `rgba(${p.color ?? '120, 180, 255'}, 0.5)`;
      ctx.fillRect(Math.round(x) - 3, Math.round(y) - 3, 6, 6);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(Math.round(x) - 1, Math.round(y) - 1, 2, 2);
    } else {
      // A thrown thing flies in an arc, higher the farther it goes, its shadow running along the floor.
      const cells = Math.max(Math.abs((p.to % WIDTH) - (p.from % WIDTH)), Math.abs(Math.trunc(p.to / WIDTH) - Math.trunc(p.from / WIDTH)));
      const height = Math.sin(k * Math.PI) * Math.min(14, 2 + cells * 2.5);
      ctx.fillStyle = `rgba(0, 0, 0, ${0.28 - height * 0.01})`;
      ctx.beginPath();
      ctx.ellipse(x, y + 6, 4 - height * 0.12, 1.3, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.save();
      ctx.translate(snap(x), snap(y - height));
      ctx.rotate(k * Math.PI * 4);
      ctx.drawImage(assets.items, (p.sprite % 8) * 16, Math.floor(p.sprite / 8) * 16, 16, 16, -8, -8, 16, 16);
      ctx.restore();
    }
  }

  fx.draw(ctx, now, seen);
  // The designer's effects (fx.json): bolts, waves, clouds, traps, hits.
  drawFx2D(ctx, now, visible);

  screenLayer(ctx, scene, view, camera, now, shown, shown.length);
}

/**
 * The 2D layer over the new renderer's scene: cleared, then the canvas effects (blood, sparks, bolts, drawn flat onto the ground:
 * a stand-in until they have a 3D form), the marks over the characters the scene drew (asleep, alarmed, hurt), and the same
 * names, numbers and cards as in 2D. `marks` are where the scene put each character (world pixels, the cell's top-left).
 */
export function renderOverlay3D(
  ctx: CanvasRenderingContext2D, scene: Scene, view: View, myId: string, assets: Assets, camera: Camera, now: number,
  marks: ReadonlyArray<{ puppet: Puppet; x: number; y: number }>, count: number,
): void {
  const { canvas } = ctx;
  assetsNow = assets;
  const ys = camera.ys ?? 1;
  const { zoom } = camera;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  fine = 1 / zoom;
  const visible = scene.visible;
  ctx.setTransform(zoom, 0, 0, zoom * ys, -Math.round(camera.x * zoom), -Math.round(camera.y * zoom * ys));
  fx.draw(ctx, now, (x, y) => visible[Math.trunc(y / TILE) * WIDTH + Math.trunc(x / TILE)] === true);
  scene.plan?.(ctx);
  // Marks in screen art pixels: the transform only scales.
  ctx.setTransform(zoom, 0, 0, zoom, 0, 0);
  for (let i = 0; i < count; i++) {
    const { puppet, x, y } = marks[i]!;
    if (!puppet.alive) continue;
    const mid = x + TILE / 2 - camera.x;
    const top = (y + FEET_PX - camera.y) * ys - puppet.sprite.sheet.h - 1;
    if (puppet.sleeping) drawIcon(ctx, assets, ICONS.sleep, mid + TILE / 2 - 2, top + Math.sin(now / 400) * 1.5);
    else if (now < puppet.alertUntil) drawIcon(ctx, assets, ICONS.alert, mid, top - 2);
    if (puppet.isHero) drawIdleMarks(ctx, assets, puppet.id, mid, top, now);
    if (puppet.hp < puppet.ht && !(puppet.isHero && puppet.id === myId)) {
      drawHealth(ctx, puppet, Math.round((mid - TILE / 2 + 2) * zoom) / zoom, Math.round((top - 2) * zoom) / zoom);
    }
  }
  screenLayer(ctx, scene, view, camera, now, marks, count);
}

/** The damage number's source icon being drawn (see screenLayer): set before each, read by `drawFloaterIcon`, so nothing is allocated per frame. */
const pen: { icon: Icon | null; assets: Assets | null; depth: number } = { icon: null, assets: null, depth: 1 };
let assetsNow: Assets | null = null;
const drawFloaterIcon: FloatIcon = (ctx, x, y, size) => {
  if (pen.icon && pen.assets) drawSourceIcon(ctx, pen.assets, pen.icon, x, y, size, pen.depth);
};

/** Where a character's head is on the screen (device pixels), for names and marks; `y` is the top of its cell. */
function headY(camera: Camera, y: number, spriteH: number): number {
  const ys = camera.ys ?? 1;
  return ys === 1 ? (y + TILE - spriteH - camera.y) * camera.zoom : ((y + FEET_PX - camera.y) * ys - spriteH) * camera.zoom;
}

/** Where a floating number starts (device pixels): over the head in 2D, and over the leaned figure's head in the 3D view. */
function floaterY(camera: Camera, y: number): number {
  const ys = camera.ys ?? 1;
  return ys === 1 ? (y - camera.y) * camera.zoom : ((y + FEET_PX - camera.y) * ys - 15) * camera.zoom;
}

/** The digits style my hero wears, if its art has come. */
function wornDigits(view: View): NonNullable<Puppet['worn']>['digits'] {
  for (const puppet of view.puppets.values()) if (puppet.worn?.digits) return puppet.worn.digits;
  return undefined;
}

/** What is laid over the map at screen resolution: names, numbers, cards and banners, the same over the 2D and the 3D view. */
function screenLayer(
  ctx: CanvasRenderingContext2D, scene: Scene, view: View, camera: Camera, now: number,
  names: ReadonlyArray<{ puppet: Puppet; x: number; y: number }>, count: number,
): void {
  const { canvas } = ctx;
  // Floating numbers and words, drawn at screen resolution so text stays crisp.
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  // Fallen, the hero sees the world drain of colour.
  if (scene.mourning) {
    ctx.globalCompositeOperation = 'saturation';
    ctx.fillStyle = `rgba(128, 128, 128, ${scene.mourning})`;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = `rgba(0, 0, 0, ${scene.mourning * 0.3})`;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  drawVignette(ctx, scene, camera);
  // Device pixels per CSS pixel: the cards' sizes are in CSS pixels, as in the design system.
  const px = canvas.width / (canvas.clientWidth || canvas.width);
  // Companions' names above their heads, in the colour co-op wears everywhere.
  for (let i = 0; i < count; i++) {
    const { puppet, x, y } = names[i]!;
    if (!puppet.label || !puppet.alive) continue;
    const sx = (x + TILE / 2 - camera.x) * camera.zoom;
    nameplate(ctx, puppet.label, sx, headY(camera, y, puppet.sprite.sheet.h), px, { patron: puppet.look?.patron });
  }
  ctx.globalAlpha = 1;

  // Numbers and words rising over characters (PD.fx.number): damage red, healing green, words in their colour.
  let digits: ReturnType<typeof wornDigits>;
  if (view.floaters.length > 0) digits = wornDigits(view);
  for (const floater of view.floaters) {
    const sx = (floater.x - camera.x) * camera.zoom;
    const sy = floaterY(camera, floater.y);
    const numeric = /^\d+$/.test(floater.text);
    const scale = floater.scale ?? 1;
    const kind = floater.word ? 'word' : numeric ? (scale >= 2 ? 'kill' : scale > 1 ? 'big' : 'damage') : /^\+\d+$/.test(floater.text) ? 'heal' : 'word';
    // The damage-digits style my hero wears draws numbers in its glyphs; words stay words.
    const glyphs = digits && kind !== 'word' && /^\+?\d+$/.test(floater.text) ? digits : undefined;
    // A tiny picture of what dealt the damage goes beside the number (no allocation here: the icon was made with the floater).
    let icon: FloatIcon | undefined;
    if (floater.icon && assetsNow) {
      pen.icon = floater.icon;
      pen.assets = assetsNow;
      pen.depth = view.depth;
      icon = drawFloaterIcon;
    }
    if (glyphs && kind !== 'word') floatGlyphs(ctx, glyphs, floater.text, kind, sx, sy, now - floater.start, px, icon);
    else floatNumber(ctx, floater.text, kind, floater.color, sx, sy, now - floater.start, px, icon);
  }
  ctx.globalAlpha = 1;

  fx.drawScreen(ctx, canvas.width, canvas.height, now);

  const middle = scene.cardY ?? scene.middle ?? canvas.height / 2;

  // My level-up: the new level, golden, three tiles over the hero.
  const card = view.levelCard;
  if (card && scene.focus) {
    const x = (scene.focus.x - camera.x) * camera.zoom;
    const y = (scene.focus.y - camera.y) * (camera.ys ?? 1) * camera.zoom - TILE * camera.zoom * 3;
    if (!levelCard(ctx, t.levelCard(card.lvl), x, y, now - card.start, px)) view.levelCard = null;
  }

  // Arriving on a floor: its depth, quietly, a third of the way down the free band (a region's first floor has its card instead).
  const arrival = view.floorTitle;
  if (arrival && !view.depthCard) {
    if (!floorTitle(ctx, arrival.text, canvas.width / 2, scene.cardY ?? middle, now - arrival.start, px)) view.floorTitle = null;
  }

  // A new region on the way down: «Depth 6» and the region's name beside its emblem.
  const descent = view.depthCard;
  const emblems = sheet('ui-map');
  if (descent && emblems) {
    const region = regionIndex(descent.depth);
    const text = descent.intro ? (t.meta.intros[region] ?? '') : '';
    if (!depthCard(ctx, t.depthTitle(descent.depth), t.regionNames[region] ?? '', emblems.image, region, middle, canvas.width, now - descent.start, px, undefined, text)) {
      view.depthCard = null;
    }
  }

  // A boss's title card as it notices the party: its name and epithet on a band across the free middle.
  const intro = view.bossIntro;
  // (When the card is a page element, fl-fx.css, the canvas draws nothing and only lets the intro go when the element has.)
  if (intro && (intro.dom ? now - intro.start >= BOSS_CARD_MS : !bossCard(ctx, t.mobs[intro.kind].toUpperCase(), t.bossEpithets[intro.kind] ?? '', middle, canvas.width, now - intro.start, px))) {
    view.bossIntro = null;
  }

  // «Boss slain», white for a frame, then gold.
  if (view.bannerStart > 0 && !slainCard(ctx, t.bossDown, canvas.width / 2, middle, now - view.bannerStart, px)) view.bannerStart = 0;
}
