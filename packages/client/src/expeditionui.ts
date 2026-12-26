import { BOONS, type BoonId, CHALLENGES, type World } from '@pd/core';
import { audio } from './audio';
import { boonSprite } from './boons';
import { conflicts, crew, type Expedition, expeditionCode, expeditionOf, expeditionSeeds, milestone, readExpedition } from './expedition';
import { capitalize, lang, t } from './i18n';
import { button, el, info, show, showConfirm, toast, windowOf } from './screens';
import { shareExpedition } from './telegram';
import './expedition.css';

const ru = lang === 'ru';
export const expeditionTitle = ru ? 'Экспедиция' : 'Expedition';
export const replayExpedition = ru ? 'Повторить экспедицию' : 'Replay expedition';
const shareLabel = ru ? 'Поделиться' : 'Share';
const objective: Record<BoonId, string> = ru ? {
  alchemist: 'Сварить 2 зелья', scholar: 'Добраться до тюрьмы', purse: 'Найти 500 золота',
  supplies: 'Достичь 8-го уровня', whetstone: 'Победить 20 врагов', cartographer: 'Дойти до пещер',
} : {
  alchemist: 'Brew 2 potions', scholar: 'Reach the prison', purse: 'Collect 500 gold',
  supplies: 'Reach level 8', whetstone: 'Defeat 20 enemies', cartographer: 'Reach the caves',
};

export function goalText(plan: Expedition, world?: World): string {
  const title = objective[plan.boon];
  if (!world) return title;
  const { current, target } = milestone(world);
  return current >= target ? (ru ? 'Цель выполнена: ' : 'Goal met: ') + title : title + ' · ' + current + '/' + target;
}

function inviteTo(plan: Expedition, result = ''): void {
  const code = expeditionCode(plan);
  const title = t.classes[plan.hero] + ' · ' + t.guide.boons[plan.boon][0];
  const challenge = result ? (ru ? 'Побьёшь мой результат?' : 'Can you beat my run?') :
    (ru ? 'Как далеко зайдёшь ты?' : 'How far can you go?');
  const text = [expeditionTitle + ' ' + code, title, result || objective[plan.boon], challenge].join('\n');
  void shareExpedition(code, text).then((outcome) => {
    if (outcome === 'copied') toast(t.linkCopied);
    else if (outcome === 'failed') toast(t.ranked.shareFailed);
  }).catch(() => toast(t.ranked.shareFailed));
}

/** The pause window is also a way to send the same start to someone else. */
export function expeditionStatus(plan: Expedition, world: World): HTMLElement {
  const boon = t.guide.boons[plan.boon];
  const active = CHALLENGES.flatMap((c, i) => (plan.challenge & c.mask) ? [t.meta.challengeList[i]![0]] : []);
  const goal = goalText(plan, world);
  const depth = Math.max(world.reached ?? 0, world.heroes[0]!.depth);
  const result = world.over ? [world.victory ? (ru ? 'Победа!' : 'Victory!') : t.newDepth(depth), goal].join(' · ') : '';
  return el('div', { className: 'fl-exp-status' },
    info(boon.join(': ') + (active.length ? ' · ' + active.join(', ') : ''), 'pd-note'),
    info(goal, 'pd-note pd-gold'),
    button(shareLabel + '\n' + expeditionCode(plan), () => inviteTo(plan, result), 'quiet'));
}

interface Options {
  initial: Expedition;
  saved: World | null;
  damaged: boolean;
  onClose(): void;
  play(plan: Expedition, fresh: boolean): void;
  hold: number;
}

