import { onPause, onResume, paused } from './lifecycle';
import { MusicPlayer, planLayers, type LayerPlan, type SongName, songLength, type StingerName } from './music';
import { type Place, heard } from './spatial';
import { startFire } from './fireambience';
import { makeBuffer, SFX, type SfxName } from './sfx-synth';

/*
 * Sound effects, music and the dungeon's own air.
 *
 * Everything goes through one Web Audio graph: sounds, music and ambience have
 * their own levels (the music's and the sounds' are the player's to set), and
 * meet in a compressor so that a fight never clips. A sound can come from a
 * place in the world: it is then panned to the side it came from, quieter and
 * duller the farther it is from the hero. No sound plays twice the same: pitch and
 * level wander a little, and a sound piling up on itself is thinned out.
 *
 * Firelight makes all its own sounds (sfx-synth.ts): every effect is rendered once from a few
 * numbers and kept, so nothing is downloaded, and there is no other set to choose. Each region
 * has its air as well: a fire at the camp, running water and drips in the sewers, the prison's
 * hum and chains, wind and falling pebbles in the caves, the dwarven city's forge, the demon
 * halls' rumble and embers.
 *
 * The music is played here too (music.ts): a tune for the camp and one a region, each in three
 * layers (calm, danger, boss) that crossfade as enemies come into sight and a boss is fought,
 * and two stingers, for a victory and for the hero's death.
 *
 * Browsers (and Telegram on iOS) only allow audio after a user gesture, so it
 * all starts on the first tap; everything is suspended while the app is hidden.
 */

export type Sound = SfxName;

/** The music: a tune played here (music.ts). */
export type Track = SongName;


/** A tune playing, faded in and out through its own gain. */
interface Music {
  track: Track;
  player: MusicPlayer;
  gain: GainNode;
}

/** How much a sound's pitch wanders from play to play (a fraction), if not the default. */
const VARY: Partial<Record<Sound, number>> = {
  watch: 0.03, breath: 0.06, swish: 0.07, found: 0.02, click: 0, tick: 0, levelup: 0, boss: 0, badge: 0, descend: 0, secret: 0.02, death: 0.02, quip: 0.03, equip: 0.03, alarm: 0, roar: 0.03,
  step: 0.07, stepGrass: 0.1, stepWood: 0.08, hit: 0.08, thump: 0.08, miss: 0.08, coin: 0.06, rustle: 0.12, drip: 0.15,
  door_open: 0.1, door_locked: 0.08, door_close: 0.1,
};
const DEFAULT_VARY = 0.04;
/** The fewest milliseconds between two of the same sound, and how many may sound at once. */
const GAP_MS = 28;
const VOICES = 3;
const MAX_VOICES = 28;

/* The regions' air: beds of filtered noise, drones, and sounds now and then. */

interface Bed {
  /** Noise through a filter: its kind, centre, level; `sway` slowly moves the centre (wind); `flicker` makes the level flare and fall (fire). */
  type: BiquadFilterType;
  hz: number;
  q?: number;
  gain: number;
  sway?: number;
  flicker?: number;
}

interface Air {
  beds: readonly Bed[];
  /** Low tones held under everything. */
  drone?: { hz: readonly number[]; gain: number };
  /** Now-and-then sounds: which, how often (ms between), how loud, at what pitches. Each keeps its own time. */
  events: ReadonlyArray<{ sound: Sound; every: readonly [number, number]; volume: number; rate: readonly [number, number] }>;
}

