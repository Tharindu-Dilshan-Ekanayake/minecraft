/**
 * Single player worlds kept in the player's account too (server/src/api/saves.ts), so My World shows the
 * same worlds on every device signed in to it: a new laptop, a phone, a browser whose data was cleared.
 * Each device plays its own copy (IndexedDB: it works offline); the account's copy follows the play:
 *  - a saved world goes up a while after (at most every UPLOAD_EVERY_MS while playing; at once when the
 *    player leaves it)
 *  - My World lists the account's worlds this device does not have yet: playing one gets it first; a world
 *    played on another device since is got again before it is played here
 *  - two devices that both played a world apart: nothing is lost, this device's play becomes "Name (2)"
 *  - deleted or renamed on one device: on the others too (offline: once it is back)
 * Guests keep their worlds on this device only (an account needs signing in). Packing and the network
 * for a world are in saves/cloud.worker.ts: a world is megabytes, never a frame of the game.
 */
import { boxity } from '../bloxity'
import { apiBase } from '../network/api'
import type Saves from '.'
import { scopeOf } from '.'
import { cleanWorldName, MAX_NAME, newWorldId, type WorldInfo, type WorldMeta } from './format'
import type { CloudDown, CloudReply, CloudUp } from './cloud.worker'

/** what the account's list says of a world (server AccountSaveItem) */
export type CloudItem = { id: string; meta: WorldInfo; updatedAt: number; dataAt: number; size: number; deleted?: boolean }
type CloudList = { maxSaves: number; maxBytes: number; partChars: number; saves: CloudItem[] }
/** a world as My World lists it: on this device, or in the account only (playing it gets it first) */
export type ListedWorld = WorldMeta & { remote?: true }

/** while it is played, a world goes up at most this often (leaving it: at once) */
const UPLOAD_EVERY_MS = 5 * 60_000
/** a world that could not go up (offline, the server busy) is tried again after this long */
const RETRY_MS = 60_000
/** the account's list asked again at most this often (My World opened again and again) */
const LIST_EVERY_MS = 20_000
const TIMEOUT_MS = 15_000
const DEVICE_KEY = 'mc-device'
/** deletes made offline, sent when the account answers again: { [scope]: ids } */
const DELETES_KEY = 'mc-cloud-deletes'

const token64 = (bytes: number) =>
  btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(bytes))))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')

let memoryDevice = ''
/** this device's id for the account (who wrote a world last: its own copy may go up again) */
const deviceId = () => {
  try {
    let d = localStorage.getItem(DEVICE_KEY) ?? ''
    if (!/^[A-Za-z0-9_-]{16,40}$/.test(d)) {
      d = token64(16)
      localStorage.setItem(DEVICE_KEY, d)
    }
    return d
  } catch {
    return (memoryDevice ||= token64(16))
  }
}

const infoOf = (m: WorldMeta): WorldInfo => ({
  name: m.name,
  mode: m.mode,
  difficulty: m.difficulty,
  seed: m.seed,
  created: m.created,
  lastPlayed: m.lastPlayed,
  playTime: m.playTime,
  thumb: m.thumb
})

/** "Name (2)", "Name (3)"...: the first not taken (32 characters at most) */
const copyName = (name: string, taken: Set<string>) => {
  const base = name.replace(/ \(\d+\)$/, '')
  for (let n = 2; ; n++) {
    const tail = ` (${n})`
    const out = cleanWorldName(base.slice(0, MAX_NAME - tail.length) + tail)
    if (!taken.has(out)) return out
  }
}

const readDeletes = (): Record<string, string[]> => {
  try {
    const v = JSON.parse(localStorage.getItem(DELETES_KEY) || '{}') as unknown
    return v && typeof v === 'object' ? (v as Record<string, string[]>) : {}
  } catch {
    return {}
  }
}
const writeDeletes = (d: Record<string, string[]>) => {
  try {
    localStorage.setItem(DELETES_KEY, JSON.stringify(d))
  } catch {
    /* kept for this visit only */
  }
}

export default class CloudSaves {
  /**
   * serial: runs fn after the saves under way, and the saves after it wait for it (a world taken over by
   * the account's copy, or kept as a copy of its own, never crosses a save of it)
   */
  constructor(
    private saves: Saves,
    private serial: <T>(fn: () => Promise<T>) => Promise<T>
  ) {}

  /** a world of this device became a copy of its own (played on another device meanwhile): its old id and the copy */
  onCopy: ((oldId: string, copy: WorldMeta) => void) | null = null
  /** something to tell the player (the account full, a world too big for it, a copy made) */
  onNote: ((text: string) => void) | null = null
  /** what My World lists changed (a world got, deleted on another device, a copy made) */
  onChange: (() => void) | null = null
  /** the world being played here (a sync never deletes or renames it under the player) */
  inPlay: (() => string | null) | null = null

