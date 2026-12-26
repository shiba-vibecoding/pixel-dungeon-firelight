import { createWorld, LENGTH, T } from '@pd/core';
import { afterEach, expect, it, vi } from 'vitest';
import { floatGlyphs, floatNumber, TIMELINES } from '../src/cards';
import { Fog } from '../src/r3d/fogofwar';
import { MEMORY_DESATURATE } from '../src/r3d/memory';
import type { Scene } from '../src/render';
import type { Assets } from '../src/sprites';
import type { View } from '../src/view';
import { stubBrowser } from './fakedom';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('keeps the original 3D fade, even when sight changes again mid-transition or the floor changes', () => {
  const fog = new Fog();
  const expected = new Float32Array(LENGTH).fill(1);
  const goal = new Float32Array(LENGTH);
  const visible = new Array<boolean>(LENGTH).fill(false);
  const explored = new Array<boolean>(LENGTH).fill(false);
  const pixels = fog.texture.image.data as Uint8Array;
  for (let turn = 0; turn < 24; turn++) {
    const snap = turn % 11 === 0;
    for (let i = 0; i < LENGTH; i++) {
      visible[i] = turn === 3 || (i * 13 + turn) % 97 < 7;
      explored[i] = (i + turn) % 8 < 3;
      goal[i] = visible[i] ? 0 : explored[i] ? 0.55 : 1;
    }
    if (snap) expected.set(goal);
    fog.set(visible, explored, snap);
    for (const ms of [0, 7, 16, 86, 150, 25]) {
      const step = Math.min(100, ms);
      let moving = false;
      for (let i = 0; i < LENGTH; i++) {
        const k = 1 - Math.exp(-step / (goal[i]! < expected[i]! ? 70 : 260));
        const value = expected[i]! + k * (goal[i]! - expected[i]!);
        expected[i] = Math.abs(value - goal[i]!) < 0.004 ? goal[i]! : value;
        if (expected[i] !== goal[i]) moving = true;
      }
      expect(fog.step(ms)).toBe(moving);
      expect(expected.every((v, i) => fog.darkness(i) === v && pixels[i * 4] === Math.round(v * 255))).toBe(true);
    }
  }
  fog.dispose();
});

it('keeps the two fog masks on still frames, updates in-place discoveries and resets on the next floor', async () => {
  stubBrowser();
  vi.stubGlobal('fetch', async () => { throw new Error('offline'); });
  const { render } = await import('../src/render');
  const images: Uint8ClampedArray[] = [];
  const uploads: number[] = [];
  const restore: Array<() => void> = [];
  const mask = {
    getContext: () => ({
      createImageData(w: number, h: number) {
        const data = new Uint8ClampedArray(w * h * 4);
        images.push(data);
        return { data };
      },
      putImageData(image: ImageData) { uploads.push(images.indexOf(image.data)); },
    }),
    addEventListener(_type: string, handler: () => void) { restore.push(handler); },
  };
  vi.spyOn(document, 'createElement').mockImplementation(() => ({ ...mask }) as unknown as HTMLCanvasElement);
  const ctx = {
    canvas: { width: 120, height: 80 }, setTransform() {}, createPattern: () => null,
    drawImage() {}, save() {}, restore() {}, fillRect() {},
  } as unknown as CanvasRenderingContext2D;
  const explored = new Array<boolean>(LENGTH).fill(false);
  const visible = new Array<boolean>(LENGTH).fill(false);
  visible[0] = explored[0] = true;
  const level = { map: new Array<number>(LENGTH).fill(T.EMPTY), depth: 1 };
  const scene = { level, visible, explored, heaps: [], baked: {} } as unknown as Scene;
  const assets = { water: [{ width: 16 }] } as unknown as Assets;
  const view = { puppets: new Map(), flashes: [], projectiles: [], floaters: [], wearQuads: () => ({ count: 0 }) } as unknown as View;
  let now = 0;
  const paint = (ms: number) => render(ctx, scene, view, '', assets, { x: 0, y: 0, zoom: 2 }, now += ms);
  for (let i = 0; i < 120; i++) paint(16);
  expect(images).toHaveLength(2);
  expect(uploads).toEqual([0, 1]);
  expect([...images[0]!.slice(0, 8)]).toEqual([0, 0, 0, 0, 0, 0, 0, 255]);
  expect([...images[1]!.slice(0, 8)]).toEqual([128, 128, 128, 0, 128, 128, 128, Math.round(255 * MEMORY_DESATURATE)]);
  explored[1] = true;
  paint(70);
  expect(uploads).toEqual([0, 1, 0]);
  expect(images[0]![7]).toBe(Math.round((0.55 + 0.45 * Math.exp(-1)) * 255));
  visible[0] = false;
  paint(26);
  expect(images[0]![3]).toBe(Math.round(0.55 * (1 - Math.exp(-0.1)) * 255));
  expect(images[1]![3]).toBe(Math.round(255 * MEMORY_DESATURATE * (1 - Math.exp(-0.1))));
  // A different run can restart at the exact same depth.
  scene.level = { ...scene.level };
  paint(0);
  expect(images[0]![3]).toBe(140);
  uploads.length = 0;
  restore[0]!();
  paint(16);
  expect(uploads).toEqual([0, 1]);
  expect(images).toHaveLength(2);
});