const AIRS: readonly Air[] = [
  // The sewers: water running somewhere, drips from the pipes.
  {
    beds: [{ type: 'lowpass', hz: 420, gain: 0.07, sway: 80 }],
    events: [
      { sound: 'drip', every: [1500, 4500], volume: 0.18, rate: [0.8, 1.35] },
      { sound: 'trickle', every: [6000, 13000], volume: 0.1, rate: [0.8, 1.1] },
    ],
  },
  // The prison: a low hum, chains, a wind far down the corridors, torches.
  {
    beds: [{ type: 'lowpass', hz: 220, gain: 0.05 }],
    drone: { hz: [58], gain: 0.012 },
    events: [
      { sound: 'chain', every: [7000, 16000], volume: 0.1, rate: [0.7, 1] },
      { sound: 'gust', every: [9000, 18000], volume: 0.1, rate: [0.8, 1.2] },
      { sound: 'sizzle', every: [3500, 8000], volume: 0.06, rate: [0.8, 1.2] },
    ],
  },
  // The caves: wind through the tunnels, drops echoing, stones falling.
  {
    beds: [{ type: 'bandpass', hz: 520, q: 0.8, gain: 0.09, sway: 260 }],
    events: [
      { sound: 'echoDrip', every: [3500, 8000], volume: 0.14, rate: [0.6, 1] },
      { sound: 'pebble', every: [6000, 13000], volume: 0.12, rate: [0.7, 1.1] },
    ],
  },
  // The dwarven city: the forge's hum and bellows, far-off hammers on the anvil.
  {
    beds: [{ type: 'lowpass', hz: 260, gain: 0.04, flicker: 0.25 }],
    drone: { hz: [55, 82.5], gain: 0.01 },
    events: [
      { sound: 'hammer', every: [4500, 10000], volume: 0.07, rate: [0.9, 1.1] },
      { sound: 'bellows', every: [7000, 14000], volume: 0.1, rate: [0.8, 1.1] },
      { sound: 'knock', every: [8000, 15000], volume: 0.07, rate: [0.6, 0.8] },
    ],
  },
  // The demon halls: the ground rumbles, embers hiss.
  {
    beds: [{ type: 'lowpass', hz: 170, gain: 0.08, sway: 40 }],
    drone: { hz: [41, 61.5, 82], gain: 0.016 },
    events: [
      { sound: 'rumble', every: [6000, 13000], volume: 0.2, rate: [0.8, 1.2] },
      { sound: 'sizzle', every: [2500, 6000], volume: 0.09, rate: [0.7, 1.1] },
      { sound: 'burning', every: [9000, 16000], volume: 0.05, rate: [0.7, 0.9] },
    ],
  },
];

/** A region's air, playing: its nodes, faded out and stopped when the region changes. */
interface Playing {
  gain: GainNode;
  nodes: AudioScheduledSourceNode[];
  timers: number[];
}

/** White noise from a fixed seed. */
function noiseSource(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return ((s >>> 0) / 4294967296) * 2 - 1;
  };
}

function stored(key: string, fallback: number): number {
  try {
    const value = localStorage.getItem(key);
    if (!value?.trim() || !Number.isFinite(Number(value))) return fallback;
    return Math.max(0, Math.min(1, Number(value)));
  } catch {
    return fallback;
  }
}

function store(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Not remembered.
  }
}

class Audio {
  private context: AudioContext | null = null;
  /** Our sounds, rendered when first wanted (or in the quiet after the first tap). */
  private readonly made = new Map<SfxName, AudioBuffer>();
  private warming = 0;
  private readonly delayed = new Set<number>();
  private readonly fading = new Set<Music>();
  /** The graph: master → compressor → out; each bus into master. */
  private sfx: GainNode | null = null;
  private air: GainNode | null = null;
  private musicBus: GainNode | null = null;
  private musicDuck: GainNode | null = null;
  private musicFilter: BiquadFilterNode | null = null;
  /** Where the stingers go: past the duck and the muffle, so a death is heard. */
  private stingers: GainNode | null = null;
  private sting: MusicPlayer | null = null;
  private music: Music | null = null;
  private track: Track | null = null;
  private region: number | null = null;
  private playing: Playing | null = null;
  private noise: AudioBuffer | null = null;
  /** The layer the music plays in: calm, danger or boss, kept (held a while) by `situation`. */
  private layer: LayerPlan = { mode: 'calm', holdUntil: 0 };
  /** Where the hero is, world pixels: sounds with a place are heard from there. */
  private listener: Place | null = null;
  private readonly last = new Map<Sound, number>();
  private readonly voices = new Map<Sound, number>();
  private total = 0;
  enabled: boolean;
  /** The player's levels, 0 to 1. */
  musicVolume: number;
  soundVolume: number;

  constructor() {
    let saved: string | null = null;
    try {
      saved = localStorage.getItem('pd-sound');
      // The choice of «original sounds» is gone: only Firelight's own are played, and an old choice is forgotten.
      localStorage.removeItem('pd-sound-set');
    } catch {
      // Defaults to on.
    }
    this.enabled = saved !== 'off';
    this.musicVolume = stored('pd-music-volume', 0.6);
    this.soundVolume = stored('pd-sound-volume', 0.8);
    const unlock = (): void => {
      if (this.context?.state !== 'running' && !paused() && this.audible()) this.unlock();
    };
    // Safari on iOS lets sound start only from touchend or click, not pointerdown: every one of them
    // tries, until the context runs.
    for (const type of ['pointerdown', 'touchend', 'click', 'keydown']) addEventListener(type, unlock, { capture: true });
    // Out of sight (the tab hidden, the window minimised, Telegram's «deactivated»): the music's timer and the context stop.
    onPause(() => this.sync());
    onResume(() => {
      if (this.context) this.sync();
    });
  }

