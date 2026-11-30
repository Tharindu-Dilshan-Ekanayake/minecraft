import { Room, type Client } from 'colyseus'
import { PlayerState, WorldState } from './schema/WorldState.ts'

// keep in sync with client BlockType enum
const BLOCK_TYPE_COUNT = 12
const BEDROCK = 11
const MIN_Y = 0
const MAX_Y = 256
// max blocks a single world keeps track of (protects server memory)
const MAX_EDITS = 200_000
// how far (in blocks) a player may edit from their reported position
const MAX_REACH = 12

type MoveMessage = { x: number; y: number; z: number; ry: number }
type BlockMessage = {
  action: 'place' | 'remove'
  x: number
  y: number
  z: number
  type: number
}

const isInt = (v: unknown): v is number => Number.isInteger(v)
const isNum = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v)

export class WorldRoom extends Room<{ state: WorldState }> {
  maxClients = 16
  // keep the world alive while the server runs, even if everybody leaves
  autoDispose = false
  // ~20 state patches / second
  patchRate = 50
  maxMessagesPerSecond = 60

  state = new WorldState()

  messages = {
    move: (client: Client, msg: MoveMessage) => {
      const p = this.state.players.get(client.sessionId)
      if (!p || !msg) return
      if (!isNum(msg.x) || !isNum(msg.y) || !isNum(msg.z) || !isNum(msg.ry))
        return
      p.x = msg.x
      p.y = msg.y
      p.z = msg.z
      p.ry = msg.ry
    },

    block: (client: Client, msg: BlockMessage) => {
      if (!msg) return
      const { action, x, y, z, type } = msg
      if (action !== 'place' && action !== 'remove') return
      if (!isInt(x) || !isInt(y) || !isInt(z) || !isInt(type)) return
      if (type < 0 || type >= BLOCK_TYPE_COUNT) return
      if (y < MIN_Y || y > MAX_Y) return

      // basic reach check against the player's last known position
      const p = this.state.players.get(client.sessionId)
      if (
        !p ||
        Math.abs(p.x - x) > MAX_REACH ||
        Math.abs(p.y - y) > MAX_REACH ||
        Math.abs(p.z - z) > MAX_REACH
      )
        return

      const key = `${x},${y},${z}`

      if (action === 'place') {
        if (type === BEDROCK) return
        if (this.state.placed.has(key)) return
        if (this.state.placed.size + this.state.removed.size >= MAX_EDITS)
          return
        this.state.placed.set(key, type)
      } else {
        if (type === BEDROCK) return
        if (this.state.placed.has(key)) {
          // removing a block someone placed
          this.state.placed.delete(key)
        } else {
          // removing a generated block
          if (this.state.removed.has(key)) return
          if (this.state.placed.size + this.state.removed.size >= MAX_EDITS)
            return
          this.state.removed.set(key, type)
        }
      }

      // tell everyone else; the sender already applied it locally
      this.broadcast('block', { action, x, y, z, type }, { except: client })
    }
  }

  onCreate() {
    const seed = Math.random()
    this.state.seed = seed
    // same derivation the client Noise class uses by default
    this.state.stoneSeed = seed * 0.4
    this.state.coalSeed = seed * 0.5
    this.state.treeSeed = seed * 0.7
    this.state.leafSeed = seed * 0.8
    console.log(`[world] room ${this.roomId} created, seed ${seed}`)
  }

  onJoin(client: Client) {
    const p = new PlayerState()
    p.x = 8
    p.y = 40
    p.z = 8
    p.ry = 0
    this.state.players.set(client.sessionId, p)
    console.log(`[world] ${client.sessionId} joined (${this.clients.length})`)
  }

  onLeave(client: Client) {
    this.state.players.delete(client.sessionId)
    console.log(`[world] ${client.sessionId} left (${this.clients.length})`)
  }
}
