import { afterEach, describe, expect, it, vi } from 'vitest';

// Exercise the real bus, ambience and timer management without a browser's audio device.
let hidden = false;
let hide: () => void;
let show: () => void;
vi.mock('../src/lifecycle', () => ({
  paused: () => hidden,
  onPause: (fn: () => void) => { hide = () => { hidden = true; fn(); }; },
  onResume: (fn: () => void) => { show = () => { hidden = false; fn(); }; },
}));
vi.mock('../src/music', () => ({
  songLength: () => ({ loop: 1 }),
  MusicPlayer: class {
    timer = 0;
    setIntensity(): void {}
    play(): void { this.timer ||= window.setInterval(() => undefined, 40); }
    pause(): void { window.clearInterval(this.timer); this.timer = 0; }
    dispose(): void { this.pause(); }
  },
}));
const synth = vi.fn(() => ({}));
vi.mock('../src/sfx-synth', () => ({ SFX: { coin: {}, drip: {}, trickle: {} }, makeBuffer: synth }));

function node() {
  const param = {
    value: 0, setTargetAtTime() {}, setValueAtTime() {}, exponentialRampToValueAtTime() {}, cancelScheduledValues() {},
  };
  return {
    gain: param, threshold: param, knee: param, ratio: param, attack: param, release: param,
    frequency: param, Q: param, playbackRate: param, detune: param,
    connect: (to: unknown) => to, disconnect() {}, start() {}, stop() {},
  };
}

async function setup(saved: Record<string, string> = {}, failures = 0) {
  vi.resetModules();
  vi.useFakeTimers();
  vi.stubGlobal('window', globalThis);
  vi.stubGlobal('localStorage', { getItem: (key: string) => saved[key] ?? null, setItem() {}, removeItem() {} });
  let tap!: () => void;
  vi.stubGlobal('addEventListener', (event: string, fn: () => void) => { if (event === 'pointerdown') tap = fn; });
  let attempts = 0;
  const suspend = vi.fn(async () => {});
  const resume = vi.fn(async () => {});
  // Deliberately no stereo panner: some WebViews have only the basic nodes.
  vi.stubGlobal('AudioContext', class {
    constructor() { if (attempts++ < failures) throw new Error('not ready'); }
    state = 'running';
    currentTime = 0;
    sampleRate = 100;
    suspend = suspend;
    resume = resume;
    createBuffer = () => ({ duration: 3, getChannelData: () => new Float32Array(10) });
    createDynamicsCompressor = node;
    createBiquadFilter = node;
    createGain = node;
    createBufferSource = node;
    createOscillator = node;
  });
  const { audio } = await import('../src/audio');
  audio.playMusic('camp');
  return { audio, tap, attempts: () => attempts, suspend, resume };
}

afterEach(() => {
  hidden = false;
  synth.mockClear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('audio in a mobile webview', () => {
  it('lets a later gesture retry a refused context and recovers malformed levels', async () => {
    const { audio, tap, attempts } = await setup({ 'pd-music-volume': 'bad', 'pd-sound-volume': ' ' }, 1);
    expect([audio.musicVolume, audio.soundVolume]).toEqual([0.6, 0.8]);
    tap();
    expect(vi.getTimerCount()).toBe(0);
    tap();
    tap();
    expect(attempts()).toBe(2);
    expect(vi.getTimerCount()).toBe(3); // tune, fire, synthesis
  });

  it('sleeps each bus independently and never wakes the device when muted', async () => {
    const { audio, tap, attempts, suspend, resume } = await setup({ 'pd-music-volume': '0', 'pd-sound-volume': '0' });
    tap();
    expect(attempts()).toBe(0);
    audio.setMusicVolume(0.5);
    audio.play('coin');
    audio.coins(15);
    expect(vi.getTimerCount()).toBe(1);
    expect(synth).not.toHaveBeenCalled();
    audio.setSoundVolume(0.2);
    audio.setMusicVolume(0);
    expect(vi.getTimerCount()).toBe(2);
    audio.setSoundVolume(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(suspend).toHaveBeenCalled();
    resume.mockClear();
    hide();
    show();
    tap();
    expect(resume).not.toHaveBeenCalled();
  });

  it('pauses the fire, fanfare, deferred sounds and warmup and resumes each loop only once', async () => {
    const { audio, tap } = await setup();
    tap();
    audio.stinger('victory');
    audio.later(300, 'coin');
    hide();
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(60000);
    expect(synth).not.toHaveBeenCalled();
    show();
    expect(vi.getTimerCount()).toBe(4);
    hide();
    show();
    expect(vi.getTimerCount()).toBe(4);
    audio.setEnabled(false);
    expect(vi.getTimerCount()).toBe(0);
    audio.setEnabled(true);
    expect(vi.getTimerCount()).toBe(3);
  });

  it('stops a previous track during a crossfade and handles region sounds without stereo panning', async () => {
    const { audio, tap } = await setup();
    audio.ambience(0);
    tap();
    audio.playMusic('sewers');
    hide();
    expect(vi.getTimerCount()).toBe(1); // only the old track's one-off disposal
    vi.advanceTimersByTime(2000);
    expect(vi.getTimerCount()).toBe(0);
    show();
    vi.advanceTimersByTime(15000);
    expect(vi.getTimerCount()).toBe(3); // tune, two region sounds
    expect(synth).toHaveBeenCalledTimes(3);
    hide();
    expect(vi.getTimerCount()).toBe(0);
  });
});