  private audible(): boolean {
    return this.enabled && (this.musicVolume > 0 || this.soundVolume > 0);
  }

  /** Silence must stop the work, too. Each slider can sleep independently, even during a crossfade. */
  private sync(): void {
    const active = !paused() && this.audible();
    if (active && !this.context) {
      this.unlock();
      return;
    }
    const ctx = this.context;
    if (!ctx) return;
    if (active) ctx.resume().catch(() => undefined);
    else ctx.suspend().catch(() => undefined);
    if (active && this.musicVolume > 0) {
      this.startMusic();
      this.sting?.play();
    } else {
      this.music?.player.pause();
      for (const old of this.fading) old.player.pause();
      if (this.enabled && this.musicVolume > 0) this.sting?.pause();
      else {
        this.sting?.dispose();
        this.sting = null;
      }
    }
    if (active && this.soundVolume > 0) {
      this.warm();
      this.startAir();
    } else {
      window.clearTimeout(this.warming);
      this.warming = 0;
      for (const timer of this.delayed) window.clearTimeout(timer);
      this.delayed.clear();
      this.stopAir(false);
    }
  }

  /** A moment of silence played inside the gesture: what finally wakes a context on iOS. */
  private silence(ctx: AudioContext): void {
    try {
      const source = ctx.createBufferSource();
      source.buffer = ctx.createBuffer(1, 1, 22050);
      source.connect(ctx.destination);
      source.start(0);
    } catch {
      // Nothing to wake.
    }
  }

  private unlock(): void {
    if (this.context) {
      this.context.resume().catch(() => undefined);
      this.silence(this.context);
      return;
    }
    try {
      const ctx = new AudioContext();
      this.context = ctx;
      this.silence(ctx);
      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.value = -14;
      compressor.knee.value = 10;
      compressor.ratio.value = 4;
      compressor.attack.value = 0.004;
      compressor.release.value = 0.2;
      const master = ctx.createGain();
      master.gain.value = 0.95;
      master.connect(compressor).connect(ctx.destination);
      this.sfx = ctx.createGain();
      this.air = ctx.createGain();
      this.musicBus = ctx.createGain();
      this.musicDuck = ctx.createGain();
      this.stingers = ctx.createGain();
      this.musicFilter = ctx.createBiquadFilter();
      this.musicFilter.type = 'lowpass';
      this.musicFilter.frequency.value = 20000;
      this.sfx.connect(master);
      this.air.connect(master);
      this.musicFilter.connect(this.musicDuck).connect(this.musicBus).connect(master);
      this.stingers.connect(this.musicBus);
      this.levels();
    } catch {
      // Some WebViews refuse the first attempt. Let the next gesture try again.
      this.context?.close().catch(() => undefined);
      this.context = null;
      return;
    }
    this.sync();
  }

  /** Renders our sounds in the quiet after the first tap, a few at a time, so the first fight does not stutter on them. */
  private warm(): void {
    if (this.warming) return;
    const queue = (Object.keys(SFX) as SfxName[]).filter((name) => !this.made.has(name));
    const next = (): void => {
      this.warming = 0;
      this.make(queue.shift()!);
      if (queue.length) this.warming = window.setTimeout(next, 25);
    };
    if (queue.length) this.warming = window.setTimeout(next, 250);
  }

  private make(name: SfxName): AudioBuffer | undefined {
    let buffer = this.made.get(name);
    if (!buffer && this.context) {
      buffer = makeBuffer(this.context, SFX[name], name);
      this.made.set(name, buffer);
    }
    return buffer;
  }

  /** The buffer to play for a sound. */
  private buffer(name: Sound): AudioBuffer | undefined {
    return this.make(name);
  }

  /** Applies the player's levels to the buses. */
  private levels(): void {
    const ctx = this.context;
    if (!ctx || !this.sfx || !this.air || !this.musicBus) return;
    const on = this.enabled ? 1 : 0;
    const at = ctx.currentTime;
    this.sfx.gain.setTargetAtTime(on * this.soundVolume, at, 0.05);
    this.air.gain.setTargetAtTime(on * this.soundVolume, at, 0.3);
    // The music's level is a gentle curve: half way sounds like half.
    this.musicBus.gain.setTargetAtTime(on * this.musicVolume * this.musicVolume * 0.75, at, 0.1);
  }

