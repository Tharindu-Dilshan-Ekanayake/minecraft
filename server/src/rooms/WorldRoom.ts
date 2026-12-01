import { Room, type Client, type AuthContext } from 'colyseus'
import { FurnaceState, ItemState, MobState, PlayerState, WorldState } from './schema/WorldState.ts'
import {
  guestPlayer,
  verifyGameToken,
  type VerifiedPlayer
} from '../bloxity/auth.ts'
import { sanitizeEquipped, sanitizeProportions } from '../bloxity/equipped.ts'
import { VoxelWorld, editKey } from '../sim/voxel.ts'
import { GameSession } from '../sim/session.ts'
import { findSpawn } from '../sim/worldgen.ts'
import type { SimPlayer } from '../sim/mobs.ts'
import type { FurnaceData } from '../sim/furnace.ts'

// max edits a single world keeps track of (protects server memory and join size)
const MAX_EDITS = 200_000
// Boxity emote catalogue ids are 24-char hex strings
const EMOTE_ID_RE = /^[a-f0-9]{24}$/i
// simulation step (ms)
const SIM_STEP = 100

type MoveMessage = { x: number; y: number; z: number; ry: number }
type BreakMessage = { x: number; y: number; z: number; tool?: string }
type PlaceMessage = { x: number; y: number; z: number; id: number }
type AvatarMessage = { equipped?: unknown; proportions?: unknown }
type EmoteMessage = { id?: string }
type AttackMessage = { mobId?: number; weapon?: string }
type DropMessage = { stacks?: unknown[] }
type DeadMessage = { dead?: boolean }
type FurnaceMessage = { rid?: number; key?: string; op?: string; slot?: string; stack?: unknown }

