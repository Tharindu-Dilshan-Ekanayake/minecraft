/**
 * The playable world around the local player: routes block, combat and
 * furnace actions either to the server (multiplayer) or to a local
 * GameSession running the same rules (single player), and draws mobs and
 * dropped items.
 */
import * as THREE from 'three'
import MobRenderer from '../mobs'
import VoxelTerrain from '../voxel'
import Control from '../control'
import Network from '../network'
import { GameSession, removalResult, type SessionWorld } from '../../../server/src/sim/session.ts'
import type { SimPlayer } from '../../../server/src/sim/mobs.ts'
import type { FurnaceData, FurnaceSlot, Stack } from '../../../server/src/sim/furnace.ts'
import { B } from '../../../server/src/sim/blocks.ts'
import { getItem, type ItemStack } from '../items'

const LOCAL_ID = 'local'
const SIM_STEP = 0.1

export type FurnaceView = {
  input: Stack | null
  fuel: Stack | null
  output: Stack | null
  burn: number
  burnMax: number
  cook: number
}

export type SaveData = { time: number; furnaces: unknown }

export default class GameWorld {
  constructor(scene: THREE.Scene, camera: THREE.PerspectiveCamera, terrain: VoxelTerrain, control: Control, network: Network) {
    this.camera = camera
    this.terrain = terrain
    this.control = control
    this.network = network
    this.renderer = new MobRenderer(scene)
    this.hurtNetwork = m => Date.now() - m.hurtAt < 300
    this.hurtLocal = m => !!this.session && this.session.sim.time - m.hurtAt < 0.3

    // the single player session reads and writes the terrain mirror directly
    this.adapter = {
      getBlock: (x, y, z) => terrain.getBlock(x, y, z),
      setBlock: (x, y, z, id) => terrain.setBlock(x, y, z, id),
      isSolid: (x, y, z) => terrain.world.isSolid(x, y, z),
      groundY: (x, z, fromY) => terrain.world.groundY(x, z, fromY),
      topY: (x, z) => terrain.world.topY(x, z),
      skyExposed: (x, y, z) => terrain.world.skyExposed(x, y, z)
    }

    // server events (multiplayer)
    network.onBlock = (x, y, z, id) => terrain.setBlock(x, y, z, id)
    network.onHurt = amount => control.survival.damage(amount)
    network.onExplosion = (_x, _y, _z, blocks) => {
      for (let i = 0; i < blocks.length; i += 3) terrain.setBlock(blocks[i], blocks[i + 1], blocks[i + 2], B.air)
      control.audio.playSound('stone')
    }
    network.onPickup = (item, count) => {
      const left = control.inventory.add(item, count)
      if (left > 0) network.sendDrop([{ id: item, count: left }])
    }
    network.onArrow = (fx, fy, fz, tx, ty, tz) => this.renderer.arrow(fx, fy, fz, tx, ty, tz)

    // attacks: mob under the crosshair within reach
    control.onAttack = (raycaster, maxDistance) => {
      const id = this.renderer.pick(raycaster, maxDistance)
      if (!id) return false
      this.attack(id)
      return true
    }
    control.onBreak = (x, y, z, _id, tool) => this.breakBlock(x, y, z, tool)
    control.onPlace = (x, y, z, id) => this.placeBlock(x, y, z, id)
  }

  camera: THREE.PerspectiveCamera
  terrain: VoxelTerrain
  control: Control
  network: Network
  renderer: MobRenderer
  session: GameSession | null = null
  /** single player pause menu: the session stops */
  paused = false
  private adapter: SessionWorld
  private accumulator = 0
  private localPlayer: SimPlayer = { id: LOCAL_ID, x: 0, y: 0, z: 0, dead: false }
  private hurtNetwork: (m: { hurtAt: number }) => boolean
  private hurtLocal: (m: { hurtAt: number }) => boolean

  get online() {
    return this.network.connected
  }

  /** world seconds (day / night) */
  get time() {
    if (this.online) return this.network.worldTime
    return this.session?.time ?? 0
  }

  // ------------------------------------------------------------ lifecycle

  /** single player: run the rules locally */
  startLocal(saved?: Partial<SaveData>) {
    this.stop()
    const c = this.control
    this.session = new GameSession(this.adapter, {
      onBlock: () => {},
      onHurt: (_p, amount) => c.survival.damage(amount),
      onPickup: (_p, item, count) => this.pickup(item, count),
      onExplosion: () => c.audio.playSound('stone'),
      onArrow: (fx, fy, fz, tx, ty, tz) => this.renderer.arrow(fx, fy, fz, tx, ty, tz),
      onFurnace: () => {}
    })
    if (saved?.time) this.session.time = saved.time
    if (saved?.furnaces) this.session.furnaces.load(saved.furnaces)
    this.accumulator = 0
    this.paused = false
  }

