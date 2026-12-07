/**
 * Production store on Boxity hosting: MongoDB (MONGODB_URI). Collections are
 * prefixed (mc_worlds, mc_chunks, mc_chests, mc_players) so they never clash with other data.
 * World writes are fenced by a lease: only the room holding it may save, so
 * two pods can never overwrite each other's world.
 * mc_chunks holds one small document per edited chunk (at most 96 KB), so a
 * world can grow far beyond MongoDB's 16 MB document limit and a save only
 * writes the chunks that changed.
 */
import { Binary, MongoClient, type AnyBulkWriteOperation, type Collection } from 'mongodb'
import {
  QUEUE_STALE_MS,
  roomOfOwner,
  worldIdOf,
  type ChestRecord,
  type ChunkEdits,
  type PlayerRecord,
  type PlayerWorldEntry,
  type PlayerWorldPatch,
  type QueueEntry,
  type Store,
  type WorldRecord,
  type WorldSummary
} from './types.ts'
import { worldDifficultyOf, worldModeOf } from './types.ts'
import { cleanDaily, type DailyRecord } from '../sim/daily.ts'

type ChunkDoc = { _id: string; w: string; x: number; z: number; e: Binary }
type ChestDoc = { _id: string; w: string; k: string; s: unknown[] }
type CounterDoc = { _id: string; seq: number }

type WorldDoc = {
  _id: string
  seed?: number
  gen?: number
  time?: number
  furnaces?: WorldRecord['furnaces']
  signs?: WorldRecord['signs']
  mobs?: WorldRecord['mobs']
  oneblock?: unknown
  updatedAt?: number
  publicName?: string
  creator?: string | null
  createdAt?: number
  lastActiveAt?: number
  inviteCode?: string
  private?: boolean
  mode?: string
  difficulty?: string
  version?: 1 | 2
  leaseOwner?: string
  leaseUntil?: number
  /** room id of the lease owner (Join Friend: room -> world) */
  leaseRoom?: string
  /** players online, valid while the lease is */
  online?: number
  /** when players last left (at most 10) */
  leaves?: number[]
}
type PresenceDoc = { _id: string; at: Date }
type AccountDoc = { _id: string; daily?: DailyRecord }
type QueueDoc = { _id: string; w: string; k: string; member: boolean; since: number; seen: number; offerUntil: number }
const queueEntryOf = (d: QueueDoc): QueueEntry => ({ worldId: d.w, key: d.k, member: d.member, since: d.since, seen: d.seen, offerUntil: d.offerUntil })
/** w / k: world id and player key, so a player's worlds can be listed */
type PlayerDoc = PlayerRecord & { _id: string; w?: string; k?: string }

const SUMMARY_FIELDS = { _id: 1, seed: 1, publicName: 1, creator: 1, inviteCode: 1, private: 1, mode: 1, difficulty: 1, lastActiveAt: 1, updatedAt: 1, leaseUntil: 1, online: 1, leaves: 1 } as const
const summaryOf = (d: WorldDoc, now: number): WorldSummary => ({
  worldId: d._id,
  publicName: d.publicName || d._id,
  online: (d.leaseUntil ?? 0) > now ? d.online ?? 0 : 0,
  creator: d.creator ?? null,
  inviteCode: d.inviteCode ?? '',
  private: !!d.private,
  mode: worldModeOf(d.mode),
  difficulty: worldDifficultyOf(worldModeOf(d.mode), d.difficulty),
  lastActiveAt: d.lastActiveAt ?? d.updatedAt ?? 0,
  leaves: d.leaves ?? []
})
const ENTRY_FIELDS = { w: 1, nickname: 1, pinned: 1, lastPlayed: 1, playtime: 1, updatedAt: 1, member: 1, lastVisited: 1 } as const
const entryOf = (d: Partial<PlayerDoc>): PlayerWorldEntry => ({
  worldId: d.w ?? '',
  nickname: d.nickname ?? '',
  pinned: !!d.pinned,
  lastPlayed: d.lastPlayed ?? d.updatedAt ?? 0,
  playtime: d.playtime ?? 0,
  member: !!d.member,
  lastVisited: d.lastVisited ?? 0
})