/** What the client may send when joining. Nothing here is trusted as an identity. */
export type JoinOptions = {
  /** Legion.SDK.auth.getToken() - verified with Boxity in onAuth */
  token?: string
  /** display name for Boxity guests (display only) */
  guestName?: string
  equipped?: unknown
  proportions?: unknown
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const TOOL_RE = /^[a-z_]{1,32}$/
const KEY_RE = /^-?\d+,-?\d+,-?\d+$/

export class WorldRoom extends Room<{ state: WorldState; auth: VerifiedPlayer }> {
  // ROOM SIZE (players per match). Boxity decides pods/CPU from this; never set seatCap.
  maxClients = 25
  // keep the world alive while the server runs, even if everybody leaves
  autoDispose = false
  // ~20 state patches / second
  patchRate = 50
  maxMessagesPerSecond = 60

  state = new WorldState()
  world!: VoxelWorld
  session!: GameSession
  spawn = { x: 8.5, y: 64, z: 8.5 }
  private simPlayers: SimPlayer[] = []
  private lastHurt = new Map<number, number>()

  /**
   * SERVER IDENTITY: verify the Boxity game token with the platform and use
   * ONLY the returned account id. No token / refused token -> guest with an
   * id the server makes. Client-sent ids are never used as an account.
   */
  static async onAuth(token: string, options: JoinOptions, context: AuthContext) {
    const candidate = token || options?.token
    const verified = await verifyGameToken(candidate)
    // the session id is only known in onJoin; a placeholder keeps the type simple
    const sessionId = (context as { sessionId?: string })?.sessionId || ''
    if (!verified) return guestPlayer(sessionId, options?.guestName)
    const player: VerifiedPlayer = {
      playerId: `legion_${verified.accountId}`,
      accountId: verified.accountId,
      username: verified.username,
      displayName: verified.displayName,
      guest: false,
      carriedFrom: verified.carriedFrom
    }
    return player
  }

  private simPlayer(client: Client): SimPlayer | null {
    const p = this.state.players.get(client.sessionId)
    return p ? { id: client.sessionId, x: p.x, y: p.y, z: p.z, dead: p.dead } : null
  }

  /** tell one client the real block (their optimistic edit was refused) */
  private correct(client: Client, x: number, y: number, z: number) {
    if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(z)) return
    client.send('block', { x, y, z, id: this.world.getBlock(x, y, z) })
  }

  private editAllowed(x: number, y: number, z: number) {
    return this.state.edits.size < MAX_EDITS || this.state.edits.has(editKey(x, y, z))
  }

  messages = {
    move: (client: Client, msg: MoveMessage) => {
      const p = this.state.players.get(client.sessionId)
      if (!p || !msg) return
      if (!isNum(msg.x) || !isNum(msg.y) || !isNum(msg.z) || !isNum(msg.ry)) return
      p.x = msg.x
      p.y = msg.y
      p.z = msg.z
      p.ry = msg.ry
    },

    // a player finished mining a block; the server applies it and spawns the drops
    break: (client: Client, msg: BreakMessage) => {
      const p = this.simPlayer(client)
      if (!p || !msg) return
      const tool = typeof msg.tool === 'string' && TOOL_RE.test(msg.tool) ? msg.tool : null
      if (!this.editAllowed(msg.x, msg.y, msg.z) || this.session.breakBlock(p, msg.x, msg.y, msg.z, tool) < 0) this.correct(client, msg.x, msg.y, msg.z)
    },

    place: (client: Client, msg: PlaceMessage) => {
      const p = this.simPlayer(client)
      if (!p || !msg) return
      if (!this.editAllowed(msg.x, msg.y, msg.z) || !this.session.placeBlock(p, msg.x, msg.y, msg.z, msg.id)) this.correct(client, msg.x, msg.y, msg.z)
    },

    // the player changed their Boxity look (ids only, allowlisted here)
    avatar: (client: Client, msg: AvatarMessage) => {
      const p = this.state.players.get(client.sessionId)
      if (!p || !msg) return
      if ('equipped' in msg) p.equipped = sanitizeEquipped(msg.equipped)
      if ('proportions' in msg) p.proportions = sanitizeProportions(msg.proportions)
    },

    // Boxity emote picker: replicate the catalogue id; '' stops the emote
    emote: (client: Client, msg: EmoteMessage) => {
      const p = this.state.players.get(client.sessionId)
      if (!p || !msg) return
      const id = typeof msg.id === 'string' ? msg.id : ''
      if (id && !EMOTE_ID_RE.test(id)) return
      p.emote = id
      p.emoteAt = id ? Date.now() : 0
    },

    // the player hit a mob; the sim checks reach, the weapon table bounds the damage
    attack: (client: Client, msg: AttackMessage) => {
      const p = this.simPlayer(client)
      if (!p || !msg || !Number.isInteger(msg.mobId)) return
      const weapon = typeof msg.weapon === 'string' && TOOL_RE.test(msg.weapon) ? msg.weapon : null
      this.session.attack(p, msg.mobId as number, weapon)
    },

    // the player died: their inventory becomes item entities where they stood
    drop: (client: Client, msg: DropMessage) => {
      const p = this.simPlayer(client)
      if (!p || !msg || !Array.isArray(msg.stacks)) return
      this.session.dropItems(p, msg.stacks)
    },

    dead: (client: Client, msg: DeadMessage) => {
      const p = this.state.players.get(client.sessionId)
      if (!p || !msg) return
      p.dead = !!msg.dead
    },

    // furnace slot interaction; the reply carries the player's new cursor stack
    furnace: (client: Client, msg: FurnaceMessage) => {
      const p = this.simPlayer(client)
      if (!p || !msg || typeof msg.key !== 'string' || !KEY_RE.test(msg.key)) return
      const op = msg.op === 'click' || msg.op === 'right' || msg.op === 'insert' || msg.op === 'take' ? msg.op : null
      if (!op) return
      const slot = msg.slot === 'input' || msg.slot === 'fuel' || msg.slot === 'output' ? msg.slot : null
      const stack = this.session.furnace(p, msg.key, op, slot, msg.stack ?? null)
      client.send('furnace_reply', { rid: msg.rid ?? 0, stack })
    }
  }

  onCreate() {
    const seed = Math.random()
    this.state.seed = seed
    this.state.time = this.session?.time ?? 0
    // shown in Boxity's "Open Rooms" list on the game page
    this.setMetadata({ modeName: 'Shared world' })

    // the same world every client generates, plus the edits made in this room
    this.world = new VoxelWorld(seed, { generate: true, maxChunks: 1024 })
    this.world.onEdit = (x, y, z, id) => {
      this.state.edits.set(editKey(x, y, z), id)
    }
    this.spawn = findSpawn(seed, 0, 0)

    this.session = new GameSession(this.world, {
      onBlock: (x, y, z, id) => this.broadcast('block', { x, y, z, id }),
      onHurt: (playerId, amount, x, z) => {
        this.clients.find(c => c.sessionId === playerId)?.send('hurt', { amount, x, z })
      },
      onPickup: (playerId, item, count) => {
        this.clients.find(c => c.sessionId === playerId)?.send('pickup', { item, count })
      },
      onExplosion: (x, y, z, blocks) => {
        const flat: number[] = []
        for (const b of blocks) flat.push(b.x, b.y, b.z)
        this.broadcast('explosion', { x, y, z, blocks: flat })
      },
      onArrow: (fx, fy, fz, tx, ty, tz) => this.broadcast('arrow', { fx, fy, fz, tx, ty, tz }),
      onFurnace: (key, data) => this.mirrorFurnace(key, data)
    })
    this.setSimulationInterval(dt => this.tickSim(dt), SIM_STEP)

    console.log(`[world] room ${this.roomId} created, seed ${seed}, spawn ${this.spawn.x},${this.spawn.y},${this.spawn.z}`)
  }

  private mirrorFurnace(key: string, data: FurnaceData | null) {
    if (!data) {
      this.state.furnaces.delete(key)
      return
    }
    let s = this.state.furnaces.get(key)
    if (!s) {
      s = new FurnaceState()
      this.state.furnaces.set(key, s)
    }
    s.inId = data.input?.id ?? ''
    s.inCount = data.input?.count ?? 0
    s.fuelId = data.fuel?.id ?? ''
    s.fuelCount = data.fuel?.count ?? 0
    s.outId = data.output?.id ?? ''
    s.outCount = data.output?.count ?? 0
    s.burn = data.burn
    s.burnMax = data.burnMax
    s.cook = data.cook
  }

  private tickSim(dtMs: number) {
    if (this.clients.length === 0) return
    const dt = Math.min(dtMs, 250) / 1000
    this.simPlayers.length = 0
    this.state.players.forEach((p, id) => {
      this.simPlayers.push({ id, x: p.x, y: p.y, z: p.z, dead: p.dead })
    })
    this.session.tick(dt, this.simPlayers)
    this.state.time = this.session.time

    // mirror the sim into the schema (adds / updates / removals)
    const now = Date.now()
    const sim = this.session.sim
    const mobs = this.state.mobs
    for (const m of sim.mobs.values()) {
      const key = String(m.id)
      let s = mobs.get(key)
      if (!s) {
        s = new MobState()
        s.type = m.type
        s.hurtAt = 0
        mobs.set(key, s)
      }
      s.x = m.x
      s.y = m.y
      s.z = m.z
      s.ry = m.ry
      s.health = m.health
      s.fuse = m.fuse
      s.burning = m.burning
      if (this.lastHurt.get(m.id) !== m.hurtAt) {
        this.lastHurt.set(m.id, m.hurtAt)
        if (m.hurtAt > 0) s.hurtAt = now
      }
    }
    mobs.forEach((_, key) => {
      if (!sim.mobs.has(Number(key))) {
        mobs.delete(key)
        this.lastHurt.delete(Number(key))
      }
    })

    const items = this.state.items
    for (const it of sim.items.values()) {
      const key = String(it.id)
      let s = items.get(key)
      if (!s) {
        s = new ItemState()
        s.item = it.item
        s.count = it.count
        items.set(key, s)
      }
      s.x = it.x
      s.y = it.y
      s.z = it.z
    }
    items.forEach((_, key) => {
      if (!sim.items.has(Number(key))) items.delete(key)
    })
  }

  onJoin(client: Client, options: JoinOptions) {
    // identity from onAuth; guests get the real session id now
    const auth: VerifiedPlayer = client.auth?.playerId
      ? client.auth
      : guestPlayer(client.sessionId, options?.guestName)
    if (auth.guest) auth.playerId = `guest_${client.sessionId}`

    const p = new PlayerState()
    p.x = this.spawn.x
    p.y = this.spawn.y + 1.62
    p.z = this.spawn.z
    p.ry = 0
    p.playerId = auth.playerId
    p.username = auth.username
    p.displayName = auth.displayName
    p.equipped = sanitizeEquipped(options?.equipped)
    p.proportions = sanitizeProportions(options?.proportions)
    p.emote = ''
    p.emoteAt = 0
    p.dead = false
    this.state.players.set(client.sessionId, p)
    console.log(`[world] ${client.sessionId} joined as ${auth.playerId} (${this.clients.length})`)
  }

  onLeave(client: Client) {
    this.state.players.delete(client.sessionId)
    console.log(`[world] ${client.sessionId} left (${this.clients.length})`)
  }
}
