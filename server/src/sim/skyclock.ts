/**
 * The sky's clock: which part of the day the world shows (sun, moon, light, day / night rules), apart
 * from the world's own time (`time`, which only runs forward: effects, cooldowns and timers count on it).
 * Normally the sky is the world's time. Creative's sun / moon button moves it: a glide of a few seconds
 * to the middle of the night (and the night is held there until the sun is asked for again) or on to the
 * next morning (the day runs on from there as usual).
 *
 * A glide goes slowly through the sunset or sunrise and quickly through the rest (each second of
 * twilight weighs TWILIGHT_WEIGHT seconds of the plain day or night), eased in and out, so the colours
 * of the evening have time to show. Shared by the server (Creative multiplayer) and the browser (single
 * player, and drawing what the server says): the same numbers give the same sky everywhere.
 */
import { DAY_LENGTH } from './constants.ts'
import { MIDNIGHT, START_TIME, daylight, smoother, twilight } from './time.ts'

export type SkyGlide = { from: number; to: number; at: number; dur: number }
export type SkyClock = {
  /** sky time = world time + shift (while not held) */
  shift: number
  /** the sky held at this sky time (Creative's night); null: it runs with the world's time */
  hold: number | null
  /** a glide under way (sky times from -> to, over world times at .. at + dur); null: none */
  glide: SkyGlide | null
}

/** the night a glide goes to (and holds): the middle of it, the moon highest */
export const NIGHT_AT = MIDNIGHT
/** the morning a glide goes to: the sun just up */
export const MORNING_AT = START_TIME
/** a second of twilight weighs this many seconds of the plain day or night in a glide */
const TWILIGHT_WEIGHT = 10
/** glide length (s): a base, more for a longer way, within bounds */
const GLIDE_BASE = 3
const GLIDE_PER = 1 / 250
const GLIDE_MIN = 4
const GLIDE_MAX = 8
/** samples along a glide (its weighted length, built once per glide) */
const STEPS = 48

export const newSkyClock = (): SkyClock => ({ shift: 0, hold: null, glide: null })

/** the sky as stored and sent: finite numbers only (anything else: the plain clock) */
export const cleanSkyClock = (v: unknown): SkyClock => {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
  const num = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x)
  const g = (o.glide && typeof o.glide === 'object' ? o.glide : null) as Record<string, unknown> | null
  return {
    shift: num(o.shift) ? o.shift : 0,
    hold: num(o.hold) ? o.hold : null,
    glide: g && num(g.from) && num(g.to) && num(g.at) && num(g.dur) && g.dur > 0 && g.dur <= GLIDE_MAX && g.to >= g.from ? { from: g.from, to: g.to, at: g.at, dur: g.dur } : null
  }
}

/** a glide's weighted length at each sample (cumulative), kept with the glide it was made for */
const tables = new WeakMap<SkyGlide, Float32Array>()
const weight = (t: number) => 1 + TWILIGHT_WEIGHT * twilight(t)
const tableOf = (g: SkyGlide) => {
  let cum = tables.get(g)
  if (cum) return cum
  cum = new Float32Array(STEPS + 1)
  const step = (g.to - g.from) / STEPS
  let w0 = weight(g.from)
  for (let i = 1; i <= STEPS; i++) {
    const w1 = weight(g.from + i * step)
    cum[i] = cum[i - 1] + ((w0 + w1) / 2) * step
    w0 = w1
  }
  tables.set(g, cum)
  return cum
}

/** the sky time `u` (0..1, eased) of the way along a glide */
const glideAt = (g: SkyGlide, u: number) => {
  if (g.to <= g.from) return g.to
  const cum = tableOf(g)
  const want = smoother(u) * cum[STEPS]
  let i = 0
  while (i < STEPS - 1 && cum[i + 1] < want) i++
  const span = cum[i + 1] - cum[i]
  const f = span > 0 ? Math.min(1, Math.max(0, (want - cum[i]) / span)) : 0
  return g.from + ((i + f) / STEPS) * (g.to - g.from)
}

/** the sky time at world time t */
export const skyTimeOf = (c: SkyClock, t: number) => {
  const g = c.glide
  if (g && t < g.at + g.dur) return glideAt(g, (t - g.at) / g.dur)
  return c.hold !== null ? c.hold : t + c.shift
}

/** the sky is at night (or held there): the button offers the morning */
export const skyIsNight = (c: SkyClock, t: number) => c.hold !== null || daylight(skyTimeOf(c, t)) < 0.5

/** a glide's length (s) for the way from -> to */
const glideLength = (from: number, to: number) => {
  const g: SkyGlide = { from, to, at: 0, dur: 1 }
  return Math.min(GLIDE_MAX, Math.max(GLIDE_MIN, GLIDE_BASE + tableOf(g)[STEPS] * GLIDE_PER))
}

/**
 * Creative's sun / moon at world time t: glide to the next night and hold it there (night), or on to
 * the next morning and let the day run from there (day). Always forward, never past a day.
 */
export const skyGo = (c: SkyClock, t: number, night: boolean) => {
  const from = skyTimeOf(c, t)
  let to = Math.floor(from / DAY_LENGTH) * DAY_LENGTH + (night ? NIGHT_AT : MORNING_AT)
  if (to <= from + 1) to += DAY_LENGTH
  const dur = glideLength(from, to)
  c.glide = { from, to, at: t, dur }
  if (night) c.hold = to
  else {
    c.hold = null
    c.shift = to - (t + dur)
  }
}

/** sleeping through the night: straight to the morning (the day runs on), no glide */
export const skyWake = (c: SkyClock, t: number, wakeAt: number) => {
  const from = skyTimeOf(c, t)
  let to = Math.floor(from / DAY_LENGTH) * DAY_LENGTH + wakeAt
  if (to <= from) to += DAY_LENGTH
  c.glide = null
  c.hold = null
  c.shift = to - t
}

/** the plain clock (sky = world time): nothing to store or send */
export const skyPlain = (c: SkyClock) => c.shift === 0 && c.hold === null && c.glide === null