export class MongoStore implements Store {
  readonly kind = 'mongo' as const

  private constructor(client: MongoClient, worlds: Collection<WorldDoc>, chunks: Collection<ChunkDoc>, chests: Collection<ChestDoc>, players: Collection<PlayerDoc>, queue: Collection<QueueDoc>, presence: Collection<PresenceDoc>) {
    this.client = client
    this.queue = queue
    this.presence = presence
    this.counters = client.db(worlds.dbName).collection<CounterDoc>('mc_counters')
    this.accounts = client.db(worlds.dbName).collection<AccountDoc>('mc_accounts')
    this.worlds = worlds
    this.chunks = chunks
    this.chests = chests
    this.players = players
  }

  private client: MongoClient
  private counters: Collection<CounterDoc>
  private worlds: Collection<WorldDoc>
  private chunks: Collection<ChunkDoc>
  private chests: Collection<ChestDoc>
  private players: Collection<PlayerDoc>
  private queue: Collection<QueueDoc>
  private accounts: Collection<AccountDoc>
  private presence: Collection<PresenceDoc>

  static async connect(uri: string, dbName?: string) {
    const client = new MongoClient(uri, { serverSelectionTimeoutMS: 8000 })
    await client.connect()
    const db = client.db(dbName || undefined)
    const chunks = db.collection<ChunkDoc>('mc_chunks')
    await chunks.createIndex({ w: 1 })
    const chests = db.collection<ChestDoc>('mc_chests')
    await chests.createIndex({ w: 1 })
    const worlds = db.collection<WorldDoc>('mc_worlds')
    await worlds.createIndex({ lastActiveAt: -1 })
    await worlds.createIndex({ leaseRoom: 1 }, { sparse: true })
    await worlds.createIndex({ leaseUntil: 1 })
    const players = db.collection<PlayerDoc>('mc_players')
    await players.createIndex({ k: 1 })
    // records saved before worlds could be listed per player: their ids are "<world>:<key>"
    await players.updateMany({ k: { $exists: false } }, [
      { $set: { w: { $arrayElemAt: [{ $split: ['$_id', ':'] }, 0] }, k: { $arrayElemAt: [{ $split: ['$_id', ':'] }, 1] } } }
    ])
    const queue = db.collection<QueueDoc>('mc_queue')
    await queue.createIndex({ w: 1 })
    await queue.createIndex({ k: 1 })
    // who is playing now: one small document per visit, dropped by Mongo itself 10 minutes after the last ping
    const presence = db.collection<PresenceDoc>('mc_presence')
    await presence.createIndex({ at: 1 }, { expireAfterSeconds: 600 })
    return new MongoStore(client, worlds, chunks, chests, players, queue, presence)
  }

  async tryClaim(worldId: string, owner: string, leaseMs: number) {
    const now = Date.now()
    try {
      const doc = await this.worlds.findOneAndUpdate(
        { _id: worldId, $or: [{ leaseUntil: { $lt: now } }, { leaseOwner: owner }, { leaseUntil: { $exists: false } }] },
        { $set: { leaseOwner: owner, leaseRoom: roomOfOwner(owner), leaseUntil: now + leaseMs } },
        { upsert: true, returnDocument: 'after' }
      )
      return doc?.leaseOwner === owner
    } catch (e) {
      // the filter did not match an existing, leased world: the upsert collides on _id
      if ((e as { code?: number }).code === 11000) return false
      throw e
    }
  }

  async renew(worldId: string, owner: string, leaseMs: number) {
    const r = await this.worlds.updateOne({ _id: worldId, leaseOwner: owner }, { $set: { leaseUntil: Date.now() + leaseMs } })
    return r.matchedCount === 1
  }

