/**
 * Original block sounds, synthesized into small AudioBuffers (no sound files):
 * filtered noise, grain crackle and a few decaying partials per material.
 * 4 variants per group, ~0.2 - 0.4 s each (~1.4 MB of PCM in total); rendered
 * one variant at a time in idle time after startup (a few ms each). Levels match
 * the loudness of the sounds they replaced.
 *
 * Footsteps have their own (STEPS, 11 materials x 4 variants, ~0.2 s each, ~1.7 MB): lighter
 * than breaking, and two hits, the heel then the roll onto the toe, as a real step sounds.
 */
import type { SoundGroup } from '../../../server/src/sim/blocks.ts'

/** small seeded PRNG: the same sounds on every load, different per variant */
const rng = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0
  return seed / 4294967296
}

const TWO_PI = Math.PI * 2
/** one-pole filter coefficient for a cutoff */
const coef = (fc: number, sr: number) => 1 - Math.exp((-TWO_PI * fc) / sr)

type Recipe = {
  seconds: number
  /** peak level after normalising (matches the old sounds' loudness) */
  level: number
  /** noise band (Hz) */
  low: number
  high: number
  /** noise envelope */
  attack: number
  decay: number
  noise: number
  /** grain crackle: grains per second, grain decay (s), how much they modulate the noise */
  grains?: number
  grainDecay?: number
  grit?: number
  /** a few rustle bursts instead of one (leaves) */
  bursts?: number
  /**
   * footsteps: hits at set times instead (seconds after the start, strength): the heel, then the roll
   * onto the toe. Later hits come a little earlier or later and weaker or stronger in each variant,
   * and strike the partials again.
   */
  hits?: [number, number][]
  /** a break: the pieces coming apart after the hit (times and strengths like `hits`, the level by the peak) */
  debris?: [number, number][]
  /** muffled: everything through one more lowpass at this (Hz): wool, a dull thud on dirt */
  soft?: number
  /** decaying partials: base frequency, ratios, levels, decays */
  tone?: { f: number; ratios: number[]; levels: number[]; decays: number[]; level: number }
}

const RECIPES: Record<SoundGroup, Recipe> = {
  grass: { level: 0.6, seconds: 0.22, low: 700, high: 4200, attack: 0.004, decay: 0.06, noise: 0.5, grains: 220, grainDecay: 0.003, grit: 1.4 },
  sand: { level: 0.15, seconds: 0.26, low: 1600, high: 7500, attack: 0.02, decay: 0.07, noise: 0.9, grains: 400, grainDecay: 0.002, grit: 0.5 },
  dirt: {
    level: 0.5, seconds: 0.2, low: 120, high: 950, attack: 0.003, decay: 0.05, noise: 1, grains: 120, grainDecay: 0.004, grit: 0.8,
    tone: { f: 92, ratios: [1, 1.6], levels: [1, 0.4], decays: [0.04, 0.025], level: 0.6 }
  },
  wood: {
    level: 0.34, seconds: 0.26, low: 400, high: 3200, attack: 0.001, decay: 0.008, noise: 0.5,
    tone: { f: 210, ratios: [1, 2.31, 3.93], levels: [1, 0.5, 0.25], decays: [0.075, 0.045, 0.025], level: 1 }
  },
  leaf: { level: 0.22, seconds: 0.34, low: 1500, high: 6500, attack: 0.006, decay: 0.035, noise: 0.8, bursts: 4, grains: 300, grainDecay: 0.002, grit: 1 },
  stone: {
    level: 0.66, seconds: 0.18, low: 800, high: 3800, attack: 0.001, decay: 0.022, noise: 1, grains: 260, grainDecay: 0.0015, grit: 1.6,
    tone: { f: 640, ratios: [1, 2.27, 3.71], levels: [1, 0.6, 0.35], decays: [0.03, 0.02, 0.012], level: 0.45 }
  },
  glass: {
    level: 0.27, seconds: 0.42, low: 3000, high: 9000, attack: 0.0008, decay: 0.006, noise: 0.6,
    tone: { f: 1900, ratios: [1, 1.47, 2.09, 2.76], levels: [1, 0.6, 0.45, 0.3], decays: [0.18, 0.12, 0.09, 0.06], level: 0.8 }
  }
}

/** a footstep's loudest 50 ms, as a share of its level (its RMS: level 1 is about a peak of 1) */
const STEP_RMS = 0.25