  /** the account's worlds as last heard, and whose */
  private items = new Map<string, CloudItem>()
  private itemsScope = ''
  private itemsAt = 0
  private limits = { maxSaves: 50, maxBytes: 12 * 1024 * 1024, partChars: 512 * 1024 }
  /** worlds to send up: id -> when */
  private due = new Map<string, number>()
  /** when each world last went up */
  private lastUp = new Map<string, number>()
  private timer: ReturnType<typeof setTimeout> | null = null
  private pumping = false
  private worker: Worker | null = null
  private jobs = new Map<number, (r: CloudReply) => void>()
  private nextJob = 1
  private syncing: Promise<void> | null = null
  /** notes already given this visit */
  private told = new Set<string>()

  /** signed in: the account keeps the worlds too */
  get on() {
    return !!boxity.getUser()?._id && !!boxity.getToken()
  }
  private get scope() {
    return scopeOf(boxity.getUser()?._id)
  }

  // ------------------------------------------------------------ what My World shows

  /** the account's worlds this device does not have (My World lists them; playing one gets it first) */
  accountOnly(local: WorldMeta[]): ListedWorld[] {
    if (!this.on || this.itemsScope !== this.scope) return []
    const have = new Set(local.map(w => w.id))
    const out: ListedWorld[] = []
    for (const s of this.items.values())
      if (!s.deleted && !have.has(s.id)) out.push({ ...s.meta, id: s.id, owner: this.scope, cloudAt: s.dataAt, syncedPlay: s.meta.lastPlayed, remote: true })
    return out
  }

  /** played here since it was last in step with the account (or never in it) */
  unsynced(meta: WorldMeta) {
    return meta.lastPlayed > (meta.syncedPlay ?? -1)
  }

  /** the account has a newer copy than this device (played on another device since): got before it is played */
  behind(meta: WorldMeta) {
    const s = this.on && this.itemsScope === this.scope ? this.items.get(meta.id) : undefined
    return !!s && !s.deleted && s.dataAt > (meta.cloudAt ?? 0) && !this.unsynced(meta)
  }

  // ------------------------------------------------------------ the account's list, side by side with the device's

  /** the account's list again (false: signed out, or no answer) */
  async refresh(force = false): Promise<boolean> {
    if (!this.on) {
      this.items.clear()
      this.itemsScope = ''
      return false
    }
    const scope = this.scope
    if (!force && this.itemsScope === scope && Date.now() - this.itemsAt < LIST_EVERY_MS) return true
    const r = await this.call<CloudList>('/api/me/saves')
    if (r.status !== 200 || !r.data || !Array.isArray(r.data.saves) || scope !== this.scope) return false
    this.items = new Map(r.data.saves.map(s => [s.id, { ...s, dataAt: s.dataAt ?? s.updatedAt }]))
    this.itemsScope = scope
    this.itemsAt = Date.now()
    this.limits = { maxSaves: r.data.maxSaves || 50, maxBytes: r.data.maxBytes || this.limits.maxBytes, partChars: r.data.partChars || this.limits.partChars }
    return true
  }

  /**
   * the device and the account side by side (signed in, the game opened, My World opened): worlds newer
   * here (or never in the account) go up; deleted on another device: gone here too (unless played here
   * since: then it stays, as a world of its own); renamed on another device: renamed here too
   */
  sync(force = false): Promise<void> {
    return (this.syncing ??= this.syncNow(force).finally(() => (this.syncing = null)))
  }

  private async syncNow(force: boolean) {
    if (!this.on) return
    const scope = this.scope
    await this.sendDeletes(scope)
    if (!(await this.refresh(force))) return
    const local = (await this.saves.list(scope)).filter(m => m.owner === scope)
    const playing = this.inPlay?.() ?? null
    let changed = false
    for (const m of local) {
      const s = this.items.get(m.id)
      if (s?.deleted) {
        // played here since (or never in the account), or being played: it stays, a world of its own
        if (this.unsynced(m) || !m.cloudAt || m.id === playing) this.saved(m, true)
        else {
          await this.serial(() => this.saves.remove(m.id, scope))
          changed = true
        }
        continue
      }
      // renamed on another device (this copy in step with the account's world)
      if (s && s.meta.name !== m.name && !this.unsynced(m) && s.dataAt === m.cloudAt && m.id !== playing) {
        await this.serial(() => this.saves.rename(m.id, s.meta.name, scope))
        changed = true
      }
      if (!s || this.unsynced(m)) this.saved(m, true)
    }
    if (changed) this.onChange?.()
  }