  /** The hero's place, world pixels: what sounds from somewhere is heard from here. */
  listen(x: number, y: number): void {
    this.listener = { x, y };
  }

  /**
   * Plays a sound: `rate` (pitch), `volume`, and where in the world it comes from, if anywhere.
   * Its pitch wanders a little unless `rate` is given exactly... it wanders around `rate`.
   */
  play(name: Sound, rate = 1, volume = 1, at?: Place, pan?: number): void {
    const ctx = this.context;
    if (!this.enabled || !this.soundVolume || !ctx || !this.sfx || paused() || ctx.state !== 'running') return;
    const now = performance.now();
    // Not the same sound on top of itself, nor too many at once.
    if (now - (this.last.get(name) ?? -1e9) < GAP_MS) return;
    if ((this.voices.get(name) ?? 0) >= VOICES || this.total >= MAX_VOICES) return;

    let gainValue = volume * (0.92 + Math.random() * 0.16);
    let panValue = pan ?? 0;
    let cutoff = 20000;
    if (at && this.listener) {
      const place = heard(at, this.listener);
      if (!place.audible) return;
      panValue = place.pan;
      gainValue *= place.gain;
      cutoff = place.cutoff;
    }
    if (gainValue < 0.01) return;
    const buffer = this.buffer(name);
    if (!buffer) return;
    this.last.set(name, now);
    const vary = VARY[name] ?? DEFAULT_VARY;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = rate * (1 + (Math.random() * 2 - 1) * vary);
    const gain = ctx.createGain();
    gain.gain.value = gainValue;
    let tail: AudioNode = source.connect(gain);
    if (cutoff < 15000) {
      // Far away: duller.
      const air = ctx.createBiquadFilter();
      air.type = 'lowpass';
      air.frequency.value = cutoff;
      tail = tail.connect(air);
    }
    if (panValue !== 0 && ctx.createStereoPanner) {
      const panner = ctx.createStereoPanner();
      panner.pan.value = panValue;
      tail = tail.connect(panner);
    }
    tail.connect(this.sfx);
    this.voices.set(name, (this.voices.get(name) ?? 0) + 1);
    this.total++;
    source.onended = () => {
      this.voices.set(name, Math.max(0, (this.voices.get(name) ?? 1) - 1));
      this.total = Math.max(0, this.total - 1);
      gain.disconnect();
    };
    source.start();
  }

  /** Plays a sound a little later (a sequence: a chest's creak, then what is inside). */
  later(ms: number, name: Sound, rate = 1, volume = 1, at?: Place): void {
    if (!this.enabled || !this.soundVolume || !this.context || paused()) return;
    const timer = window.setTimeout(() => {
      this.delayed.delete(timer);
      this.play(name, rate, volume, at);
    }, ms);
    this.delayed.add(timer);
  }

  /** Coins: one clink for a few, a little cascade for a pile. */
  coins(amount: number, at?: Place): void {
    const clinks = Math.min(6, 1 + Math.floor(Math.log2(Math.max(1, amount))));
    for (let i = 0; i < clinks; i++) this.later(i * 55 + Math.random() * 25, 'coin', 0.92 + i * 0.05, 0.5 - i * 0.05, at);
  }

  playMusic(track: Track | null): void {
    if (track === this.track) return;
    this.track = track;
    const old = this.music;
    this.music = null;
    if (old) this.fadeOut(old);
    this.startMusic();
  }

  /**
   * What is happening, once a frame: how many enemies are awake in sight, and whether a boss is being fought. The music plays
   * its calm layer, its danger layer or its boss layer and crossfades between them; danger and boss linger a few seconds after.
   */
  situation(danger: number, boss: boolean, intensity = 0): void {
    const plan = planLayers(this.layer, { danger, boss }, performance.now() / 1000);
    const changed = plan.mode !== this.layer.mode;
    this.layer = plan;
    // A boss fight's phase (bossfx.ts): the layers that play in it mix harder as it goes on.
    const level = boss ? intensity : 0;
    if (level !== this.intensity) {
      this.intensity = level;
      this.music?.player.setIntensity(level);
    }
    if (!changed) return;
    this.music?.player.setMode(plan.mode);
  }
  /** How hard the boss fight plays now (kept for the tune that starts next). */
  private intensity = 0;