const render = (ctx: BaseAudioContext, r: Recipe, seed: number) => {
  const sr = ctx.sampleRate
  const rand = rng(seed)
  // each variant a little different: pitch and filter
  const vary = 0.9 + rand() * 0.2
  const n = Math.floor(r.seconds * sr)
  const buffer = ctx.createBuffer(1, n, sr)
  const out = buffer.getChannelData(0)
  const aLow = coef(r.low * vary, sr)
  const aHigh = coef(r.high * vary, sr)
  // noise envelope(s): linear attack, then exponential decay (incremental, no exp per sample)
  const hits = r.hits ?? r.debris
  const starts = hits
    ? hits.map(([t], i) => Math.floor((i === 0 ? t : t * (0.85 + rand() * 0.3)) * sr))
    : r.bursts
      ? Array.from({ length: r.bursts }, (_, i) => (i === 0 ? 0 : Math.floor(rand() * n * 0.6)))
      : [0]
  const strength = hits ? hits.map(([, s], i) => (i === 0 ? s : s * (0.8 + rand() * 0.4))) : starts.map(() => 1)
  const attack = Math.max(1, Math.floor(r.attack * sr))
  const kDecay = Math.exp(-1 / (r.decay * sr))
  const envs = starts.map(() => 1)
  const grainP = (r.grains ?? 0) / sr
  const grainK = r.grainDecay ? Math.exp(-1 / (r.grainDecay * sr)) : 0
  const grit = r.grit ?? 0
  // partials: sine by rotation recurrence, amplitude by a decay factor
  const tone = r.tone
  const pc = tone ? tone.ratios.length : 0
  const pw = new Float64Array(pc)
  const p1 = new Float64Array(pc)
  const p2 = new Float64Array(pc)
  const pAmp = new Float64Array(pc)
  const pK = new Float64Array(pc)
  // a later hit's strike, still to be added (over about a millisecond: no click)
  const pPend = new Float64Array(pc)
  for (let k = 0; k < pc; k++) {
    const w = (TWO_PI * tone!.f * vary * tone!.ratios[k]) / sr
    pw[k] = 2 * Math.cos(w)
    p1[k] = 0 // sin(0)
    p2[k] = -Math.sin(w) // sin(-w)
    pAmp[k] = tone!.levels[k] * tone!.level * strength[0]
    pK[k] = Math.exp(-1 / (tone!.decays[k] * sr))
  }
  const toneRise = 1 / (0.0015 * sr)
  let lowState = 0
  const aSoft = r.soft ? coef(r.soft * vary, sr) : 0
  let softState = 0
  let highState = 0
  let grain = 0
  let peak = 0
  for (let i = 0; i < n; i++) {
    // band-limited noise: highpass (x - lowpass at `low`) then lowpass at `high`
    const white = rand() * 2 - 1
    lowState += aLow * (white - lowState)
    highState += aHigh * (white - lowState - highState)
    let env = 0
    for (let b = 0; b < starts.length; b++) {
      const u = i - starts[b]
      if (u < 0) continue
      if (u < attack) env += (strength[b] * u) / attack
      else env += strength[b] * (envs[b] *= kDecay)
      if (u === 0 && b > 0 && hits) for (let k = 0; k < pc; k++) pPend[k] += tone!.levels[k] * tone!.level * strength[b]
    }
    if (grainP && rand() < grainP) grain = Math.max(grain, 0.3 + rand() * 0.7)
    grain *= grainK
    let v = highState * env * r.noise * (1 + grain * grit)
    if (pc) {
      let sum = 0
      for (let k = 0; k < pc; k++) {
        const x = pw[k] * p1[k] - p2[k]
        p2[k] = p1[k]
        p1[k] = x
        if (pPend[k] > 0) {
          const add = pPend[k] * 0.04
          pAmp[k] += add
          pPend[k] -= add
        }
        sum += x * pAmp[k]
        pAmp[k] *= pK[k]
      }
      v += sum * Math.min(1, i * toneRise)
    }
    if (aSoft) v = softState += aSoft * (v - softState)
    out[i] = v
    const av = v < 0 ? -v : v
    if (av > peak) peak = av
  }
  // normalise to the group's level, with a short fade at the end. Footsteps by how loud they are (their
  // loudest 50 ms; peaks kept under 0.95), so no variant stands out: their grit's peaks are chance
  let gain = peak > 0 ? r.level / peak : 0
  if (r.hits && peak > 0) {
    const w = Math.min(n, Math.floor(0.05 * sr))
    let sum = 0
    let most = 0
    for (let i = 0; i < n; i++) {
      sum += out[i] * out[i]
      if (i >= w) sum -= out[i - w] * out[i - w]
      if (sum > most) most = sum
    }
    gain = Math.min((r.level * STEP_RMS) / Math.sqrt(most / w), 0.95 / peak)
  }
  const fade = Math.floor(0.01 * sr)
  for (let i = 0; i < n; i++) out[i] *= gain * Math.min(1, (n - i) / fade)
  return buffer
}