  // ------------------------------------------------------------ up

  /** a world was saved on this device: it goes up a while later (now: at once) */
  saved(meta: WorldMeta, now = false) {
    if (!this.on || meta.owner !== this.scope) return
    const at = now ? Date.now() : Math.max(Date.now(), (this.lastUp.get(meta.id) ?? 0) + UPLOAD_EVERY_MS)
    const was = this.due.get(meta.id)
    if (was === undefined || at < was) this.due.set(meta.id, at)
    this.schedule()
  }

  /** whatever waits goes up now (the player left the world); gap: not sooner than this after its last upload */
  flush(gap = 0) {
    for (const [id, at] of this.due) this.due.set(id, Math.min(at, (this.lastUp.get(id) ?? 0) + gap))
    this.schedule()
  }

  private schedule() {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    if (!this.due.size || this.pumping) return
    let next = Infinity
    for (const at of this.due.values()) next = Math.min(next, at)
    this.timer = setTimeout(() => void this.pump(), Math.max(0, next - Date.now()))
  }

  private async pump() {
    if (this.pumping) return
    this.pumping = true
    try {
      for (;;) {
        const now = Date.now()
        let id = ''
        for (const [k, at] of this.due)
          if (at <= now) {
            id = k
            break
          }
        if (!id) break
        this.due.delete(id)
        if ((await this.upload(id)) === 'retry') this.due.set(id, Date.now() + RETRY_MS)
      }
    } finally {
      this.pumping = false
      this.schedule()
    }
  }

  /** a world of this device into the account ('retry': later, offline or the server busy) */
  private async upload(id: string): Promise<'done' | 'retry' | 'skip'> {
    const token = boxity.getToken()
    if (!token || !this.on) return 'skip'
    const scope = this.scope
    const meta = await this.saves.entry(id)
    if (!meta || meta.owner !== scope) return 'skip'
    // nothing new since it was last in step
    if (meta.cloudAt && !this.unsynced(meta)) return 'done'
    const save = await this.saves.load(id, scope)
    if (!save) return 'skip'
    const r = await this.run({
      t: 'up',
      api: apiBase(),
      token,
      id,
      upload: token64(12),
      base: meta.cloudAt ?? 0,
      device: deviceId(),
      meta: infoOf(meta),
      save,
      partChars: this.limits.partChars,
      maxBytes: this.limits.maxBytes
    })
    if (r.ok) {
      this.lastUp.set(id, Date.now())
      await this.serial(() => this.saves.markSynced(id, r.updatedAt, meta.lastPlayed))
      if (this.itemsScope === scope) this.items.set(id, { id, meta: infoOf(meta), updatedAt: r.updatedAt, dataAt: r.updatedAt, size: 0 })
      return 'done'
    }
    if (r.status === 409 && r.error === 'conflict') {
      await this.keepBoth(id)
      return 'done'
    }
    if (r.status === 409 && r.error === 'full') {
      this.note('full', `Your account keeps ${this.limits.maxSaves} worlds: delete one in My World to keep '${meta.name}' there too (it is safe on this device)`)
      return 'skip'
    }
    if (r.status === 413) {
      this.note(`big:${id}`, `'${meta.name}' is too big to keep in your account: it is safe on this device (Backup keeps a copy too)`)
      return 'skip'
    }
    // signed out, a world the account cannot take (an old id), or broken here: not again this visit
    if (r.status === 401 || r.status === 400 || r.status === -1) return 'skip'
    return 'retry'
  }

  /**
   * the account's copy changed since this device's (played on another device, or deleted there): what was
   * played here becomes a world of its own (a new id, "Name (2)" while the other is still in the account)
   */
  private async keepBoth(id: string) {
    const scope = this.scope
    await this.refresh(true)
    const gone = !!this.items.get(id)?.deleted
    let copy: WorldMeta | null = null
    let was = ''
    await this.serial(async () => {
      const meta = await this.saves.entry(id)
      const save = meta ? await this.saves.load(id, scope) : null
      if (!meta || !save) return
      was = meta.name
      const taken = new Set([...(await this.saves.list(scope)).map(w => w.name), ...[...this.items.values()].filter(s => !s.deleted).map(s => s.meta.name)])
      const made: WorldMeta = { ...meta, id: newWorldId(), name: gone ? meta.name : copyName(meta.name, taken), cloudAt: undefined, syncedPlay: undefined, lastPlayed: Math.max(Date.now(), meta.lastPlayed + 1) }
      if (!(await this.saves.put(made, save))) return
      // the account's copy takes the old id's place (listed from the account; got when it is played)
      await this.saves.remove(id, scope)
      copy = made
      this.onCopy?.(id, made)
    })
    const c = copy as WorldMeta | null
    if (!c) return
    if (!gone) this.note(`copy:${id}`, `'${was}' was played on another device too: what you played here is kept as '${c.name}'`)
    this.saved(c, true)
    this.onChange?.()
  }