  /** The music at rest: a new run or the title, nothing to be wary of yet. */
  calmDown(): void {
    this.layer = { mode: 'calm', holdUntil: 0 };
    this.music?.player.setMode('calm');
  }

  /**
   * Fades a track out over a second and a half (while the next comes in), then lets it go:
   * the element paused, or the player's notes stopped and its nodes disconnected.
   */
  private fadeOut(old: Music): void {
    const ctx = this.context;
    const stop = (): void => {
      this.fading.delete(old);
      old.player.dispose();
      old.gain.disconnect();
    };
    if (ctx && !paused() && this.enabled && this.musicVolume > 0) {
      // Its own fade-in may not have begun yet: that is dropped, and the fade-out starts from where it is.
      old.gain.gain.cancelScheduledValues(ctx.currentTime);
      old.gain.gain.setTargetAtTime(0, ctx.currentTime, 0.4);
      this.fading.add(old);
      window.setTimeout(stop, 1800);
    } else {
      stop();
    }
  }

  /** A gain into the music's filter that brings a new track in rather than starting it at full. */
  private fadeIn(ctx: AudioContext, filter: AudioNode): GainNode {
    const gain = ctx.createGain();
    gain.gain.value = 0;
    gain.connect(filter);
    gain.gain.setTargetAtTime(1, ctx.currentTime + 0.05, 0.6);
    return gain;
  }

  private startMusic(): void {
    if (!this.enabled || !this.musicVolume || !this.track || paused()) return;
    const ctx = this.context;
    if (!this.music) {
      // A tune played here needs the audio graph; without one there is no music.
      if (!ctx || !this.musicFilter) return;
      const gain = this.fadeIn(ctx, this.musicFilter);
      this.music = { track: this.track, player: new MusicPlayer(ctx, this.track, gain, { mode: this.layer.mode }), gain };
      this.music.player.setIntensity(this.intensity);
      this.levels();
    }
    this.music.player.play();
  }

  /** The music dips for a moment under something that matters (a boss, a level gained, death). */
  duck(depth = 0.35, ms = 1200): void {
    const ctx = this.context;
    if (!ctx || !this.musicDuck) return;
    const at = ctx.currentTime;
    const gain = this.musicDuck.gain;
    gain.cancelScheduledValues(at);
    gain.setTargetAtTime(depth, at, 0.06);
    gain.setTargetAtTime(1, at + ms / 1000, 0.5);
  }

  /** A short piece of music over everything: a fanfare for a victory, a falling phrase for the hero's death. The music dips under it. */
  stinger(name: StingerName): void {
    const ctx = this.context;
    if (!this.enabled || !this.musicVolume || !ctx || !this.stingers || paused() || ctx.state !== 'running') return;
    this.sting?.dispose();
    this.duck(0.2, songLength(name).loop * 1000 + 400);
    const player: MusicPlayer = new MusicPlayer(ctx, name, this.stingers, {
      onEnd: () => {
        player.dispose();
        if (this.sting === player) this.sting = null;
      },
    });
    this.sting = player;
    player.play();
  }

  /** Muffled, as if through a door: while a window is open over the game, or the hero has fallen. */
  muffle(on: boolean): void {
    const ctx = this.context;
    if (!ctx || !this.musicFilter) return;
    this.musicFilter.frequency.setTargetAtTime(on ? 700 : 20000, ctx.currentTime, on ? 0.12 : 0.25);
  }

  /** The air of a region (0 sewers ... 4 demon halls), or the camp's (the title). */
  ambience(region: number | null): void {
    if (region === this.region) return;
    this.region = region;
    this.stopAir();
    this.startAir();
  }

  private stopAir(fade = true): void {
    const playing = this.playing;
    const ctx = this.context;
    this.playing = null;
    if (!playing || !ctx) return;
    for (const timer of playing.timers) window.clearTimeout(timer);
    const stop = (): void => {
      for (const node of playing.nodes) {
        try {
          node.stop();
        } catch {
          // Already stopped.
        }
      }
      playing.gain.disconnect();
    };
    if (fade) {
      playing.gain.gain.setTargetAtTime(0, ctx.currentTime, 0.6);
      window.setTimeout(stop, 2500);
    } else stop();
  }

