/**
 * Single player worlds saved on this device.
 *
 * - IndexedDB ("mc-saves"): `meta` (name, dates, play time, thumbnail) for the
 *   world list and `data` (the world itself) per world id. Edits are packed
 *   (3 bytes each), so even big worlds stay small.
 * - Falls back to localStorage when IndexedDB is unavailable (private mode,
 *   blocked storage); every access is wrapped so a failure never breaks play.
 * - The one save of older versions ("mc-world-v2") is imported once as "My World".
 * - Worlds are personal: each belongs to a scope, the Bloxity account ("user:<userId>") or
 *   "guest" for players who are not signed in. Listing, loading, renaming and deleting only
 *   work inside the current scope, so people sharing a device never see each other's worlds.
 */
import { VoxelWorld } from '../../../server/src/sim/voxel.ts'

export type WorldMeta = {
  id: string
  /** who it belongs to: "user:<Bloxity userId>" or "guest" */
  owner: string
  name: string
  /** the game mode it was made in (worlds from before creative have survival) */
  mode: GameMode
  seed: number
  created: number
  lastPlayed: number
  /** seconds played */
  playTime: number
  /** small JPEG data URL of the last view ('' = none yet) */
  thumb: string
}

export type GameMode = 'survival' | 'creative'
/** a saved world's game mode (anything unknown is survival) */
export const modeOf = (w: { mode?: unknown }): GameMode => (w.mode === 'creative' ? 'creative' : 'survival')

export type Spot = { x: number; y: number; z: number }
export type WorldSave = {
  v: 3
  seed: number
  /** world generation version: 2 = finer biomes and structures (content phase 7); older saves have none = 1 */
  gen?: number
  /** VoxelWorld.packAllEdits() */
  edits: Uint8Array
  pos: Spot
  spawn: Spot
  inventory: unknown
  survival: unknown
  time: number
  furnaces: unknown
  chests: unknown
  waypoints: unknown
  /** fed, bred and tamed animals (content phase 6; older saves have none) */
  mobs?: unknown
  /** what is written on signs (2026-12; older saves have none) */
  signs?: unknown
  /** head block of the player's bed (respawn point) */
  bed?: Spot | null
}

const DB_NAME = 'mc-saves'
const LEGACY_KEY = 'mc-world-v2'
const LS_INDEX = 'mc-worlds-index'
const LS_WORLD = 'mc-world-data-'

const toBase64 = (b: Uint8Array) => {
  let s = ''
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000))
  return btoa(s)
}
const fromBase64 = (s: string) => Uint8Array.from(atob(s), c => c.charCodeAt(0))

const request = <T>(r: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    r.onsuccess = () => resolve(r.result)
    r.onerror = () => reject(r.error)
  })
const done = (t: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    t.oncomplete = () => resolve()
    t.onerror = () => reject(t.error)
    t.onabort = () => reject(t.error)
  })

export const GUEST_SCOPE = 'guest'
/** the scope of a Bloxity user id (null = not signed in) */
export const scopeOf = (userId: string | null | undefined) => (userId ? `user:${userId}` : GUEST_SCOPE)

const MAX_NAME = 32
/** a world name as shown in the list (no control characters / markup, 32 characters at most) */
export const cleanWorldName = (v: string, fallback = 'New World') => v.replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, MAX_NAME) || fallback

/** a new world id (sortable, unique enough for one device) */
export const newWorldId = () => `w${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`

/** a seed from what the player typed: empty = random, a seed (0..1) as is, anything else hashed */
export const seedFrom = (text: string) => {
  const t = text.trim()
  if (!t) return Math.random()
  const n = Number(t)
  if (Number.isFinite(n) && n > 0 && n < 1) return n
  let h = 2166136261
  for (let i = 0; i < t.length; i++) h = Math.imul(h ^ t.charCodeAt(i), 16777619)
  return ((h >>> 0) % 1e9) / 1e9 + 1e-9
}

export default class Saves {
  private db: Promise<IDBDatabase | null> = this.open()
  private migrated: Promise<void> | null = null

  private open(): Promise<IDBDatabase | null> {
    return new Promise(resolve => {
      try {
        const r = indexedDB.open(DB_NAME, 1)
        r.onupgradeneeded = () => {
          r.result.createObjectStore('meta', { keyPath: 'id' })
          r.result.createObjectStore('data')
        }
        r.onsuccess = () => resolve(r.result)
        r.onerror = () => resolve(null)
        r.onblocked = () => resolve(null)
      } catch {
        resolve(null)
      }
    })
  }

  private async allMeta(): Promise<WorldMeta[]> {
    const db = await this.db
    try {
      if (db) return await request(db.transaction('meta').objectStore('meta').getAll() as IDBRequest<WorldMeta[]>)
      return JSON.parse(localStorage.getItem(LS_INDEX) || '[]') as WorldMeta[]
    } catch (e) {
      console.warn('[saves] could not list worlds', e)
      return []
    }
  }

  private async getMeta(id: string): Promise<WorldMeta | null> {
    const db = await this.db
    try {
      if (db) return ((await request(db.transaction('meta').objectStore('meta').get(id))) as WorldMeta) ?? null
      return (JSON.parse(localStorage.getItem(LS_INDEX) || '[]') as WorldMeta[]).find(m => m.id === id) ?? null
    } catch {
      return null
    }
  }

