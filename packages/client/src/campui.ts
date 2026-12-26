import type { EffectId, HeroClass, SkinVariant } from '@pd/core';
import { audio } from './audio';
import { boonSprite } from './boons';
import { Camp, type CampScene, campClasses, CAMP_ORDER, seasonOf } from './camp';
import type { Profile } from './checked';
import { locale, t } from './i18n';
import { P } from './i18n-photo';
import { countChallenges } from './challenge-info';
import { boardCloses, type CardFallback, countdown, profileCard } from './rankui';
import { button, el, show } from './screens';
import { rankIcon, trophyKind } from './trophyicons';

/*
 * «Привал» as a screen (design system v18, migration.md): the live scene (camp.ts) with the player's card,
 * the edge icons, and the sheet of the day's dungeon and the ways in, over it. It replaces the old title:
 * the class is chosen on the scene, not on a form; everything the title did is kept: the daily dungeon in its
 * states, the profile, the boards, the shop, the settings, the challenges; and the guide («Памятка»).
 */

export interface DailyRulesView {
  /** The hardship's place in the challenges' sheet and its name. */
  hardship: { index: number; name: string; info: string };
  /** The boon's item in items.png, its name and what it gives. */
  boon: { sprite: number; name: string; info: string };
}

export interface CampScreenOptions {
  /** The class on the scene: the saved run's, or the one picked for a new game. */
  heroClass: string;
  /** The solo run that can be continued, if any. */
  save: { heroClass: HeroClass; lvl: number; depth: number } | null;
  name: string;
  /** The server's word on the player, once it has told. */
  profile: Profile | null;
  fallback: CardFallback;
  /** The camp worn, and the looks on it (Pixel-Mart). */
  scene: CampScene;
  skinOf: (heroClass: string) => SkinVariant | undefined;
  effect?: EffectId;
  frame?: string;
  /** The hero on the scene changed (a swipe or an arrow). */
  onClass(heroClass: string): void;
  onContinue(): void;
  onSolo(): void;
  expedition: { title: string; onOpen(): void };
  onDaily(): void;
  /** Shows today's board; absent without checked runs. */
  onDailyBoard?: () => void;
  /** The daily dungeon today, as the server knows it; absent without checked runs. */
  dailyState?: { state: 'open' | 'going' | 'done'; place: number | null; total: number };
  onPractice?: () => void;
  rules?: DailyRulesView;
  /** The UTC day turned over while the camp stood: the rules shown are yesterday's. */
  onNewDay?: () => void;
  onRankings(): void;
  onMart(): void;
  onSettings(): void;
  /** The camera at the edge: a snapshot of the camp for the photo mode. */
  onPhoto(): void;
  /** The mail icon: absent without the server's mailbox; its count of letters not claimed. */
  mail?: { count: number; onOpen(): void };
  challenges: number;
  onChallenges(): void;
  /** The newcomer's guide («Памятка»), the journal's tab, from the camp too. */
  onGuide(entry?: string): void;
}

/** An icon at the camp's edge: its label for readers, and a count (or a dot) over it. */
function edgeIcon(kind: string, label: string, onClick: () => void, count?: number | 'dot'): HTMLButtonElement {
  const badge = count === undefined || count === 0 ? null : el('span', { className: `pd-count${count === 'dot' ? ' dot' : ''}`, textContent: count === 'dot' ? '' : String(count) });
  const node = el(
    'button',
    {
      className: `pd-camp-icon ${kind}`,
      ariaLabel: badge && count !== 'dot' ? `${label}, ${count}` : label,
      title: label,
      onclick: () => {
        audio.play('click');
        onClick();
      },
    },
    el('i'),
    badge,
  );
  node.type = 'button';
  return node;
}

/**
 * Under the day's rules: each in a line of words (what the hardship does, what the boon gives), then the countdown to the next
 * daily dungeon and when that is on the player's own clock (the day is UTC: core verify.ts dayOf).
 */