  private startAir(): void {
    const ctx = this.context;
    if (!ctx || !this.air || this.playing || !this.enabled || !this.soundVolume || paused()) return;
    if (!this.noise) {
      const white = noiseSource(12345);
      this.noise = ctx.createBuffer(1, ctx.sampleRate * 3, ctx.sampleRate);
      const data = this.noise.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = white();
    }
    // The camp's air is its fire, made fresh and never looped (fireambience.ts).
    if (this.region === null) {
      this.playing = startFire(ctx, this.air, this.noise);
      return;
    }
    const air = AIRS[this.region];
    if (!air) return;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    gain.connect(this.air);
    gain.gain.setTargetAtTime(1, ctx.currentTime, 0.8);
    const nodes: AudioScheduledSourceNode[] = [];
    const lfo = (hz: number, depth: number, into: AudioParam): void => {
      const osc = ctx.createOscillator();
      osc.frequency.value = hz;
      const amount = ctx.createGain();
      amount.gain.value = depth;
      osc.connect(amount).connect(into);
      osc.start();
      nodes.push(osc);
    };
    for (const bed of air.beds) {
      const source = ctx.createBufferSource();
      source.buffer = this.noise;
      source.loop = true;
      // Each bed from its own place in the noise, so two beds are not one hiss.
      const filter = ctx.createBiquadFilter();
      filter.type = bed.type;
      filter.frequency.value = bed.hz;
      filter.Q.value = bed.q ?? 0.7;
      const level = ctx.createGain();
      level.gain.value = bed.gain;
      source.connect(filter).connect(level).connect(gain);
      // The wind rises and falls.
      if (bed.sway) lfo(0.07, bed.sway, filter.frequency);
      // A fire flares and sinks: two slow waves of different lengths on its level.
      if (bed.flicker) {
        lfo(0.9, bed.gain * bed.flicker * 0.5, level.gain);
        lfo(2.3, bed.gain * bed.flicker * 0.3, level.gain);
      }
      source.start(0, Math.random() * 2);
      nodes.push(source);
    }
    for (const hz of air.drone?.hz ?? []) {
      const tone = ctx.createOscillator();
      tone.type = 'sine';
      tone.frequency.value = hz;
      tone.detune.value = (Math.random() - 0.5) * 8;
      const level = ctx.createGain();
      level.gain.value = air.drone!.gain;
      tone.connect(level).connect(gain);
      tone.start();
      nodes.push(tone);
    }
    const playing: Playing = { gain, nodes, timers: [] };
    this.playing = playing;
    // Now and then, somewhere to one side or the other: each sound keeps its own time.
    air.events.forEach((event, index) => {
      const next = (): void => {
        if (this.playing !== playing) return;
        if (!paused()) {
          const rate = event.rate[0] + Math.random() * (event.rate[1] - event.rate[0]);
          this.playAir(event.sound, rate, event.volume, (Math.random() * 2 - 1) * 0.8, gain);
        }
        playing.timers[index] = window.setTimeout(next, event.every[0] + Math.random() * (event.every[1] - event.every[0]));
      };
      playing.timers[index] = window.setTimeout(next, 800 + Math.random() * event.every[1]);
    });
  }

  /** An ambient one-off through the region's own fade. */
  private playAir(name: Sound, rate: number, volume: number, pan: number, into: GainNode): void {
    const ctx = this.context;
    if (!ctx || ctx.state !== 'running') return;
    const buffer = this.buffer(name);
    if (!buffer) return;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = rate;
    const gain = ctx.createGain();
    gain.gain.value = volume;
    let tail: AudioNode = source.connect(gain);
    if (ctx.createStereoPanner) {
      const panner = ctx.createStereoPanner();
      panner.pan.value = pan;
      tail = tail.connect(panner);
    }
    tail.connect(into);
    source.onended = () => tail.disconnect();
    source.start();
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    store('pd-sound', enabled ? 'on' : 'off');
    this.levels();
    this.sync();
  }

  setMusicVolume(volume: number): void {
    const wasMuted = !this.musicVolume;
    this.musicVolume = Math.max(0, Math.min(1, volume));
    store('pd-music-volume', String(this.musicVolume));
    this.levels();
    if (wasMuted !== !this.musicVolume) this.sync();
  }

  setSoundVolume(volume: number): void {
    const wasMuted = !this.soundVolume;
    this.soundVolume = Math.max(0, Math.min(1, volume));
    store('pd-sound-volume', String(this.soundVolume));
    this.levels();
    if (wasMuted !== !this.soundVolume) this.sync();
  }
}

export const audio = new Audio();