export const SOUND_GROUPS = Object.keys(RECIPES) as SoundGroup[]

/**
 * A block breaking (as against being placed or dug at): the hit, then the pieces coming apart over a
 * quarter of a second (splinters, shards, a trickle of sand), with a low thump of the block giving way.
 * Fuller and a touch longer than the placing sound of the same material, so the two read apart.
 */
const BREAKS: Record<SoundGroup, Recipe> = {
  grass: {
    ...RECIPES.grass, level: 0.7, seconds: 0.36, decay: 0.045, debris: [[0, 1], [0.06, 0.55], [0.12, 0.45], [0.2, 0.3]],
    tone: { f: 82, ratios: [1, 1.5], levels: [1, 0.3], decays: [0.05, 0.03], level: 0.55 }
  },
  sand: { ...RECIPES.sand, level: 0.2, seconds: 0.42, decay: 0.05, debris: [[0, 1], [0.08, 0.7], [0.17, 0.5], [0.27, 0.35]] },
  dirt: {
    ...RECIPES.dirt, level: 0.6, seconds: 0.34, debris: [[0, 1], [0.07, 0.5], [0.15, 0.35]],
    tone: { f: 92, ratios: [1, 1.6, 0.55], levels: [1, 0.4, 0.8], decays: [0.04, 0.025, 0.07], level: 0.6 }
  },
  wood: {
    ...RECIPES.wood, level: 0.42, seconds: 0.4, decay: 0.012, debris: [[0, 1], [0.05, 0.6], [0.11, 0.45], [0.2, 0.3]],
    tone: { f: 210, ratios: [1, 2.31, 3.93, 0.38], levels: [1, 0.5, 0.25, 0.7], decays: [0.075, 0.045, 0.025, 0.07], level: 1 }
  },
  leaf: { ...RECIPES.leaf, level: 0.26, seconds: 0.4, bursts: 6 },
  stone: {
    ...RECIPES.stone, level: 0.75, seconds: 0.36, debris: [[0, 1], [0.06, 0.55], [0.11, 0.4], [0.18, 0.3], [0.26, 0.2]],
    tone: { f: 640, ratios: [1, 2.27, 3.71, 0.11], levels: [1, 0.6, 0.35, 0.9], decays: [0.03, 0.02, 0.012, 0.07], level: 0.45 }
  },
  glass: {
    ...RECIPES.glass, level: 0.3, seconds: 0.56, debris: [[0, 1], [0.04, 0.5], [0.09, 0.45], [0.15, 0.35], [0.24, 0.25], [0.33, 0.15]]
  }
}

/** one variant (0..3) of a block's breaking sound */
export const makeBreak = (ctx: BaseAudioContext, group: SoundGroup, variant: number) =>
  render(ctx, BREAKS[group], (SOUND_GROUPS.indexOf(group) * VARIANTS + variant + 1) * 7919 + 104729)

export const VARIANTS = 4

/** one variant (0..3) of a block sound group: ~2 - 6 ms */
export const makeSound = (ctx: BaseAudioContext, group: SoundGroup, variant: number) =>
  render(ctx, RECIPES[group], (SOUND_GROUPS.indexOf(group) * VARIANTS + variant + 1) * 7919)

/**
 * What the ground sounds like underfoot. The block sound groups lump some apart (gravel and snow
 * break like sand, wool like leaves, metal like stone); steps tell them apart (underfoot.ts).
 */
export const STEP_KINDS = ['grass', 'dirt', 'sand', 'gravel', 'snow', 'stone', 'metal', 'wood', 'cloth', 'leaf', 'glass'] as const
export type StepKind = (typeof STEP_KINDS)[number]

