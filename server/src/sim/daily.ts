/**
 * Daily rewards: a gift for each day a player comes back, better each day of a streak of seven, the
 * streak kept when the days follow one another (UTC days) and started again after a missed day.
 *
 * Shared by the server (accounts: the record is kept in the store, the claim is the server's word) and
 * the client (single player and guests: the record is kept on the device).
 */
import type { ItemStack } from './inventory.ts'

export type DailyRecord = {
  /** the UTC day of the last claim ('2026-12-07') */
  last: string
  /** days in a row claimed, that day included */
  streak: number
}

/** what the client is told: can the gift be taken now, which day of the seven, how long the streak is */
export type DailyState = {
  claimable: boolean
  /** 1..7: the gift of this day (the streak this claim makes / made) */
  day: number
  streak: number
}

/** the seven gifts (day 1 .. day 7), then round again */
export const DAILY_REWARDS: ItemStack[][] = [
  [{ id: 'bread', count: 6 }],
  [{ id: 'torch', count: 16 }],
  [{ id: 'jade', count: 2 }],
  [{ id: 'arrow', count: 24 }],
  [{ id: 'iron_ingot', count: 4 }],
  [{ id: 'jade', count: 5 }],
  [
    { id: 'diamond', count: 1 },
    { id: 'jade', count: 8 }
  ]
]

export const dayKey = (now = Date.now()) => new Date(now).toISOString().slice(0, 10)

/** whole days from a to b (UTC day keys) */
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000)

export const dayOfStreak = (streak: number) => ((Math.max(1, streak) - 1) % 7) + 1

/** the state of a record now */
export const dailyState = (rec: DailyRecord | null | undefined, now = Date.now()): DailyState => {
  const today = dayKey(now)
  if (!rec || !rec.last || !(rec.streak > 0)) return { claimable: true, day: 1, streak: 1 }
  const gap = daysBetween(rec.last, today)
  if (gap <= 0) return { claimable: false, day: dayOfStreak(rec.streak), streak: rec.streak }
  const streak = gap === 1 ? rec.streak + 1 : 1
  return { claimable: true, day: dayOfStreak(streak), streak }
}

/** the record after a claim now, or null when today's was taken already */
export const claimDaily = (rec: DailyRecord | null | undefined, now = Date.now()): DailyRecord | null => {
  const s = dailyState(rec, now)
  return s.claimable ? { last: dayKey(now), streak: s.streak } : null
}

/** the gift of a day (1..7), a copy */
export const rewardOf = (day: number): ItemStack[] => DAILY_REWARDS[Math.min(7, Math.max(1, Math.floor(day))) - 1].map(s => ({ ...s }))

/** a valid record read from storage / the wire, or null */
export const cleanDaily = (v: unknown): DailyRecord | null => {
  const r = v as Partial<DailyRecord> | null
  if (!r || typeof r !== 'object' || typeof r.last !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(r.last)) return null
  const streak = Number(r.streak)
  if (!Number.isFinite(streak) || streak < 1 || streak > 100000) return null
  return { last: r.last, streak: Math.floor(streak) }
}