  async release(worldId: string, owner: string) {
    await this.worlds.updateOne({ _id: worldId, leaseOwner: owner }, { $set: { leaseUntil: 0, online: 0 }, $unset: { leaseOwner: '', leaseRoom: '' } })
  }

  async leaseHolder(worldId: string) {
    const d = await this.worlds.findOne({ _id: worldId }, { projection: { leaseOwner: 1, leaseUntil: 1 } })
    return d?.leaseOwner && (d.leaseUntil ?? 0) > Date.now() ? d.leaseOwner : null
  }

  async takeOver(worldId: string, from: string, to: string, leaseMs: number) {
    const r = await this.worlds.updateOne({ _id: worldId, leaseOwner: from }, { $set: { leaseOwner: to, leaseRoom: roomOfOwner(to), leaseUntil: Date.now() + leaseMs } })
    return r.matchedCount === 1
  }

  async loadWorld(worldId: string) {
    const d = await this.worlds.findOne({ _id: worldId })
    if (!d || typeof d.seed !== 'number') return null
    const rec: WorldRecord = {
      seed: d.seed,
      gen: typeof d.gen === 'number' ? d.gen : 1,
      time: d.time ?? 0,
      furnaces: d.furnaces ?? [],
      signs: d.signs ?? [],
      mobs: d.mobs ?? [],
      updatedAt: d.updatedAt ?? 0,
      version: 2,
      publicName: d.publicName,
      creator: d.creator ?? null,
      createdAt: d.createdAt,
      lastActiveAt: d.lastActiveAt,
      inviteCode: d.inviteCode,
      private: !!d.private,
      mode: worldModeOf(d.mode),
      difficulty: worldDifficultyOf(worldModeOf(d.mode), d.difficulty),
      ...(d.oneblock !== undefined && d.oneblock !== null ? { oneblock: d.oneblock } : {})
    }
    return rec
  }

  async saveWorld(worldId: string, owner: string, rec: WorldRecord) {
    const r = await this.worlds.updateOne(
      { _id: worldId, leaseOwner: owner },
      {
        $set: {
          seed: rec.seed,
          gen: rec.gen ?? 1,
          time: rec.time,
          furnaces: rec.furnaces,
          signs: rec.signs ?? [],
          mobs: rec.mobs ?? [],
          updatedAt: rec.updatedAt,
          version: 2,
          publicName: rec.publicName,
          creator: rec.creator ?? null,
          createdAt: rec.createdAt,
          lastActiveAt: rec.lastActiveAt,
          inviteCode: rec.inviteCode,
          private: !!rec.private,
          mode: worldModeOf(rec.mode),
          difficulty: worldDifficultyOf(worldModeOf(rec.mode), rec.difficulty),
          ...(rec.oneblock !== undefined ? { oneblock: rec.oneblock } : {})
        }
      }
    )
    return r.matchedCount === 1
  }

  async loadChunks(worldId: string) {
    const out: ChunkEdits[] = []
    for await (const d of this.chunks.find({ w: worldId })) {
      out.push({ cx: d.x, cz: d.z, packed: new Uint8Array(d.e.buffer) })
    }
    return out
  }

  async saveChunks(worldId: string, owner: string, chunks: ChunkEdits[]) {
    // fenced like saveWorld: only the lease holder writes this world's chunks
    if (!(await this.worlds.findOne({ _id: worldId, leaseOwner: owner }, { projection: { _id: 1 } }))) return false
    const ops: AnyBulkWriteOperation<ChunkDoc>[] = chunks.map(c => {
      const _id = `${worldId}:${c.cx}:${c.cz}`
      if (!c.packed.length) return { deleteOne: { filter: { _id } } }
      const e = new Binary(Buffer.from(c.packed.buffer, c.packed.byteOffset, c.packed.byteLength))
      return { replaceOne: { filter: { _id }, replacement: { _id, w: worldId, x: c.cx, z: c.cz, e }, upsert: true } }
    })
    for (let i = 0; i < ops.length; i += 500) await this.chunks.bulkWrite(ops.slice(i, i + 500), { ordered: false })
    return true
  }

