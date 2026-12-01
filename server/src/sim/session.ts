/**
 * One game world's rules: block breaking / placing (with drops), furnaces,
 * mobs, item entities and the day cycle. The Colyseus room runs it for
 * multiplayer; the browser runs the same class for single player.
 */
import {
  B,
  BLOCK_DEFS,
  REPLACEABLE,
  SOLID,
  blockDrops,
  furnaceVariant,
  isFurnace,
  isLitFurnace
} from './blocks.ts'
import { HEIGHT } from './constants.ts'
import { FurnaceStore, sanitizeStack, type FurnaceData, type FurnaceSlot, type Stack } from './furnace.ts'
import { MobSim, weaponDamage, type SimPlayer, type SimWorld } from './mobs.ts'
import { START_TIME, isDaytime } from './time.ts'
import { editKey, parseEditKey } from './voxel.ts'

export type SessionWorld = SimWorld & {
  setBlock(x: number, y: number, z: number, id: number): void
}

export type SessionEvents = {
  /** a block changed (multiplayer: broadcast it) */
  onBlock(x: number, y: number, z: number, id: number): void
  onHurt(playerId: string, amount: number, x: number, z: number): void
  onPickup(playerId: string, item: string, count: number): void
  onExplosion(x: number, y: number, z: number, blocks: { x: number; y: number; z: number; type: number }[]): void
  onArrow(fx: number, fy: number, fz: number, tx: number, ty: number, tz: number): void
  onFurnace(key: string, data: FurnaceData | null): void
}

/** blocks a client may place directly */
const PLACEABLE = new Uint8Array(256)
for (const d of BLOCK_DEFS) if (d && (d.item || (isFurnace(d.id) && !isLitFurnace(d.id)))) PLACEABLE[d.id] = 1

/** max distance from the player's eye to a block centre they edit (reach + latency) */
const MAX_REACH = 7

/** what a removed block becomes: water flows into it from the sides or above */
export const removalResult = (w: { getBlock(x: number, y: number, z: number): number }, x: number, y: number, z: number) => {
  if (w.getBlock(x, y + 1, z) === B.water) return B.water
  if (w.getBlock(x + 1, y, z) === B.water || w.getBlock(x - 1, y, z) === B.water) return B.water
  if (w.getBlock(x, y, z + 1) === B.water || w.getBlock(x, y, z - 1) === B.water) return B.water
  return B.air
}

export class GameSession {
  constructor(world: SessionWorld, events: SessionEvents, random: () => number = Math.random) {
    this.world = world
    this.events = events
    this.random = random
    this.sim = new MobSim(world, {
      onHurt: (p, a, x, z) => events.onHurt(p, a, x, z),
      onExplosion: (x, y, z, blocks) => {
        for (const b of blocks) {
          this.setBlock(b.x, b.y, b.z, B.air, true)
          // about a third of the blocks drop (no tool: stone etc. drop nothing)
          if (this.random() < 0.33) this.sim.spawnItems(b.x + 0.5, b.y + 0.3, b.z + 0.5, blockDrops(b.type, null, this.random), 0.5)
          if (isFurnace(b.type)) this.dropFurnace(b.x, b.y, b.z)
        }
        events.onExplosion(x, y, z, blocks)
      },
      onPickup: (p, item, n) => events.onPickup(p, item, n),
      onArrow: (fx, fy, fz, tx, ty, tz) => events.onArrow(fx, fy, fz, tx, ty, tz)
    })
    this.furnaces.onChange = (key, data) => events.onFurnace(key, data)
    this.furnaces.onLit = (key, lit) => {
      const [x, y, z] = parseEditKey(key)
      const id = this.world.getBlock(x, y, z)
      if (isFurnace(id)) this.setBlock(x, y, z, furnaceVariant(id, lit))
    }
  }

  world: SessionWorld
  events: SessionEvents
  random: () => number
  sim: MobSim
  furnaces = new FurnaceStore()
  /** world time in seconds (0 = first sunrise) */
  time = START_TIME

