/**
 * How many people are playing right now (single player and multiplayer alike), for the title screen.
 *
 *   POST /api/online/ping   { id }   a player is in a world: the browser sends one a minute
 *   GET  /api/online                  { online }  who pinged in the last 90 seconds
 *
 * `id` is a random string the browser makes for each visit: it is not an account, is never saved on the
 * player's side, and nothing but the id and the time of its last ping is kept (the database drops it
 * after 10 minutes). Any server answers: the count is read from the shared store.
 */
import { createEndpoint } from 'colyseus'
import { getStore } from '../persist/index.ts'

/** a ping counts for this long */
const ALIVE_MS = 90_000
/** one ping per id this often at most (a faster one is accepted but not written) */
const MIN_GAP_MS = 20_000
/** most writes per minute this server accepts (a flood of made-up ids cannot hammer the database) */
const WRITES_PER_MIN = 6000
const COUNT_CACHE_MS = 5000
const ID_RE = /^[A-Za-z0-9_-]{8,40}$/

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } })

const last = new Map<string, number>()
let windowAt = 0
let writes = 0
let cached = { at: 0, n: 0 }

const ping = createEndpoint('/api/online/ping', { method: 'POST' }, async ctx => {
  const id = (ctx.body as { id?: unknown } | undefined)?.id
  if (typeof id !== 'string' || !ID_RE.test(id)) return json(400, { error: 'bad id' })
  const now = Date.now()
  if (now - (last.get(id) ?? 0) < MIN_GAP_MS) return json(200, { ok: true })
  if (now - windowAt > 60_000) {
    windowAt = now
    writes = 0
  }
  if (writes >= WRITES_PER_MIN) return json(200, { ok: true })
  writes++
  if (last.size > 50_000) last.clear()
  last.set(id, now)
  try {
    await (await getStore()).playPing(id, now)
  } catch {
    /* the count just misses this one */
  }
  return json(200, { ok: true })
})

const online = createEndpoint('/api/online', { method: 'GET' }, async () => {
  const now = Date.now()
  if (now - cached.at > COUNT_CACHE_MS) {
    try {
      cached = { at: now, n: await (await getStore()).playersSince(now - ALIVE_MS) }
    } catch {
      return json(200, { online: null })
    }
  }
  return json(200, { online: cached.n })
})

export const onlineEndpoints = { ping, online }
