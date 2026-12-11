import { LENGTH, T, WIDTH } from '@pd/core';
import { afterEach, expect, it, vi } from 'vitest';
import { stubBrowser } from './fakedom';
import type { Scene } from '../src/render';
import type { Assets } from '../src/sprites';
import type { View } from '../src/view';

afterEach(() => vi.unstubAllGlobals());

it('draws just the visible runs of water and skips transparent fog on an all-lit backdrop', async () => {
  stubBrowser();
  vi.stubGlobal('fetch', async () => { throw new Error('offline'); });
  vi.stubGlobal('DOMMatrix', class { translate() { return this; } });
  const { render } = await import('../src/render');
  const strips: number[][] = [];
  const pattern = { setTransform() {} };
  const ctx = {
    canvas: { width: 64, height: 32 }, fillStyle: null as unknown,
    setTransform() {}, createPattern: () => pattern, drawImage() {}, save() {}, restore() {},
    fillRect(...rect: number[]) { if (this.fillStyle === pattern) strips.push(rect); },
  };
  const map = new Array<number>(LENGTH).fill(T.WATER);
  map[WIDTH + 2] = T.EMPTY;
  const all = new Array<boolean>(LENGTH).fill(true);
  const scene = { level: { map, depth: 1 }, explored: all, visible: all, heaps: [], baked: {} } as unknown as Scene;
  const assets = { water: [{ width: 16 }] } as unknown as Assets;
  const view = {
    puppets: new Map(), flashes: [], projectiles: [], floaters: [], wearQuads: () => ({ count: 0 }),
  } as unknown as View;
  const paint = (x: number, y: number) => render(ctx as unknown as CanvasRenderingContext2D, scene, view, '', assets, { x, y, zoom: 2 }, 1000);
  paint(24, 16);
  expect(strips).toEqual([[16, 16, 16, 16], [48, 16, 16, 16]]);
  strips.length = 0;
  paint(-8, -8);
  expect(strips).toEqual([[0, 0, 32, 16]]);
  strips.length = 0;
  paint(0, 31.9);
  expect(strips).toEqual([[0, 32, 32, 16]]);
});