  tick(dt: number, players: SimPlayer[]) {
    this.time += dt
    this.sim.tick(dt, players, isDaytime(this.time))
    this.furnaces.tick(dt)
  }

  private setBlock(x: number, y: number, z: number, id: number, silent = false) {
    this.world.setBlock(x, y, z, id)
    if (!silent) this.events.onBlock(x, y, z, id)
  }

  private inReach(p: SimPlayer, x: number, y: number, z: number) {
    const dx = p.x - (x + 0.5)
    const dy = p.y - (y + 0.5)
    const dz = p.z - (z + 0.5)
    return !p.dead && dx * dx + dy * dy + dz * dz <= MAX_REACH * MAX_REACH
  }

  private dropFurnace(x: number, y: number, z: number) {
    const stacks = this.furnaces.remove(editKey(x, y, z))
    if (stacks.length) this.sim.spawnItems(x + 0.5, y + 0.5, z + 0.5, stacks, 0.5)
  }

  /** A player finished mining (x, y, z) with `tool` in hand. Returns the new block id or -1 if refused. */
  breakBlock(p: SimPlayer, x: number, y: number, z: number, tool: string | null) {
    if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(z) || y < 0 || y >= HEIGHT) return -1
    if (!this.inReach(p, x, y, z)) return -1
    const id = this.world.getBlock(x, y, z)
    const def = BLOCK_DEFS[id]
    if (!def || def.hardness < 0 || id === B.air || def.liquid) return -1
    const result = removalResult(this.world, x, y, z)
    this.setBlock(x, y, z, result)
    const drops = blockDrops(id, tool, this.random)
    if (drops.length) this.sim.spawnItems(x + 0.5, y + 0.25, z + 0.5, drops, 0.25)
    if (isFurnace(id)) this.dropFurnace(x, y, z)
    // a torch with its support gone pops off
    if (this.world.getBlock(x, y + 1, z) === B.torch && !SOLID[result]) {
      this.setBlock(x, y + 1, z, B.air)
      this.sim.spawnItems(x + 0.5, y + 1.2, z + 0.5, [{ id: 'torch', count: 1 }], 0.25)
    }
    return result
  }

  /** A player places block `id` at (x, y, z). Returns true when accepted. */
  placeBlock(p: SimPlayer, x: number, y: number, z: number, id: number) {
    if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(z) || y < 0 || y >= HEIGHT) return false
    if (!Number.isInteger(id) || !PLACEABLE[id]) return false
    if (!this.inReach(p, x, y, z)) return false
    if (!REPLACEABLE[this.world.getBlock(x, y, z)]) return false
    if (id === B.torch && !SOLID[this.world.getBlock(x, y - 1, z)]) return false
    this.setBlock(x, y, z, id)
    if (isFurnace(id)) this.furnaces.ensure(editKey(x, y, z))
    return true
  }

  attack(p: SimPlayer, mobId: number, weapon: string | null) {
    return this.sim.attack(p, mobId, weaponDamage(weapon))
  }

  /** a dead player's inventory falls where they stood */
  dropItems(p: SimPlayer, stacks: unknown[]) {
    const clean = stacks.map(sanitizeStack).filter((s): s is Stack => !!s).slice(0, 36)
    this.sim.spawnItems(p.x, p.y - 1.2, p.z, clean, 1.5)
  }

  /** furnace slot interaction; returns the player's new cursor / leftover stack */
  furnace(p: SimPlayer, key: string, op: 'click' | 'right' | 'insert' | 'take', slot: FurnaceSlot | null, stack: unknown): Stack | null {
    const s = sanitizeStack(stack)
    const [x, y, z] = parseEditKey(key)
    if (!isFurnace(this.world.getBlock(x, y, z)) || !this.inReach(p, x, y, z)) return s
    if (op === 'insert') return s ? this.furnaces.insert(key, s) : null
    if (!slot || (slot !== 'input' && slot !== 'fuel' && slot !== 'output')) return s
    if (op === 'take') return this.furnaces.takeAll(key, slot)
    return this.furnaces.click(key, slot, s, op === 'right')
  }
}