  // ------------------------------------------------------------ down

  /** this device gets the account's copy of a world (before it is played); false: it could not */
  async pull(id: string): Promise<boolean> {
    const token = boxity.getToken()
    if (!token || !this.on) return false
    const scope = this.scope
    const r = await this.run({ t: 'down', api: apiBase(), token, id })
    if (!r.ok || !r.meta || !r.save || scope !== this.scope) return false
    const meta: WorldMeta = { ...r.meta, id, owner: scope, cloudAt: r.dataAt ?? r.updatedAt, syncedPlay: r.meta.lastPlayed }
    const save = r.save
    return this.serial(() => this.saves.put(meta, save))
  }

  // ------------------------------------------------------------ rename, delete

  /** renamed on this device (or an account world, from the list): the account's copy too */
  async rename(id: string, name: string) {
    if (!this.on) return false
    const scope = this.scope
    const s = this.itemsScope === scope ? this.items.get(id) : undefined
    const r = await this.call<{ updatedAt: number }>('/api/me/save/rename', { id, name })
    if (r.status === 200 && r.data) {
      if (s) {
        s.meta = { ...s.meta, name }
        s.updatedAt = r.data.updatedAt
      }
      return true
    }
    if (r.status === 404) return false
    // offline: the name goes up with the world (it counts as not in step until then)
    const meta = await this.saves.entry(id)
    if (meta && meta.owner === scope) {
      await this.serial(() => this.saves.markSynced(id, meta.cloudAt ?? 0, -1))
      this.saved(meta)
    }
    return false
  }

  /** deleted on this device (or an account world, from the list): from the account too (offline: when it can) */
  async remove(id: string) {
    if (!this.on) return
    const scope = this.scope
    this.due.delete(id)
    const s = this.itemsScope === scope ? this.items.get(id) : undefined
    if (s) s.deleted = true
    if (await this.sendDelete(id)) return
    const d = readDeletes()
    d[scope] = [...new Set([...(d[scope] ?? []), id])].slice(-100)
    writeDeletes(d)
  }

  private async sendDelete(id: string) {
    const r = await this.call('/api/me/save/delete', { id, device: deviceId() })
    // 400: not a world the account could have
    return r.status === 200 || r.status === 400
  }

  private async sendDeletes(scope: string) {
    const d = readDeletes()
    const ids = d[scope]
    if (!ids?.length) return
    const left: string[] = []
    for (const id of ids) if (!(await this.sendDelete(id))) left.push(id)
    if (left.length) d[scope] = left
    else delete d[scope]
    writeDeletes(d)
  }

  // ------------------------------------------------------------ plumbing

  private note(key: string, text: string) {
    if (this.told.has(key)) return
    this.told.add(key)
    this.onNote?.(text)
  }

  /** a small request of the account's (the list, a rename, a delete); status 0: no answer */
  private async call<T>(path: string, body?: unknown): Promise<{ status: number; data: T | null }> {
    const token = boxity.getToken()
    if (!token) return { status: 401, data: null }
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS)
    try {
      const res = await fetch(apiBase() + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: ctrl.signal,
        cache: 'no-store'
      })
      return { status: res.status, data: (await res.json().catch(() => null)) as T | null }
    } catch {
      return { status: 0, data: null }
    } finally {
      clearTimeout(timer)
    }
  }

  /** a world up or down, in the worker */
  private run(m: Omit<CloudUp, 'job'> | Omit<CloudDown, 'job'>): Promise<CloudReply> {
    const job = this.nextJob++
    return new Promise(resolve => {
      try {
        this.worker ??= this.makeWorker()
        this.jobs.set(job, resolve)
        this.worker.postMessage({ ...m, job })
      } catch (e) {
        this.jobs.delete(job)
        resolve({ job, ok: false, status: -1, error: String((e as Error)?.message ?? e) })
      }
    })
  }

  private makeWorker() {
    const w = new Worker(new URL('./cloud.worker.ts', import.meta.url), { type: 'module' })
    w.onmessage = (e: MessageEvent<CloudReply>) => {
      const r = e.data
      const done = this.jobs.get(r.job)
      this.jobs.delete(r.job)
      done?.(r)
    }
    w.onerror = () => {
      for (const [job, done] of this.jobs) done({ job, ok: false, status: -1, error: 'the worker failed' })
      this.jobs.clear()
      this.worker = null
    }
    return w
  }
}