  stop() {
    this.session = null
    this.renderer.clear()
    this.paused = false
  }

  /** what single player saves besides blocks, position and inventory */
  saveData(): SaveData {
    return { time: this.session?.time ?? 0, furnaces: this.session?.furnaces.toJSON() ?? [] }
  }

  // ------------------------------------------------------------ actions

  private syncLocalPlayer() {
    const p = this.camera.position
    this.localPlayer.x = p.x
    this.localPlayer.y = p.y
    this.localPlayer.z = p.z
  }

  breakBlock(x: number, y: number, z: number, tool: string | null) {
    if (this.online) {
      // apply at once; the server echoes the final block (or corrects us)
      this.terrain.setBlock(x, y, z, removalResult(this.terrain, x, y, z))
      this.network.sendBreak(x, y, z, tool)
      return
    }
    if (!this.session) return
    this.syncLocalPlayer()
    this.session.breakBlock(this.localPlayer, x, y, z, tool)
  }

  placeBlock(x: number, y: number, z: number, id: number) {
    if (this.online) {
      this.terrain.setBlock(x, y, z, id)
      this.network.sendPlace(x, y, z, id)
      return
    }
    if (!this.session) return
    this.syncLocalPlayer()
    this.session.placeBlock(this.localPlayer, x, y, z, id)
  }

  attack(mobId: string) {
    const weapon = this.control.inventory.held?.id ?? null
    if (this.online) this.network.sendAttack(Number(mobId), weapon ?? '')
    else if (this.session) {
      this.syncLocalPlayer()
      this.session.attack(this.localPlayer, Number(mobId), weapon)
    }
    const def = getItem(weapon)
    if (def?.tool) this.control.inventory.damageHeld(def.tool.type === 'sword' ? 1 : 2)
  }

  /** a dead player's inventory becomes item entities where they died */
  dropAll(stacks: ItemStack[]) {
    const list = stacks.filter(s => s && s.count > 0).map(s => ({ id: s.id, count: s.count }))
    if (list.length === 0) return
    if (this.online) this.network.sendDrop(list)
    else if (this.session) {
      this.syncLocalPlayer()
      this.session.dropItems(this.localPlayer, list)
    }
  }

  setDead(dead: boolean) {
    this.localPlayer.dead = dead
    if (this.online) this.network.sendDead(dead)
  }

  private pickup(item: string, count: number) {
    const left = this.control.inventory.add(item, count)
    if (left > 0 && this.session) {
      const p = this.camera.position
      this.session.sim.spawnItems(p.x, p.y - 1.2, p.z, [{ id: item, count: left }], 3)
    }
  }

  // ------------------------------------------------------------ furnaces

  getFurnace(key: string): FurnaceView | null {
    if (this.online) {
      const f = this.network.room?.state.furnaces?.get(key)
      if (!f) return null
      return {
        input: f.inId ? { id: f.inId, count: f.inCount } : null,
        fuel: f.fuelId ? { id: f.fuelId, count: f.fuelCount } : null,
        output: f.outId ? { id: f.outId, count: f.outCount } : null,
        burn: f.burn,
        burnMax: f.burnMax,
        cook: f.cook
      }
    }
    const d: FurnaceData | null = this.session?.furnaces.get(key) ?? null
    return d
  }

  /** furnace slot action with the cursor / a stack; resolves with the new cursor or leftover */
  furnace(key: string, op: 'click' | 'right' | 'insert' | 'take', slot: FurnaceSlot | null, stack: Stack | null): Promise<Stack | null> {
    if (this.online) return this.network.sendFurnace(key, op, slot, stack)
    if (!this.session) return Promise.resolve(stack)
    this.syncLocalPlayer()
    return Promise.resolve(this.session.furnace(this.localPlayer, key, op, slot, stack))
  }

  // ------------------------------------------------------------ frame

  update(delta: number) {
    const room = this.network.room
    if (room) {
      this.renderer.hurtRecent = this.hurtNetwork
      this.renderer.update(room.state.mobs ?? null, room.state.items ?? null, delta)
      return
    }
    if (!this.session) {
      this.renderer.update(null, null, delta)
      return
    }
    if (!this.paused && this.control.active) {
      this.syncLocalPlayer()
      this.accumulator = Math.min(this.accumulator + delta, 0.5)
      while (this.accumulator >= SIM_STEP) {
        this.accumulator -= SIM_STEP
        this.session.tick(SIM_STEP, [this.localPlayer])
      }
    }
    this.renderer.hurtRecent = this.hurtLocal
    this.renderer.update(this.session.sim.mobs, this.session.sim.items, delta)
  }
}
