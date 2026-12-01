/**
 * Day / night cycle shared by the server (mob spawning, burning) and the
 * browser (sky, light). time = seconds since the world started; 0 = sunrise.
 */
import { DAY_LENGTH } from './constants.ts'

/** 0..1 through the day: 0 sunrise, 0.25 noon, 0.5 sunset, 0.75 midnight */
export const dayPhase = (time: number) => (((time % DAY_LENGTH) + DAY_LENGTH) % DAY_LENGTH) / DAY_LENGTH

/** sun height: sin of the sun angle, -1..1 */
export const sunHeight = (time: number) => Math.sin(dayPhase(time) * Math.PI * 2)

/** 0 at night .. 1 in daylight, smooth over sunrise / sunset (about 100 s) */
export const daylight = (time: number) => Math.min(1, Math.max(0, 0.5 + sunHeight(time) * 2.2))

export const isDaytime = (time: number) => daylight(time) > 0.5

/** new worlds start in the morning, with the sun already up */
export const START_TIME = DAY_LENGTH * 0.06
