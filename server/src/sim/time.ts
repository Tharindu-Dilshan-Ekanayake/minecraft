/**
 * Day / night cycle shared by the server (mob spawning, burning, sleeping) and the browser (sky, light).
 * time = seconds since the world started; 0 = the start of sunrise. One day (DAY_LENGTH, 20 minutes):
 *
 *   sunrise  0:00 -  0:50   (50 s: night to day)
 *   day      0:50 - 10:50   (10 minutes of full daylight)
 *   sunset  10:50 - 11:40   (50 s: day to night)
 *   night   11:40 - 20:00   (8 minutes 20 s)
 *
 * The sun crosses the horizon half way through sunrise and sunset.
 */
import { DAY_LENGTH } from './constants.ts'

export const SUNRISE_SECONDS = 50
export const DAY_SECONDS = 600
export const SUNSET_SECONDS = 50
export const NIGHT_SECONDS = DAY_LENGTH - SUNRISE_SECONDS - DAY_SECONDS - SUNSET_SECONDS
/** when the sunset starts and ends (seconds into the day) */
const SUNSET_START = SUNRISE_SECONDS + DAY_SECONDS
const SUNSET_END = SUNSET_START + SUNSET_SECONDS
/** from the sun on the horizon at dawn to the sun on the horizon at dusk (s) */
const SUN_UP = SUNRISE_SECONDS / 2 + DAY_SECONDS + SUNSET_SECONDS / 2

/** seconds into the current day, 0 .. DAY_LENGTH */
export const timeOfDay = (time: number) => ((time % DAY_LENGTH) + DAY_LENGTH) % DAY_LENGTH

const smooth = (u: number) => u * u * (3 - 2 * u)

/**
 * 0..1 through the sun's circle: 0 the sun on the horizon at dawn, 0.25 noon, 0.5 the sun on the
 * horizon at dusk, 0.75 midnight (the day half takes SUN_UP seconds, the night half the rest)
 */
export const dayPhase = (time: number) => {
  const c = (timeOfDay(time) - SUNRISE_SECONDS / 2 + DAY_LENGTH) % DAY_LENGTH
  return c < SUN_UP ? (c / SUN_UP) * 0.5 : 0.5 + ((c - SUN_UP) / (DAY_LENGTH - SUN_UP)) * 0.5
}

/** sun height: sin of the sun angle, -1..1 */
export const sunHeight = (time: number) => Math.sin(dayPhase(time) * Math.PI * 2)

/** 0 at night .. 1 in daylight: eased up over the sunrise and down over the sunset (50 s each) */
export const daylight = (time: number) => {
  const t = timeOfDay(time)
  if (t < SUNRISE_SECONDS) return smooth(t / SUNRISE_SECONDS)
  if (t < SUNSET_START) return 1
  if (t < SUNSET_END) return 1 - smooth((t - SUNSET_START) / SUNSET_SECONDS)
  return 0
}

export const isDaytime = (time: number) => daylight(time) > 0.5

/** new worlds start in the morning, with the sun already up */
export const START_TIME = DAY_LENGTH * 0.06
