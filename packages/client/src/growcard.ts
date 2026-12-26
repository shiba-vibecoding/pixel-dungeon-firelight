import type { Hero, Item, World } from '@pd/core';
import { type Compare, compare, segments } from './growth';
import { h, vars } from './growdom';
import { gi } from './growicons';
import { locale } from './i18n';
import { G } from './i18n-grow';

/** A pack or shop item against what the hero uses, including an empty slot. Never rate a hidden level as an upgrade. */
export function compareBlock(hero: Hero, item: Item, world?: World): HTMLElement | null {
  const c = compare(hero, item, world);
  if (!c?.worn) return null;
  const before = c.worn;
  const after = c.this;
  const weapon = c.kind === 'weapon';
  const known = before.known && after.known;
  const words = G.card;
  const table = h('table', 'fl-cmp-stats');
  const box = h('div', 'fl-cmp', table);
  const title = (name: string, side: Compare['this']) => h('th', '', name, !side.known && '?');
  table.append(h('thead', '', h('tr', '', h('th'), title(words.now, before), title(words.after, after))));
  const rows = h('tbody');
  table.append(rows);
  const row = (label: string, was: string, next: string, delta: number, bars = false): void => {
    const tone = !known || delta === 0 ? '' : delta > 0 ? 'up' : 'down';
    rows.append(h('tr', '', h('th', '', label), h('td', '', was, bars && range(before)),
      h('td', tone, tone && gi(tone, 8, 1.5), next, bars && range(after))));
  };

  const top = Math.max(1, before.hi, after.hi);
  const range = (side: Compare['this']): HTMLElement => {
    const bar = h('span', side.known ? 'fl-range' : 'fl-range unknown', h('i'));
    vars(bar, { '--lo': Math.max(0, weapon ? side.lo / top : 0), '--hi': Math.max(0, side.hi / top) });
    return bar;
  };
  const figure = (side: Compare['this']) => weapon ? `${side.lo}–${side.hi}` : `0–${side.hi}`;
  // Do not call a higher maximum better when the minimum went down.
  const lo = after.lo - before.lo;
  const hi = after.hi - before.hi;
  row(weapon ? words.damage : words.armor, figure(before), figure(after), lo * hi < 0 ? 0 : lo + hi, true);
  if (before.bonus || after.bonus) {
    const extra = (n: number) => n ? `+0–${n}` : '0';
    row(words.bonus, extra(before.bonus), extra(after.bonus), after.bonus - before.bonus);
  }
  row(weapon ? G.passport.stats.acc : G.passport.stats.eva, String(before.skill), String(after.skill), after.skill - before.skill);
  // Relative speed cancels shared modifiers (slow, haste, a berserker surrounded by foes).
  const rate = Math.round(100 * after.rate / before.rate);
  row(weapon ? words.attackRate : words.moveRate, '100%', `${rate}%`, rate - 100);
  row(words.requires, hero[c.kind] ? String(before.str) : '—', String(after.str), 0);

  if (c.heavier) box.append(h('span', 'pd-note fl-cmp-heavy', gi('heavy'), words.shortage(c.heavier) + (after.known ? '' : '?')));
  if (c.swap === null) box.append(h('span', 'pd-note fl-cmp-heavy', gi('cursed'), words.locked));
  else {
    const turns = c.swap.toLocaleString(locale, { maximumFractionDigits: 2 });
    box.append(h('span', 'pd-note fl-cmp-cost', words.swap(turns), !known && '?'));
  }
  if (!known || c.hiddenRing) box.append(h('span', 'pd-note fl-tip', gi('unknown'),
    ((known ? '' : words.typical) + (c.hiddenRing ? G.passport.hiddenRing : '')).trim()));
  return box;
}

/** The progress toward knowing as segments (growth.ts segments: ten at most, each a whole number of steps). */
export function segsBar(done: number, of: number): HTMLElement {
  const s = segments(done, of);
  const bar = h('div', 'fl-segs');
  vars(bar, { '--n': s.n });
  const filled = Math.floor(done / s.per);
  for (let i = 0; i < s.n; i++) bar.append(h('i', i < filled ? 'full' : i === filled && done % s.per > 0 ? 'next' : ''));
  bar.setAttribute('role', 'progressbar');
  bar.setAttribute('aria-valuemin', '0');
  bar.setAttribute('aria-valuemax', String(of));
  bar.setAttribute('aria-valuenow', String(done));
  return bar;
}