  async loadChests(worldId: string) {
    const out: ChestRecord[] = []
    for await (const d of this.chests.find({ w: worldId })) out.push({ key: d.k, slots: d.s })
    return out
  }

  async saveChests(worldId: string, owner: string, chests: ChestRecord[]) {
    if (!(await this.worlds.findOne({ _id: worldId, leaseOwner: owner }, { projection: { _id: 1 } }))) return false
    const ops: AnyBulkWriteOperation<ChestDoc>[] = chests.map(c => {
      const _id = `${worldId}:${c.key}`
      if (!c.slots) return { deleteOne: { filter: { _id } } }
      return { replaceOne: { filter: { _id }, replacement: { _id, w: worldId, k: c.key, s: c.slots }, upsert: true } }
    })
    for (let i = 0; i < ops.length; i += 500) await this.chests.bulkWrite(ops.slice(i, i + 500), { ordered: false })
    return true
  }

  async createWorldRecord(worldId: string, rec: WorldRecord) {
    try {
      await this.worlds.insertOne({ _id: worldId, ...rec, creator: rec.creator ?? null, private: !!rec.private })
      return true
    } catch (e) {
      if ((e as { code?: number }).code === 11000) return false
      throw e
    }
  }

  async nextWorldId() {
    const d = await this.counters.findOneAndUpdate({ _id: 'world' }, { $inc: { seq: 1 } }, { upsert: true, returnDocument: 'after' })
    return worldIdOf(d?.seq ?? 1)
  }

  async loadPlayer(worldId: string, key: string) {
    const d = await this.players.findOne({ _id: `${worldId}:${key}` })
    if (!d) return null
    const { _id, ...rec } = d
    void _id
    return rec as PlayerRecord
  }

  async savePlayer(worldId: string, key: string, rec: PlayerRecord) {
    // $set keeps the player's own menu details (nickname, pinned), which the room never sends
    await this.players.updateOne({ _id: `${worldId}:${key}` }, { $set: { ...rec, w: worldId, k: key } }, { upsert: true })
  }

  async claimGuest(worldId: string, guestKey: string, accountKey: string) {
    const d = await this.players.findOneAndUpdate(
      { _id: `${worldId}:${guestKey}`, usedBy: { $exists: false } },
      { $set: { usedBy: accountKey } },
      { returnDocument: 'before' }
    )
    if (!d) return null
    const { _id, ...rec } = d
    void _id
    return rec as PlayerRecord
  }

  async setOnline(worldId: string, owner: string, online: number, leftAt?: number) {
    await this.worlds.updateOne(
      { _id: worldId, leaseOwner: owner },
      { $set: { online }, ...(leftAt ? { $push: { leaves: { $each: [leftAt], $slice: -10 } } } : {}) }
    )
  }

  async worldSummaries(ids: string[]) {
    const now = Date.now()
    const out: WorldSummary[] = []
    for await (const d of this.worlds.find({ _id: { $in: ids } }, { projection: SUMMARY_FIELDS })) {
      if (typeof d.seed === 'number') out.push(summaryOf(d, now))
    }
    return out
  }

  async activeWorlds(since: number, limit: number) {
    const now = Date.now()
    const out: WorldSummary[] = []
    const cursor = this.worlds.find({ lastActiveAt: { $gte: since }, seed: { $exists: true } }, { projection: SUMMARY_FIELDS }).sort({ lastActiveAt: -1 }).limit(limit)
    for await (const d of cursor) out.push(summaryOf(d, now))
    return out
  }

  async worldsOfRooms(roomIds: string[]) {
    const now = Date.now()
    const out = new Map<string, WorldSummary>()
    const cursor = this.worlds.find({ leaseRoom: { $in: roomIds }, leaseUntil: { $gt: now } }, { projection: { ...SUMMARY_FIELDS, leaseRoom: 1 } })
    for await (const d of cursor) if (d.leaseRoom && typeof d.seed === 'number') out.set(d.leaseRoom, summaryOf(d, now))
    return out
  }