function dailyInfo(options: CampScreenOptions): HTMLElement {
  const node = el('div', { className: 'pd-daily-info' });
  const { rules } = options;
  if (rules) {
    node.append(
      el('span', { className: 'bad', textContent: t.camp.dailyHardship(rules.hardship.name, rules.hardship.info) }),
      el('span', { className: 'boon', textContent: t.camp.dailyBoon(rules.boon.name, rules.boon.info) }),
      button(t.guide.allBoons, () => options.onGuide('boons'), 'quiet'),
    );
  }
  const next = el('span', { className: 'timer' });
  const resets = el('span', { className: 'timer' });
  node.append(next, resets, el('span', { className: 'timer', textContent: t.camp.attemptHint }));
  const opened = Date.now();
  const closes = boardCloses(opened);
  resets.textContent = t.camp.dailyResets(new Date(closes).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' }));
  let started = false;
  const tick = (): void => {
    const now = Date.now();
    if (now >= closes) {
      if (node.isConnected) options.onNewDay?.();
      return;
    }
    next.textContent = t.camp.dailyNext(countdown(closes - now));
    if (!started || node.isConnected) {
      started = true;
      window.setTimeout(tick, Math.min(30_000, closes - now + 500));
    }
  };
  tick();
  return node;
}

/** The time to the day's close, short: «5 ч» (the last hour: minutes). */
function left(): string {
  const ms = Math.floor(Date.now() / 86_400_000 + 1) * 86_400_000 - Date.now();
  const hours = Math.floor(ms / 3_600_000);
  return hours >= 1 ? t.camp.left(hours, true) : t.camp.left(Math.max(1, Math.ceil(ms / 60_000)), false);
}

/** The compact block of the day's dungeon: its rules (hardship red, boon green, the attempts) and the way down. */
function dailyBlock(options: CampScreenOptions): HTMLElement {
  const day = options.dailyState;
  const done = day?.state === 'done';
  // Under the title (design v20, CampRules): the attempt and the time to the day's close (00:00 UTC), or, once played, the place.
  const chipText = done
    ? day.place !== null ? t.camp.placeOf(day.place) : t.camp.played
    : `${day?.state === 'going' ? t.ranked.dailyChipGoing : t.camp.attempt} · ${left()}`;
  const chip = el('small', { className: 'pd-daily-left' });
  if (done && day.place !== null && day.place <= 3) chip.append(rankIcon(trophyKind('daily', day.place), { x1: true }));
  chip.append(chipText);
  if (options.onDailyBoard) {
    chip.setAttribute('role', 'button');
    chip.tabIndex = 0;
    chip.style.cursor = 'pointer';
    chip.title = t.camp.board;
    chip.setAttribute('aria-label', `${chipText}. ${t.camp.board}`);
    const open = (): void => {
      audio.play('click');
      options.onDailyBoard!();
    };
    chip.onclick = open;
    chip.onkeydown = (event) => {
      if (event.key === 'Enter' || event.key === ' ') open();
    };
  }
  const { rules } = options;
  const rulesNode = el('div', { className: 'pd-daily-rules' });
  if (rules) {
    const hardship = el('i', { className: 'pd-ch-mini' });
    hardship.style.setProperty('--c', String(rules.hardship.index));
    const boon = el('i', { className: 'pd-item' });
    boon.dataset.i = String(rules.boon.sprite);
    rulesNode.ariaLabel = `${t.camp.today} ${rules.hardship.name}, ${rules.boon.name} — ${rules.boon.info}`;
    rulesNode.append(
      // The day's hardship and boon are the day's rules, the same for everyone: said so on the card (and on the boards).
      el('em', { className: 'pd-rules-title', textContent: t.camp.rulesTitle }),
      el('span', { className: 'bad' }, hardship, rules.hardship.name),
      el('span', { className: 'boon', title: rules.boon.info }, boon, rules.boon.name),
    );
  }
  // The words (what the hardship does, what the boon gives, the countdown, the attempt) stay folded: the camp is the hero's scene,
  // not a page of text. A tap on the rules opens them, another folds them away.
  const info = dailyInfo(options);
  info.hidden = true;
  if (rules) {
    rulesNode.append(el('span', { className: 'more', textContent: '?' }));
    rulesNode.setAttribute('role', 'button');
    rulesNode.tabIndex = 0;
    rulesNode.style.cursor = 'pointer';
    rulesNode.setAttribute('aria-expanded', 'false');
    const toggle = (): void => {
      audio.play('click');
      info.hidden = !info.hidden;
      rulesNode.setAttribute('aria-expanded', String(!info.hidden));
    };
    rulesNode.onclick = toggle;
    rulesNode.onkeydown = (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        toggle();
      }
    };
  }
  return el(
    'div',
    { className: `pd-daily compact${done ? ' done' : ''}` },
    el('div', { className: 'pd-daily-title' }, el('h3', { textContent: t.daily }), chip),
    rulesNode,
    info,
    done && options.onPractice ? button(t.ranked.practice2, options.onPractice) : button(t.descendDaily, options.onDaily),
  );
}