export function showExpedition(options: Options): void {
  let draft = { ...options.initial };
  const saved = options.saved && expeditionOf(options.saved);
  const hero = options.saved?.heroes[0];
  const head = el('div', { className: 'fl-exp-crew' });
  const gifts = el('div', { className: 'fl-exp-gifts' });
  const effect = el('div', { className: 'fl-exp-effect', ariaLive: 'polite' });
  const switches = el('div', { className: 'pd-challenges' });
  const choice = (name: string, parent: HTMLElement, act: () => void): HTMLButtonElement => {
    const node = el('button', { type: 'button', ariaLabel: name, title: name, onclick: () => {
      audio.play('click');
      act();
      refresh();
    } });
    parent.append(node);
    return node;
  };
  const faces = crew.map((kind, i) => {
    const node = choice(t.classes[kind], head, () => { draft.hero = kind; });
    const face = el('i');
    face.style.setProperty('--av', String(i));
    node.append(face);
    return node;
  });
  const icons = BOONS.map((id) => {
    const node = choice(t.guide.boons[id][0], gifts, () => { draft.boon = id; });
    const sprite = el('i', { className: 'pd-item' });
    sprite.dataset.i = String(boonSprite(id));
    node.append(sprite);
    return node;
  });
  const summary = el('summary');
  const rows = CHALLENGES.map(({ mask }, i) => {
    const [name, desc] = t.meta.challengeList[i]!;
    const node = choice(name, switches, () => { draft.challenge ^= mask; });
    node.className = 'pd-challenge';
    node.setAttribute('role', 'switch');
    const icon = el('i', { className: 'pd-ch-icon' });
    icon.style.setProperty('--c', String(i));
    const note = el('span', { className: 'pd-ch-desc', textContent: desc });
    node.append(icon, el('span', { className: 'pd-ch-text' }, el('span', { className: 'pd-ch-name', textContent: name }), note), el('span', { className: 'pd-switch-box' }));
    return node;
  });
  const field = el('input', { className: 'pd-input', maxLength: 24, spellcheck: false, autocomplete: 'off',
    ariaLabel: ru ? 'Код экспедиции' : 'Expedition code' });
  field.onfocus = () => field.select();
  const invalid = el('span', { className: 'pd-note', role: 'alert' });
  const start = button(ru ? 'В путь' : 'Set out', () => {
    if (!saved && !options.damaged) return options.play(draft, true);
    showConfirm(ru ? 'Заменить экспедицию?' : 'Replace expedition?',
      ru ? 'Прогресс прошлой экспедиции будет потерян. Обычная игра и Подземелье дня сохранятся.'
        : 'Your previous expedition will be lost. Your regular run and daily dungeon are safe.',
      ru ? 'Заменить' : 'Replace', t.cancel, () => options.play(draft, true), open, undefined, { hold: options.hold });
  }, 'primary');
  const send = button(shareLabel, () => inviteTo(draft));
  const reroll = button(ru ? 'Другая карта' : 'New map', () => {
    draft.seed = (draft.seed + 1 + Math.floor(Math.random() * (expeditionSeeds - 1))) % expeditionSeeds;
    refresh();
  }, 'quiet');
  const title = el('div', { className: 'fl-exp-line' });
  const refresh = (edit = false): void => {
    start.disabled = send.disabled = false;
    invalid.hidden = true;
    field.removeAttribute('aria-invalid');
    if (!edit) field.value = expeditionCode(draft);
    faces.forEach((face, i) => face.setAttribute('aria-pressed', String(crew[i] === draft.hero)));
    const [name, desc] = t.guide.boons[draft.boon];
    title.textContent = t.classes[draft.hero] + ' · ' + name;
    effect.replaceChildren(info(capitalize(desc), 'pd-note'), info((ru ? 'Цель: ' : 'Goal: ') + goalText(draft), 'pd-note pd-gold'));
    icons.forEach((node, i) => {
      node.setAttribute('aria-pressed', String(BOONS[i] === draft.boon));
      node.disabled = Boolean(conflicts(BOONS[i]!) & draft.challenge);
    });
    const active: string[] = [];
    rows.forEach((row, i) => {
      const bit = CHALLENGES[i]!.mask;
      row.disabled = Boolean(conflicts(draft.boon) & bit);
      row.setAttribute('aria-checked', String(Boolean(draft.challenge & bit)));
      if (draft.challenge & bit) active.push(t.meta.challengeList[i]![0]);
    });
    summary.textContent = t.meta.challenges + ' · ' + (active.join(', ') || (ru ? 'без испытаний' : 'none'));
  };
  field.oninput = () => {
    const decoded = readExpedition(field.value);
    if (decoded) {
      draft = decoded;
      refresh(true);
    } else {
      start.disabled = send.disabled = true;
      field.setAttribute('aria-invalid', 'true');
      invalid.hidden = false;
      invalid.textContent = ru ? 'Проверь код: 5 знаков, затем ещё 4.' : 'Check the code: 5 characters, then 4 more.';
    }
  };
  field.onblur = () => { if (!start.disabled) field.value = expeditionCode(draft); };
  const resume = saved && hero && button(t.continueRun + ' · ' + t.classes[hero.heroClass] + ' · ' + t.newDepth(hero.depth), () => options.play(saved, false), 'ally');
  const box = windowOf({ title: expeditionTitle, className: 'fl-exp', onClose: options.onClose },
    el('div', { className: 'pd-scroll fl-exp-body' },
      resume, info(ru ? 'Поделись кодом или введи чужой. Отдельное сохранение на устройстве. Без рейтинга и наград. Попытка дня не тратится.' :
        'Share your code or enter a friend’s. Separate save on this device. No ranking or rewards. Keeps your daily attempt.', 'pd-note'),
      el('div', { className: 'fl-exp-code' }, field, reroll), invalid, head, title, gifts, effect,
      el('details', {}, summary, info(ru ? 'Недоступные сочетания дара и испытаний затемнены.' : 'Incompatible boons and challenges are dimmed.', 'pd-note'), switches)),
    el('div', { className: 'pd-row' }, send, start));
  function open(): void { show(box, options.onClose); }
  refresh();
  open();
}
