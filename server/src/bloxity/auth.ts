import { BLOXITY_API_URL, BLOXITY_GAME_SLUG } from './env.ts'

/** What the server knows about a connected player after verification. */
export type VerifiedPlayer = {
  /** 'legion_<accountId>' for a verified account, 'guest_<sessionId>' otherwise */
  playerId: string
  /** Boxity account id (token sub) or null for guests */
  accountId: string | null
  username: string
  displayName: string
  guest: boolean
  /** Boxity guest ids this browser played as before signing in (progress carry-over) */
  carriedFrom: string[]
}

type VerifyResponse = {
  valid?: boolean
  user?: { _id?: string; username?: string; displayName?: string }
  carriedFrom?: string[]
}

const VERIFY_TIMEOUT_MS = 8000

/**
 * Verify a Boxity game token with the platform. The server trusts ONLY the
 * user returned here; a missing or refused token makes the player a guest
 * with an id the SERVER makes. Never decode the token locally.
 */
export const verifyGameToken = async (
  token: unknown
): Promise<{ accountId: string; username: string; displayName: string; carriedFrom: string[] } | null> => {
  if (typeof token !== 'string' || !token || token.length > 4096) return null
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), VERIFY_TIMEOUT_MS)
  try {
    const res = await fetch(`${BLOXITY_API_URL}/v1/auth/game-token/verify`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ gameSlug: BLOXITY_GAME_SLUG }),
      signal: ctrl.signal
    })
    if (!res.ok) return null
    const data = (await res.json().catch(() => null)) as VerifyResponse | null
    const id = data?.user?._id
    if (!data?.valid || typeof id !== 'string' || !id) return null
    const username = safeName(data.user?.username) || `player_${id.slice(-6)}`
    return {
      accountId: id,
      username,
      displayName: safeName(data.user?.displayName) || username,
      carriedFrom: Array.isArray(data.carriedFrom)
        ? data.carriedFrom.filter(v => typeof v === 'string').slice(0, 5)
        : []
    }
  } catch (e) {
    console.warn('[bloxity] token verify failed:', (e as Error).message)
    return null
  } finally {
    clearTimeout(timer)
  }
}

/** Display-only names: letters, digits, _ . - and spaces, max 24 chars. */
export const safeName = (v: unknown): string =>
  typeof v === 'string'
    ? v.replace(/[^\w .\-]/g, '').trim().slice(0, 24)
    : ''

/** Guest identity the SERVER makes; never from a client-sent id. */
export const guestPlayer = (sessionId: string, guestName: unknown): VerifiedPlayer => {
  const name = safeName(guestName) || `Guest ${sessionId.slice(0, 4)}`
  return {
    playerId: `guest_${sessionId}`,
    accountId: null,
    username: name,
    displayName: name,
    guest: true,
    carriedFrom: []
  }
}
