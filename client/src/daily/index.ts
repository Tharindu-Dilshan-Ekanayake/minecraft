/**
 * Daily rewards on the client: the record of the account playing on this device (localStorage, the
 * save scope: a Boxity user or the guest), the state to show, the claim.
 *
 * Single player and guests: this record is the whole truth. Signed-in players in multiplayer: the
 * server keeps the record (across devices) and says what may be claimed; the claim is its word, and
 * the local record is brought in step so single player the same day does not hand out a second gift.
 */
import { claimDaily, cleanDaily, dailyState, type DailyRecord, type DailyState } from '../../../server/src/sim/daily.ts'

const KEY = 'minebuild-daily:'

export default class Daily {
  private scope: () => string

  constructor(scope: () => string) {
    this.scope = scope
  }

  private load(): DailyRecord | null {
    try {
      return cleanDaily(JSON.parse(localStorage.getItem(KEY + this.scope()) ?? 'null'))
    } catch {
      return null
    }
  }

  private save(rec: DailyRecord) {
    try {
      localStorage.setItem(KEY + this.scope(), JSON.stringify(rec))
    } catch {
      /* no storage: the gift may be offered again next time */
    }
  }

  /** what this device knows */
  state(now = Date.now()): DailyState {
    return dailyState(this.load(), now)
  }

  /** take today's gift: the streak it makes, or 0 when it was taken already */
  claim(now = Date.now()) {
    const rec = claimDaily(this.load(), now)
    if (!rec) return 0
    this.save(rec)
    return rec.streak
  }

  /** the server's record (an account in multiplayer) mirrored here */
  mirror(rec: DailyRecord) {
    this.save(rec)
  }
}