  async playerWorlds(key: string, limit: number) {
    const out: PlayerWorldEntry[] = []
    for await (const d of this.players.find({ k: key }, { projection: ENTRY_FIELDS }).limit(limit)) out.push(entryOf(d))
    return out
  }

  async setPlayerWorld(worldId: string, key: string, patch: PlayerWorldPatch) {
    const set: Partial<PlayerDoc> = {}
    const unset: Record<string, ''> = {}
    if (patch.nickname !== undefined) {
      if (patch.nickname) set.nickname = patch.nickname
      else unset.nickname = ''
    }
    if (patch.pinned !== undefined) set.pinned = patch.pinned
    const d = await this.players.findOneAndUpdate(
      { _id: `${worldId}:${key}` },
      { ...(Object.keys(set).length ? { $set: set } : {}), ...(Object.keys(unset).length ? { $unset: unset } : {}) },
      { returnDocument: 'after', projection: ENTRY_FIELDS }
    )
    return d ? entryOf({ ...d, w: d.w ?? worldId }) : null
  }

  async queueTouch(worldId: string, key: string, member: boolean, now: number) {
    // one queue at a time: waiting for this world ends waiting for any other
    await this.queue.deleteMany({ k: key, w: { $ne: worldId } })
    const d = await this.queue.findOneAndUpdate(
      { _id: `${worldId}:${key}` },
      { $set: { w: worldId, k: key, member, seen: now }, $setOnInsert: { since: now, offerUntil: 0 } },
      { upsert: true, returnDocument: 'after' }
    )
    return queueEntryOf(d!)
  }

  async queueActive(worldId: string, now: number) {
    await this.queue.deleteMany({ w: worldId, $or: [{ seen: { $lt: now - QUEUE_STALE_MS } }, { offerUntil: { $gt: 0, $lt: now } }] })
    const out: QueueEntry[] = []
    for await (const d of this.queue.find({ w: worldId })) out.push(queueEntryOf(d))
    return out
  }

  async queueOffer(worldId: string, key: string, until: number) {
    await this.queue.updateOne({ _id: `${worldId}:${key}` }, { $set: { offerUntil: until } })
  }

  async queueRemove(worldId: string, key: string) {
    await this.queue.deleteOne({ _id: `${worldId}:${key}` })
  }

  async loadDaily(key: string) {
    const d = await this.accounts.findOne({ _id: key }, { projection: { daily: 1 } })
    return cleanDaily(d?.daily)
  }

  async saveDaily(key: string, rec: DailyRecord) {
    await this.accounts.updateOne({ _id: key }, { $set: { daily: rec } }, { upsert: true })
  }

  async queueCounts(worldIds: string[], now: number) {
    const out = new Map<string, number>()
    const rows = this.queue.aggregate<{ _id: string; n: number }>([
      { $match: { w: { $in: worldIds }, seen: { $gte: now - QUEUE_STALE_MS } } },
      { $group: { _id: '$w', n: { $sum: 1 } } }
    ])
    for await (const r of rows) out.set(r._id, r.n)
    return out
  }

  async playPing(id: string, now: number) {
    await this.presence.updateOne({ _id: id }, { $set: { at: new Date(now) } }, { upsert: true })
  }

  async playersSince(since: number) {
    return this.presence.countDocuments({ at: { $gte: new Date(since) } })
  }

  async playersInWorlds(now: number) {
    const [r] = await this.worlds
      .aggregate<{ n: number }>([{ $match: { leaseUntil: { $gt: now }, online: { $gt: 0 } } }, { $group: { _id: null, n: { $sum: '$online' } } }])
      .toArray()
    return r?.n ?? 0
  }

  async close() {
    await this.client.close()
  }
}