it('drops numbers once the animation is over, respecting each start time', async () => {
  stubBrowser();
  vi.stubGlobal('fetch', async () => { throw new Error('offline'); });
  const { View } = await import('../src/view');
  const world = createWorld(17);
  const view = new View({} as Assets);
  const number = { text: '1', color: '#fff', start: 100, x: 16, y: 16 };
  const word = { ...number, text: 'Miss', start: 250 };
  view.floaters = [number, word];
  view.sync(world, number.start + TIMELINES.number.dur - 1);
  expect(view.floaters).toEqual([number, word]);
  view.sync(world, number.start + TIMELINES.number.dur);
  expect(view.floaters).toEqual([word]);
  view.sync(world, word.start + TIMELINES.number.dur);
  expect(view.floaters).toHaveLength(0);
});

it('draws the opaque damage outline once, keeping the correct position, source icon and translucent outlines', () => {
  stubBrowser();
  const fillText = vi.fn();
  const drawImage = vi.fn();
  const icon = vi.fn();
  const ctx = {
    fillText, drawImage, measureText: () => ({ width: 40 }),
    setTransform() {}, save() {}, restore() {},
  } as unknown as CanvasRenderingContext2D;
  const mask = { getContext: () => ctx, addEventListener() {} } as unknown as HTMLCanvasElement;
  Object.defineProperty(document, 'fonts', { value: { check: () => true } });
  const create = vi.spyOn(document, 'createElement').mockImplementation(() => ({ ...mask }) as HTMLCanvasElement);
  for (let frame = 0; frame < 24; frame++) floatNumber(ctx, '12', 'damage', '', 199, 300, frame * 16, 2, icon);
  expect(fillText).toHaveBeenCalledTimes(9);
  expect(drawImage).toHaveBeenCalledTimes(24);
  const first = create.mock.results[0]!.value as HTMLCanvasElement;
  expect(drawImage).toHaveBeenLastCalledWith(first, 200 - first.width / 2, 300 - 8 - 24 - 48);
  expect(icon).toHaveBeenLastCalledWith(ctx, 147, 236, 28);
  floatNumber(ctx, '12', 'damage', '', 199, 300, 410, 2, icon);
  expect(fillText).toHaveBeenCalledTimes(18);
  floatNumber(ctx, '12', 'damage', '', 199, 300, 20, 1.25, icon);
  expect(fillText).toHaveBeenCalledTimes(27);
  for (let n = 1; n <= 100; n++) floatNumber(ctx, String(n), 'heal', '', 199, 300, 20, 2);
  expect(create).toHaveBeenCalledTimes(8);
  // Large numbers are painted directly, not cropped to fit a smaller cache entry.
  const stamps = drawImage.mock.calls.length;
  floatNumber(ctx, '100', 'kill', '', 199, 300, 20, 3);
  expect(drawImage).toHaveBeenCalledTimes(stamps);
});

it('raises styled damage digits by the same CSS distance on 1x, 2x and 3x screens', () => {
  const art = { image: {} as HTMLImageElement, w: 7, h: 9, glyphs: '0123456789', advance: 6 };
  const top: number[] = [];
  const ctx = {
    save() {}, restore() {},
    drawImage(_img: unknown, _sx: number, _sy: number, _w: number, _h: number, _x: number, y: number) { top.push(y); },
  } as unknown as CanvasRenderingContext2D;
  for (const px of [1, 2, 3]) {
    for (const [kind, scale] of [['damage', 2], ['big', 3], ['kill', 4]] as const) {
      top.length = 0;
      for (const t of [0, 400]) floatGlyphs(ctx, art, '5', kind, 100 * px, 200 * px, t, px);
      expect((top[0]! - top[1]!) / px).toBe(8 * scale);
    }
  }
});
