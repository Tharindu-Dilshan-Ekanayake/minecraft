/**
 * Original block sounds, synthesized into small AudioBuffers (no sound files):
 * filtered noise, grain crackle and a few decaying partials per material.
 * 4 variants per group, ~0.2 - 0.4 s each (~1.4 MB of PCM in total); rendered
 * one variant at a time in idle time after startup (a few ms each). Levels match
 * the loudness of the sounds they replaced.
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
  const starts = r.bursts ? Array.from({ length: r.bursts }, (_, i) => (i === 0 ? 0 : Math.floor(rand() * n * 0.6))) : [0]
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
  for (let k = 0; k < pc; k++) {
    const w = (TWO_PI * tone!.f * vary * tone!.ratios[k]) / sr
    pw[k] = 2 * Math.cos(w)
    p1[k] = 0 // sin(0)
    p2[k] = -Math.sin(w) // sin(-w)
    pAmp[k] = tone!.levels[k] * tone!.level
    pK[k] = Math.exp(-1 / (tone!.decays[k] * sr))
  }
  const toneRise = 1 / (0.0015 * sr)
  let lowState = 0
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
      if (u < attack) env += u / attack
      else env += envs[b] *= kDecay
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
        sum += x * pAmp[k]
        pAmp[k] *= pK[k]
      }
      v += sum * Math.min(1, i * toneRise)
    }
    out[i] = v
    const av = v < 0 ? -v : v
    if (av > peak) peak = av
  }
  // normalise to the group's level, with a short fade at the end
  const gain = peak > 0 ? r.level / peak : 0
  const fade = Math.floor(0.01 * sr)
  for (let i = 0; i < n; i++) out[i] *= gain * Math.min(1, (n - i) / fade)
  return buffer
}

export const SOUND_GROUPS = Object.keys(RECIPES) as SoundGroup[]

export const VARIANTS = 4

/** one variant (0..3) of a block sound group: ~2 - 6 ms */
export const makeSound = (ctx: BaseAudioContext, group: SoundGroup, variant: number) =>
  render(ctx, RECIPES[group], (SOUND_GROUPS.indexOf(group) * VARIANTS + variant + 1) * 7919)