const STEPS: Record<StepKind, Recipe> = {
  // a soft crunch of blades over a dull pat
  grass: {
    level: 0.47, seconds: 0.22, low: 900, high: 6000, attack: 0.005, decay: 0.03, noise: 0.7, grains: 520, grainDecay: 0.0022, grit: 2.4,
    hits: [[0, 1], [0.085, 0.7]],
    tone: { f: 85, ratios: [1], levels: [1], decays: [0.022], level: 0.28 }
  },
  // a dull thud that crumbles
  dirt: {
    level: 0.74, seconds: 0.2, low: 160, high: 1700, attack: 0.003, decay: 0.032, noise: 1, grains: 240, grainDecay: 0.0035, grit: 1.8, soft: 2000,
    hits: [[0, 1], [0.08, 0.6]],
    tone: { f: 72, ratios: [1, 1.9], levels: [1, 0.35], decays: [0.03, 0.02], level: 0.5 }
  },
  // a soft shuffle
  sand: {
    level: 0.38, seconds: 0.24, low: 1300, high: 7500, attack: 0.016, decay: 0.045, noise: 1, grains: 900, grainDecay: 0.0012, grit: 0.9,
    hits: [[0, 1], [0.09, 0.75]]
  },
  // small stones crunching
  gravel: {
    level: 0.48, seconds: 0.26, low: 380, high: 4200, attack: 0.004, decay: 0.042, noise: 0.55, grains: 430, grainDecay: 0.0038, grit: 4.5,
    hits: [[0, 1], [0.09, 0.85]],
    tone: { f: 80, ratios: [1], levels: [1], decays: [0.02], level: 0.2 }
  },
  // packed snow squeaking down
  snow: {
    level: 0.45, seconds: 0.26, low: 750, high: 5200, attack: 0.012, decay: 0.045, noise: 0.5, grains: 1400, grainDecay: 0.0009, grit: 4,
    hits: [[0, 1], [0.1, 0.85]],
    tone: { f: 110, ratios: [1], levels: [1], decays: [0.028], level: 0.15 }
  },
  // a hard tap with a little grit
  stone: {
    level: 0.5, seconds: 0.18, low: 1000, high: 5500, attack: 0.0015, decay: 0.022, noise: 1, grains: 350, grainDecay: 0.0015, grit: 2,
    hits: [[0, 1], [0.075, 0.55]],
    tone: { f: 95, ratios: [1, 11.5, 18.9], levels: [0.6, 1, 0.5], decays: [0.025, 0.016, 0.01], level: 0.45 }
  },
  // a clank that rings a little
  metal: {
    level: 0.41, seconds: 0.3, low: 1500, high: 7000, attack: 0.0006, decay: 0.006, noise: 0.6,
    hits: [[0, 1], [0.08, 0.5]],
    tone: { f: 380, ratios: [1, 2.76, 5.4, 8.93], levels: [1, 0.7, 0.45, 0.25], decays: [0.1, 0.07, 0.045, 0.03], level: 0.8 }
  },
  // a hollow knock on boards
  wood: {
    level: 0.6, seconds: 0.22, low: 450, high: 4200, attack: 0.0008, decay: 0.008, noise: 0.7,
    hits: [[0, 1], [0.085, 0.6]],
    // (the higher partials: a phone's speaker plays nothing much under 400 Hz)
    tone: { f: 185, ratios: [1, 2.32, 3.71, 5.6], levels: [1, 0.55, 0.35, 0.25], decays: [0.05, 0.03, 0.018, 0.01], level: 1 }
  },
  // a muffled pat (wool, carpet, a bed)
  cloth: {
    level: 0.82, seconds: 0.18, low: 110, high: 1100, attack: 0.007, decay: 0.028, noise: 1, soft: 800,
    hits: [[0, 1], [0.09, 0.55]],
    tone: { f: 80, ratios: [1], levels: [1], decays: [0.025], level: 0.3 }
  },
  // leaves crackling and rustling on
  leaf: {
    level: 0.38, seconds: 0.28, low: 1500, high: 7500, attack: 0.006, decay: 0.035, noise: 0.8, grains: 420, grainDecay: 0.0018, grit: 2,
    hits: [[0, 1], [0.08, 0.8], [0.16, 0.4]]
  },
  // a hard tap with a faint ring (glass, ice)
  glass: {
    level: 0.44, seconds: 0.22, low: 1600, high: 7000, attack: 0.0006, decay: 0.006, noise: 0.8, grains: 120, grainDecay: 0.001, grit: 1.5,
    hits: [[0, 1], [0.075, 0.45]],
    tone: { f: 100, ratios: [1, 21, 31.5, 44], levels: [0.7, 1, 0.6, 0.4], decays: [0.018, 0.045, 0.03, 0.02], level: 0.4 }
  }
}

/** one variant (0..3) of a footstep: ~1 - 4 ms */
export const makeStep = (ctx: BaseAudioContext, kind: StepKind, variant: number) =>
  render(ctx, STEPS[kind], (STEP_KINDS.indexOf(kind) * VARIANTS + variant + 1) * 6151 + 17)