/** What the camp shows and the game drives. */
export interface CampScreen {
  camp: Camp;
}

/** Puts the camp on screen. The scene draws when `camp.frame(now)` is called (main.ts's frame loop). */
export function showCamp(options: CampScreenOptions): CampScreen {
  const root = el('main', { className: 'pd-camp' });
  root.id = 'camp';
  const classes = campClasses();
  const first = Math.max(0, classes.indexOf(options.heroClass));
  const avatar = (name: string): number => Math.max(0, CAMP_ORDER.indexOf(name));

  /** The portrait: the class's avatar in avatars.png. */
  const portrait = (name: string): { avatar: number } => ({ avatar: avatar(name) });

  const card = (): HTMLElement =>
    profileCard({
      name: options.name, ...portrait(camp.heroClass), heroClass: camp.heroClass, ...(options.frame ? { frame: options.frame } : {}), profile: options.profile, fallback: options.fallback, onOpen: options.onRankings,
    });
  const top = el('div', { className: 'pd-camp-top' });

  const edges = el(
    'div',
    { className: 'pd-camp-edges' },
    el(
      'nav',
      { className: 'pd-camp-edge left' },
      ...(options.mail ? [edgeIcon('mail', t.camp.mail, options.mail.onOpen, options.mail.count)] : []),
    ),
    el(
      'nav',
      { className: 'pd-camp-edge right' },
      edgeIcon('ranks', t.camp.ranks, options.onRankings),
      edgeIcon('mart', t.camp.mart, options.onMart),
      edgeIcon('photo', P.camera, options.onPhoto),
      edgeIcon('prefs', t.camp.prefs, options.onSettings),
    ),
  );

  // The way in: «Continue» goes on with the saved run (its hero on the button); «New game» starts with the class on the scene.
  const { save } = options;
  const on = countChallenges(options.challenges);
  const challenges = button(t.meta.challenges, options.onChallenges, 'pd-ch-btn');
  const cup = el('i', { className: 'pd-icon' });
  cup.style.cssText = `width:24px;height:24px;background-image:var(--spr-challenge-${on ? 'on' : 'off'})`;
  challenges.prepend(cup);
  if (on) challenges.append(el('b', { className: 'pd-ch-n', textContent: String(on) }));
  const guide = button(t.guide.tab, options.onGuide);
  const expedition = button(options.expedition.title, options.expedition.onOpen, 'fl-exp-open');
  const map = el('i', { className: 'pd-item' });
  map.dataset.i = String(boonSprite('cartographer'));
  expedition.prepend(map);
  const actions = el('div', { className: 'pd-actions' });
  if (save) {
    // The saved run's hero on the button (design v20, CampFace): a 44 px portrait, «Warrior · lv 7 · depth 9» left-aligned.
    // It is the run's hero (and look), whatever class the scene shows for a new game.
    const resume = button('', options.onContinue, 'primary big stacked with-face');
    const heroFace = portrait(save.heroClass);
    const faceHead = el('i');
    faceHead.style.setProperty('--av', String(heroFace.avatar));
    const face = el('span', { className: 'pd-camp-face' }, faceHead);
    face.setAttribute('aria-hidden', 'true');
    resume.append(
      face,
      el('span', { className: 'pd-btn-label', textContent: t.continueRun }),
      el('span', { className: 'pd-btn-sub', textContent: t.continueMeta(t.camp.cls[avatar(save.heroClass)] ?? t.classes[save.heroClass], save.lvl, save.depth) }),
    );
    actions.append(resume, el('div', { className: 'pd-row' }, button(t.newRun, options.onSolo), challenges), el('div', { className: 'pd-row' }, expedition, guide));
  } else {
    const fresh = button(t.solo, options.onSolo, 'primary big stacked');
    const sub = el('span', { className: 'pd-btn-sub', textContent: t.camp.cls[first] ?? '' });
    fresh.append(sub);
    actions.append(fresh, expedition, el('div', { className: 'pd-row' }, challenges, guide));
    // The label under «New game» follows the hero on the scene.
    root.addEventListener('pd-camp-hero', () => {
      sub.textContent = t.camp.cls[avatar(camp.heroClass)] ?? '';
    });
  }
  const sheet = el('div', { className: 'pd-camp-sheet' }, dailyBlock(options), actions);
  const ui = el('div', { className: 'pd-camp-ui' }, top, edges, sheet);

  const camp = new Camp(root, {
    scene: options.scene, season: seasonOf(new Date()), hero: first, skinOf: options.skinOf, effect: options.effect ?? null, fill: true,
    onHero: (name) => {
      options.onClass(name);
      top.replaceChildren(card());
      root.dispatchEvent(new Event('pd-camp-hero'));
    },
  });
  top.append(card());
  root.append(ui);
  show(root, null, true);

  // The hero by the fire stands in the middle of the room between the name card and the sheet, as big as that room allows:
  // the scene's pixel is a whole number of screen pixels, 4 at the least (a short window), 10 at the most.
  // On a short screen the room between the card and the sheet holds fewer than the four icons of the right edge: the camera icon goes over to
  // the left edge under the mail, and the logo and the icons are a little smaller (.tight), so that none is hidden behind the day's block.
  const leftNav = edges.querySelector<HTMLElement>('.pd-camp-edge.left')!;
  const rightNav = edges.querySelector<HTMLElement>('.pd-camp-edge.right')!;
  const photoIcon = rightNav.querySelector<HTMLElement>('.photo')!;
  const prefsIcon = rightNav.querySelector<HTMLElement>('.prefs')!;
  let tight = false;
  const fit = (): void => {
    const box = root.getBoundingClientRect();
    // Measure the actual scene, including when the sheet sits beside it.
    // Four buttons need 10 + 4 * 48 + 3 * 6 = 220 px. Leave room for the logo
    // growing back before switching out of compact mode, to prevent oscillation.
    let scene = edges.getBoundingClientRect();
    const compact = scene.height < 220 + (tight ? (box.width >= 900 ? 68 : 23) : 0);
    if (compact !== tight) {
      tight = compact;
      root.classList.toggle('tight', tight);
      if (tight) leftNav.append(photoIcon);
      else rightNav.insertBefore(photoIcon, prefsIcon);
      scene = edges.getBoundingClientRect();
    }
    // The fire and the hero span some 64 scene pixels across (camp.ts FIRE at 24, HERO at 50): they fit the width with a margin.
    const scale = Math.max(4, Math.min(10, Math.floor(scene.height / 56), Math.floor(scene.width / 66)));
    camp.setScale(scale);
    camp.resize();
    // Their middle (scene x 38) at the middle of the screen, not the scene's own (x 47).
    const left = `${Math.round(scene.left - box.left + scene.width / 2 + 9 * scale)}px`;
    camp.canvas.style.left = left;
    camp.layer.style.left = left;
    // Scene row 112 is the middle of the hero and the fire (camp.ts HERO, FIRE).
    camp.shift(Math.min(camp.ext, Math.round(scene.top - box.top + scene.height / 2 - 112 * scale)));
  };
  const refit = (): void => {
    camp.resize();
    fit();
  };
  refit();
  // The card, and the sheet (the day's rules opened, a new language) change the room too, and so does Telegram's safe area at the top.
  if (typeof ResizeObserver === 'function') {
    // In the next frame: a refit that changes a watched size inside the observer's own callback is what the browser calls a loop.
    let queued = 0;
    const watch = new ResizeObserver(() => {
      if (queued) return;
      queued = requestAnimationFrame(() => {
        queued = 0;
        refit();
      });
    });
    for (const node of [root, top, edges, sheet]) watch.observe(node, { box: 'border-box' });
  }
  return { camp };
}