  private async putMeta(meta: WorldMeta) {
    const db = await this.db
    try {
      if (db) {
        const t = db.transaction('meta', 'readwrite')
        t.objectStore('meta').put(meta)
        await done(t)
      } else {
        const index = (JSON.parse(localStorage.getItem(LS_INDEX) || '[]') as WorldMeta[]).filter(m => m.id !== meta.id)
        index.push(meta)
        localStorage.setItem(LS_INDEX, JSON.stringify(index))
      }
      return true
    } catch (e) {
      console.warn('[saves] could not update the world list', e)
      return false
    }
  }

  /** this scope's worlds, most recently played first */
  async list(scope: string): Promise<WorldMeta[]> {
    await (this.migrated ??= this.migrateLegacy(scope))
    const all = await this.allMeta()
    // worlds saved before worlds were personal belong to whoever opens the list first on this device
    for (const m of all) {
      if (m.owner) continue
      m.owner = scope
      await this.putMeta(m)
    }
    return all.filter(m => m.owner === scope).sort((a, b) => b.lastPlayed - a.lastPlayed)
  }

  /** a world of this scope (null when it is not theirs or cannot be read) */
  async load(id: string, scope: string): Promise<WorldSave | null> {
    const meta = await this.getMeta(id)
    if (!meta || meta.owner !== scope) return null
    const db = await this.db
    try {
      if (db) return ((await request(db.transaction('data').objectStore('data').get(id))) as WorldSave) ?? null
      const raw = localStorage.getItem(LS_WORLD + id)
      if (!raw) return null
      const d = JSON.parse(raw) as WorldSave & { edits: string }
      return { ...d, edits: fromBase64(d.edits) }
    } catch (e) {
      console.warn('[saves] could not load the world', e)
      return null
    }
  }

  /** write a world (list entry and data together); false when it failed (storage full / blocked) */
  async put(meta: WorldMeta, save: WorldSave): Promise<boolean> {
    const db = await this.db
    try {
      if (db) {
        const t = db.transaction(['meta', 'data'], 'readwrite')
        t.objectStore('meta').put(meta)
        t.objectStore('data').put(save, meta.id)
        await done(t)
      } else {
        localStorage.setItem(LS_WORLD + meta.id, JSON.stringify({ ...save, edits: toBase64(save.edits) }))
        const index = (JSON.parse(localStorage.getItem(LS_INDEX) || '[]') as WorldMeta[]).filter(m => m.id !== meta.id)
        index.push(meta)
        localStorage.setItem(LS_INDEX, JSON.stringify(index))
      }
      return true
    } catch (e) {
      console.warn('[saves] could not save the world', e)
      return false
    }
  }

  /** a new name for a world of this scope; the updated entry (null when it is not theirs) */
  async rename(id: string, name: string, scope: string): Promise<WorldMeta | null> {
    const meta = await this.getMeta(id)
    if (!meta || meta.owner !== scope) return null
    meta.name = cleanWorldName(name, meta.name)
    return (await this.putMeta(meta)) ? meta : null
  }

  async remove(id: string, scope: string) {
    const meta = await this.getMeta(id)
    if (!meta || meta.owner !== scope) return
    const db = await this.db
    try {
      if (db) {
        const t = db.transaction(['meta', 'data'], 'readwrite')
        t.objectStore('meta').delete(id)
        t.objectStore('data').delete(id)
        await done(t)
      } else {
        localStorage.removeItem(LS_WORLD + id)
        const index = (JSON.parse(localStorage.getItem(LS_INDEX) || '[]') as WorldMeta[]).filter(m => m.id !== id)
        localStorage.setItem(LS_INDEX, JSON.stringify(index))
      }
    } catch (e) {
      console.warn('[saves] could not delete the world', e)
    }
  }

  /** the single save of older versions becomes "My World" of this scope (removed only once it is safely stored) */
  private async migrateLegacy(scope: string) {
    let raw: string | null = null
    try {
      raw = localStorage.getItem(LEGACY_KEY)
    } catch {
      return
    }
    if (!raw) return
    try {
      const d = JSON.parse(raw) as { v?: number; seed?: number; edits?: [string, number][] } & Record<string, unknown>
      if (d.v !== 2 || typeof d.seed !== 'number') return
      const w = new VoxelWorld(d.seed)
      w.loadEdits(Array.isArray(d.edits) ? d.edits : [])
      const now = Date.now()
      const meta: WorldMeta = { id: newWorldId(), owner: scope, name: 'My World', mode: 'survival', seed: d.seed, created: now, lastPlayed: now, playTime: 0, thumb: '' }
      const save: WorldSave = {
        v: 3,
        seed: d.seed,
        edits: w.packAllEdits(),
        pos: d.pos as Spot,
        spawn: d.spawn as Spot,
        inventory: d.inventory,
        survival: d.survival,
        time: Number(d.time) || 0,
        furnaces: d.furnaces ?? [],
        chests: d.chests ?? [],
        waypoints: d.waypoints ?? []
      }
      if (await this.put(meta, save)) localStorage.removeItem(LEGACY_KEY)
    } catch (e) {
      console.warn('[saves] could not import the old save', e)
    }
  }
}
