/**
 * The playable world around the local player: routes block, combat,
 * inventory and furnace actions either to the server (multiplayer) or to a
 * local GameSession running the same rules (single player), and draws mobs
 * and dropped items.
 *
 * Multiplayer inventory: the server owns it. Every change is applied here at
 * once (prediction) and sent with a sequence number; the server answers with
 * its inventory and the last number it applied, and any newer predictions
 * are replayed on top. The result always converges to the server's state.
 */
import * as THREE from 'three'
import MobRenderer from '../mobs'
import VoxelTerrain from '../voxel'
import Control from '../control'
import Network from '../network'
import { GameSession, removalResult, type SessionWorld } from '../../../server/src/sim/session.ts'
import { KNOB_DEFAULTS, type KnobValues } from '../../../server/src/sim/knobs.ts'
import { FLAG_BABY, FLAG_SHEARED, FLAG_TAMED, MOB_DEFS, mobFlags, mobVariant, type RaidInfo, type SimPlayer } from '../../../server/src/sim/mobs.ts'
import type { TradeView } from '../../../server/src/sim/session.ts'
import type { FurnaceData, FurnaceSlot, Stack } from '../../../server/src/sim/furnace.ts'
import { B, LIGHT_EMIT, SOLID } from '../../../server/src/sim/blocks.ts'
import { FOOD } from '../../../server/src/sim/items.ts'
import { countShelves } from '../../../server/src/sim/enchant.ts'
import { XP_ORB } from '../../../server/src/sim/xp.ts'
import { ITEM_REGISTRY } from '../../../server/src/sim/content/index.ts'
import { alembicAccepts, isAlembic } from '../../../server/src/sim/brewing.ts'
import { VoxelWorld, editKey } from '../../../server/src/sim/voxel.ts'
import { GEN_VOID } from '../../../server/src/sim/worldgen.ts'
import { isIsleCell, isleStand, type IslandView, type IsleNews } from '../../../server/src/sim/oneblock.ts'
import LocalEffects from '../effects'
import SignText from '../voxel/signText'
import { packSign, unpackSign } from '../../../server/src/sim/signs.ts'
import Inventory, { applyInvOp, consumeForPlace, eatHeld, wearForAttack, wearForBreak, type InvOp, type Slots } from '../inventory'
import { cleanSlots } from '../../../server/src/sim/chests.ts'
import type { ChestView, SleepCheck } from '../../../server/src/sim/session.ts'
import { STRIP, bedPartner, isBed, isBedHead, useAction, bucketUse, POTTED, POT_PLANT } from '../../../server/src/sim/blocks.ts'
import { swapHeld, pickItemFor, HOTBAR_SIZE } from '../inventory'
import { rewardOf } from '../../../server/src/sim/daily.ts'
import { cleanSkyClock, skyGo, skyIsNight, skyPlain, skyTimeOf } from '../../../server/src/sim/skyclock.ts'
import type { ItemStack } from '../../../server/src/sim/inventory.ts'
import type { Job } from '../../../server/src/sim/jobs.ts'

const LOCAL_ID = 'local'
// scratch
const lookDir = new THREE.Vector3()
const tmpV = new THREE.Vector3()
const SIM_STEP = 0.1
const STATS_EVERY = 5
/** how near (blocks, level) a trader must be for the Trade button; the server allows 5 from the eyes */
const TRADE_REACH = 4

export type FurnaceView = {
  input: Stack | null
  fuel: Stack | null
  output: Stack | null
  burn: number
  burnMax: number
  cook: number
}

export type SaveData = { time: number; sky?: unknown; furnaces: unknown; chests?: unknown; mobs?: unknown; signs?: unknown; oneblock?: unknown; job?: unknown }
export type FurnaceOp = 'click' | 'right' | 'insert' | 'take'

export default class GameWorld {
  constructor(scene: THREE.Scene, camera: THREE.PerspectiveCamera, terrain: VoxelTerrain, control: Control, network: Network) {
    this.camera = camera
    this.terrain = terrain
    this.control = control
    this.network = network
    this.renderer = new MobRenderer(scene, camera)
    this.renderer.openSky = (x, y, z) => terrain.world.topY(Math.floor(x), Math.floor(z)) < y
    this.renderer.underRock = (x, y, z) => Math.min(1, Math.max(0, (terrain.world.topY(Math.floor(x), Math.floor(z)) - y - 3) / 10))
    // a mob in a cave: the light of the brightest lamp within 4 blocks (torches, lanterns, lava...), less the way to it
    this.renderer.lampAt = (x, y, z) => {
      const fx = Math.floor(x)
      const fy = Math.floor(y)
      const fz = Math.floor(z)
      let best = 0
      for (let dy = -4; dy <= 4; dy++)
        for (let dz = -4; dz <= 4; dz++)
          for (let dx = -4; dx <= 4; dx++) {
            const e = LIGHT_EMIT[terrain.getBlock(fx + dx, fy + dy, fz + dz)]
            if (e) best = Math.max(best, e - Math.abs(dx) - Math.abs(dy) - Math.abs(dz))
          }
      return best
    }
    this.signs = new SignText(scene, (x, y, z) => terrain.getBlock(x, y, z), this.renderer.openSky)
    // items picked up (multiplayer: the server says so) pop
    network.onPickup = item => this.pickupSound(item)
    // content phase 9: status effects at work on the local player
    this.effects = new LocalEffects(control.inventory, control.survival, () => this.time, () => control.inWater)
    control.now = () => this.time
    network.onTravel = (x, y, z) => this.travel(x, y, z)
    network.onFireball = (fx, fy, fz, tx, ty, tz, t, big) => this.renderer.fireball(fx, fy, fz, tx, ty, tz, t, big)
    network.onSplash = (fx, fy, fz, tx, ty, tz, t, color) => this.renderer.potion(fx, fy, fz, tx, ty, tz, t, color)
    network.onInstant = (effect, amount) => this.effects.instant(effect, amount)
    network.onTrades = view => this.onTrades?.(view)
    network.onJob = job => this.setJob(job)
    network.onStar = (kind, x, y, z, who) => this.onStar?.(kind, x, y, z, who)
    network.onSpell = (k, x, y, z) => this.onSpell?.(k, x, y, z)
    network.onFeat = (kind, what) => this.onFeat?.(kind, what)
    network.onIsland = (view, news) => this.isleUpdate(view, news)
    network.onRaid = info => this.onRaid?.(info)
    network.onRide = mobId => this.ride(mobId)
    network.onBoss = info => this.onBoss?.(info)
    network.onCartOpen = (key, size, slots) => {
      this.chest = { key, slots: cleanSlots(slots, 54) }
      this.onCartOpen?.(size)
    }
    // content phase 11: carts onto rails, riding them
    control.onPlaceCart = (x, y, z) => this.placeCart(x, y, z)
    control.onRidePush = push => this.ridePush(push)
    control.onDismount = () => {
      if (this.riding !== null) this.useMob(String(this.riding), 27, 0, 0)
    }
    this.hurtNetwork = m => Date.now() - m.hurtAt < 300
    this.hurtLocal = m => !!this.session && this.session.sim.time - m.hurtAt < 0.3

    // the single player session reads and writes the terrain mirror directly
    this.adapter = {
      getBlock: (x, y, z) => terrain.getBlock(x, y, z),
      setBlock: (x, y, z, id) => terrain.setBlock(x, y, z, id),
      isSolid: (x, y, z) => terrain.world.isSolid(x, y, z),
      groundY: (x, z, fromY) => terrain.world.groundY(x, z, fromY),
      topY: (x, z) => terrain.world.topY(x, z),
      skyExposed: (x, y, z) => terrain.world.skyExposed(x, y, z),
      // an Ember Gate's far side: generated here on demand, with this world's edits
      probe: (x, y, z) => this.probeWorld().getBlock(x, y, z),
      editAt: (x, y, z) => terrain.world.editAt(x, y, z),
      isLoaded: (x, z) => terrain.world.isLoaded(x, z),
      // biomes for spawning, structure chests
      get seed() {
        return terrain.world.seed
      },
      get genVersion() {
        return terrain.world.genVersion
      }
    }

    // server events (multiplayer)
    // (the answer to the player's own use of a block - a door, a lever - shows first: urgent)
    network.onBlock = (x, y, z, id) => terrain.setBlock(x, y, z, id, this.awaited(x, y, z))
    // the world streams per chunk: edits first, then the chunk (see Terrain remote mode)
    terrain.requestEdits = flat => network.requestChunks(flat)
    network.onChunkEdits = buf => terrain.receiveEdits(buf)
    // reconnected (maybe to another room), edits may have changed meanwhile. The same world: the land stays
    // on screen and only what changed comes in (resync); restarting the land here left the player standing
    // in an empty sky for seconds after every drop. Another world: streamed from the start
    network.onReattach = (seed, gen) => {
      if (!terrain.active) return
      if (seed === terrain.seed && gen === terrain.genVersion) terrain.resync()
      else terrain.newWorld(seed, [], true, gen)
    }
    network.onHurt = (amount, x, z, blocked, tap) => this.hitLocal(amount, x, z, blocked, tap)
    network.onExplosion = (_x, _y, _z, blocks) => {
      for (let i = 0; i < blocks.length; i += 3) terrain.setBlock(blocks[i], blocks[i + 1], blocks[i + 2], B.air)
      control.audio.playSound('stone')
    }
    network.onArrow = (fx, fy, fz, tx, ty, tz, t) => this.renderer.arrow(fx, fy, fz, tx, ty, tz, t)
    this.renderer.onArrowLand = (x, y, z) => {
      const p = this.camera.position
      if ((x - p.x) ** 2 + (y - p.y) ** 2 + (z - p.z) ** 2 < 24 * 24) control.audio.playEffect('thunk')
    }
    network.onAttach = () => {
      this.seq = 0
      this.pending = []
    }
    network.onInvState = (seq, snap, chest) => {
      const inv = this.inventory
      inv.loadSnapshot(snap)
      // the server's copy of the open chest, then our newer actions on top of both
      if (chest && this.chest && chest.key === this.chest.key) {
        if (chest.slots) this.chest.slots = cleanSlots(chest.slots, 54)
        else this.chest = null
      }
      this.pending = this.pending.filter(p => p.seq > seq)
      for (const p of this.pending) p.apply(inv)
      inv.changed()
    }
    // another player changed the chest we have open, or it is gone
    network.onChest = (key, slots) => {
      if (!this.chest || this.chest.key !== key) return
      if (slots) this.chest.slots = cleanSlots(slots, 54)
      else this.chest = null
      this.inventory.changed()
    }
    // beds: the server's answer, how many sleep, and morning
    network.onSleepResult = check => this.onSleep?.(check)
    network.onSleepers = (n, total) => this.onSleepers?.(n, total)
    network.onMorning = () => this.onMorning?.()

    // attacks: mob under the crosshair within reach (multiplayer: or another player, whichever is nearer;
    // Creative blows land but hurt nobody; a Peaceful world has none, nor One Block: islands, no fights)
    control.onAttack = (raycaster, maxDistance, crit, assist) => {
      // touch: a monster close to the crosshair counts as aimed at (aiming by dragging is hard)
      const id = this.renderer.pick(raycaster, maxDistance) ?? (assist ? this.assistTarget(raycaster.ray, maxDistance) : null)
      const rp = this.network.remotePlayers
      // (touch: another player close to the crosshair counts too, as monsters do)
      const pvp = this.online && !this.peaceful && this.terrain.genVersion !== GEN_VOID
      const player = pvp ? rp.pick(raycaster.ray, maxDistance) ?? (assist ? rp.pickNear(raycaster.ray, maxDistance, this.solidAt) : null) : null
      if (player) {
        const m = id ? this.renderer.smoothed.get(id) : undefined
        const mobD = m ? raycaster.ray.origin.distanceTo(tmpV.set(m.x, m.y + 0.8, m.z)) : Infinity
        if (rp.pickedDistance <= mobD) {
          this.predict(inv => wearForAttack(inv), seq => this.network.sendAttackPlayer(seq, player, crit))
          // they flash red at once (whatever was in our hand: a fist, a block, a tool, a sword)
          rp.struck(player)
          const s = rp.tracked.get(player)
          if (s) {
            this.onHitMob?.(s.x, s.y - 0.6, s.z, crit)
            if (assist) control.faceToward(s.x, s.y - 0.5, s.z)
          }
          return true
        }
      }
      if (!id) return false
      this.attack(id, crit)
      const m = this.renderer.smoothed.get(id)
      if (m) {
        // if this blow kills it, it falls over (the snapshot with the hit often never comes)
        m.hurtAt = performance.now()
        this.onHitMob?.(m.x, m.y, m.z, crit)
        if (assist) control.faceToward(m.x, m.y + (MOB_DEFS[m.type as keyof typeof MOB_DEFS]?.height ?? 1.6) * 0.6, m.z)
      }
      return true
    }
    // right-click on a mob: feed, tame, shear, sit
    control.onUseMob = (raycaster, maxDistance) => {
      const id = this.renderer.pick(raycaster, maxDistance)
      if (!id) return false
      const m = this.mobSnapshot(id)
      return !!m && this.useMob(id, m.type, m.flags ?? 0, m.v ?? 0)
    }
    control.onShoot = (dx, dy, dz, power) => this.shoot(dx, dy, dz, power)
    control.onGuard = on => this.guard(on)
    control.onWear = () => this.invOp({ op: 'wear' })
    control.onSwapHands = () => this.invOp({ op: 'swapHands' })
    control.onBucket = (x, y, z) => this.bucket(x, y, z)
    // food put on a campfire (it cooks there and pops out)
    control.onCampfire = (x, y, z) => void this.furnace(`${x},${y},${z}`, 'insert', null, this.inventory.selected)
    control.onBreak = (x, y, z, id) => this.breakBlock(x, y, z, id)
    control.onPickBlock = id => this.pickBlock(id)
    control.onPlace = (x, y, z, id) => this.placeBlock(x, y, z, id)
    control.onEat = () => this.eat()
    control.onThrow = (dx, dy, dz) => this.throwPotion(dx, dy, dz)
    control.onGate = (x, y, z) => this.useGate(x, y, z)
    control.onInstant = (effect, amount) => this.effects.instant(effect, amount)
  }

  /** the local player's status effects (ticked by the game loop) */
  effects: LocalEffects
  /** content phase 10: a townsperson's trades to show; something to see and hear; a raid's bar (null: none) */
  onTrades?: (view: TradeView) => void
  /** the player's job from the townsfolk changed (null: none); `job` holds it */
  onJob?: (job: Job | null) => void
  job: Job | null = null
  /** Star Fall: a star falls at (x, y, z); 'claim': who took it ('me': this player, else another's id) */
  onStar?: (kind: 'fall' | 'claim', x: number, y: number, z: number, who: string | null) => void
  onSpell?: (kind: string, x: number, y: number, z: number) => void
  /** achievements: the local player did something the sim counts ('kill' / 'tame' a type, 'job', 'star') */
  onFeat?: (kind: string, what: number | string) => void
  onRaid?: (info: RaidInfo | null) => void
  /** content phase 12: a boss's bar (null: none near) */
  onBoss?: (info: { name: string; left: number } | null) => void
  private bossShown = ''
  private raidTimer = 0
  private raidShown = ''
  /** content phase 11: the cart the player rides (null: none); a cart's chest / funnel opened (its size) */
  riding: number | null = null
  onCartOpen?: (size: number) => void
  private pushSent = ''

  /** on a cart or off it: off, the player stands up beside it */
  private ride(mobId: number | null) {
    const was = this.riding
    this.riding = mobId
    if (mobId === null) {
      this.control.riding = null
      if (was !== null) {
        const b = this.control.body
        this.control.teleport(b.x, b.y + 0.7, b.z)
      }
      this.ridePush(null)
    }
  }

  /** the push on the cart one rides (multiplayer: sent when it changes) */
  private ridePush(push: [number, number] | null) {
    if (!this.online) {
      this.localPlayer.push = push ?? undefined
      return
    }
    const k = push ? `${push[0].toFixed(1)},${push[1].toFixed(1)}` : ''
    if (k === this.pushSent) return
    this.pushSent = k
    this.network.sendRide(push)
  }

  /** a cart item onto the rail at (x, y, z) */
  placeCart(x: number, y: number, z: number) {
    if (this.online) {
      this.predict(() => {}, seq => this.network.sendCart(seq, x, y, z))
      return
    }
    if (!this.session) return
    this.syncLocalPlayer()
    this.session.placeCart(this.localPlayer, x, y, z, this.inventory)
  }

  /** one trade with a townsperson (the trading screen gets the new offers back) */
  /** the job changed (the server's word, or the local session's) */
  setJob(job: Job | null) {
    this.job = job
    this.onJob?.(job)
  }

  /** a job from the townsperson on screen: take it, hand it in, give it up */
  jobOp(mobId: number, op: 'take' | 'turn_in' | 'drop') {
    if (this.online) {
      this.predict(() => {}, seq => this.network.sendJob(seq, mobId, op))
      return true
    }
    if (!this.session) return false
    this.syncLocalPlayer()
    const view = this.session.jobOp(this.localPlayer, mobId, op, this.inventory)
    if (view) this.onTrades?.(view)
    return !!view
  }

  trade(mobId: number, index: number) {
    if (this.online) {
      this.predict(() => {}, seq => this.network.sendTrade(seq, mobId, index))
      return true
    }
    if (!this.session) return false
    this.syncLocalPlayer()
    const view = this.session.trade(this.localPlayer, mobId, index, this.inventory)
    if (view) this.onTrades?.(view)
    return !!view
  }
  private probe: VoxelWorld | null = null
  /** a generating copy of the world (sharing its edits) to look at places not loaded: an Ember Gate's far side */
  private probeWorld() {
    const w = this.terrain.world
    if (!this.probe || this.probe.seed !== w.seed || this.probe.chunkEdits !== w.chunkEdits) {
      this.probe = new VoxelWorld(w.seed, { generate: true, gen: w.gen, maxChunks: 96 })
      this.probe.chunkEdits = w.chunkEdits
    }
    return this.probe
  }

  /** through an Ember Gate: stand at (x, y, z) (feet); the terrain loads around before the player moves */
  private travel(x: number, y: number, z: number) {
    this.control.teleport(x, y, z)
    this.control.audio.playEffect('enchant')
  }

  /** throw the held splash potion along (dx, dy, dz) */
  throwPotion(dx: number, dy: number, dz: number) {
    if (ITEM_REGISTRY.get(this.inventory.held?.id ?? '')?.use !== 'throw') return
    if (this.online) {
      this.predict(inv => void inv.take(1), seq => this.network.sendThrow(seq, dx, dy, dz))
      return
    }
    if (!this.session) return
    this.syncLocalPlayer()
    this.session.throwPotion(this.localPlayer, dx, dy, dz, this.inventory)
  }

  /** right-click an Ember Gate (the world picks the far side) */
  useGate(x: number, y: number, z: number) {
    if (this.online) {
      this.network.sendGate(x, y, z)
      return
    }
    if (!this.session) return
    this.syncLocalPlayer()
    this.session.useGate(this.localPlayer, x, y, z, this.terrain.genVersion)
  }

  /** a mob's latest state (multiplayer: the room's copy; single player: the sim's) */
  private mobSnapshot(id: string): { type: number; flags?: number; v?: number } | null {
    if (this.online) return (this.network.room?.state?.mobs?.get(id) as { type: number; flags?: number; v?: number } | undefined) ?? null
    const m = this.session?.sim.mobs.get(Number(id))
    return m ? { type: m.type, flags: mobFlags(m), v: mobVariant(m) } : null
  }

  /** the local player hit a mob standing at (x, y, z) (sparks on a critical hit) */
  onHitMob: ((x: number, y: number, z: number, crit: boolean) => void) | null = null
  camera: THREE.PerspectiveCamera
  terrain: VoxelTerrain
  control: Control
  network: Network
  renderer: MobRenderer
  session: GameSession | null = null
  /** single player pause menu: the session stops */
  paused = false
  /** Boxity events: the values single player's session follows (main.ts sets them; multiplayer: the server's own) */
  knobs: KnobValues = KNOB_DEFAULTS
  setKnobs(v: KnobValues) {
    this.knobs = v
    this.session?.setKnobs(v)
  }
  private adapter: SessionWorld
  private accumulator = 0
  private statsTimer = 0
  private localPlayer: SimPlayer = { id: LOCAL_ID, x: 0, y: 0, z: 0, dead: false }
  private hurtNetwork: (m: { hurtAt: number }) => boolean
  private hurtLocal: (m: { hurtAt: number }) => boolean
  /** the chest the player has open (both halves of a double chest): single player = the session's view, multiplayer = the server's copy */
  chest: { key: string; slots: Slots; view?: ChestView } | null = null
  /** bed answers: 'ok' (sleeping), 'day', 'monsters', 'far' (not usable) */
  onSleep: ((check: SleepCheck) => void) | null = null
  onSleepers: ((n: number, total: number) => void) | null = null
  /** the night was skipped (everyone slept) */
  onMorning: (() => void) | null = null
  private sleepTimer: ReturnType<typeof setTimeout> | null = null
  // multiplayer inventory prediction
  private seq = 0
  private pending: { seq: number; apply: (inv: Inventory) => void }[] = []

  get online() {
    return this.network.connected
  }

  get inventory() {
    return this.control.inventory
  }

  /** world seconds (day / night), smooth from frame to frame: the sim steps a tenth of a second at a time,
   *  the time not yet stepped (the accumulator) is added, so the sun, the light and the clouds glide */
  get time() {
    if (this.online) return this.network.worldTime
    return this.session ? this.session.time + this.accumulator : 0
  }

  /** the part of the day shown (sun, moon, light, birdsong): the sky's clock, which Creative's sun / moon moves (skyclock.ts) */
  get skyTime() {
    if (this.online) return skyTimeOf(this.network.skyClock, this.network.worldTime)
    return this.session ? skyTimeOf(this.session.sky, this.time) : 0
  }

  /** the sky is at night (or held there): Creative's button offers the morning */
  skyIsNight() {
    if (this.online) return skyIsNight(this.network.skyClock, this.network.worldTime)
    return this.session ? skyIsNight(this.session.sky, this.time) : false
  }

  /** Creative's sun / moon: the sky glides to the night (held) or on to the morning (multiplayer: the world's for everyone) */
  goSky(night: boolean) {
    if (!this.creative || night === this.skyIsNight()) return false
    if (this.online) this.network.sendSky(night)
    else if (this.session) skyGo(this.session.sky, this.time, night)
    else return false
    return true
  }

  // ------------------------------------------------------------ lifecycle

  /** single player: run the rules locally on the local inventory (peaceful: the world's difficulty, fixed when it was made) */
  startLocal(saved?: Partial<SaveData>, opts: { peaceful?: boolean } = {}) {
    this.stop()
    const c = this.control
    this.session = new GameSession(
      this.adapter,
      {
        onBlock: () => {},
        onHurt: (_p, amount, x, z, blocked) => this.hitLocal(amount, x, z, !!blocked),
        onPickup: (_p, item) => this.pickupSound(item),
        onExplosion: () => c.audio.playSound('stone'),
        onArrow: (fx, fy, fz, tx, ty, tz, t) => this.renderer.arrow(fx, fy, fz, tx, ty, tz, t),
        onFurnace: () => {},
        onTravel: (_p, x, y, z) => this.travel(x, y, z),
        onFireball: (fx, fy, fz, tx, ty, tz, t, big) => this.renderer.fireball(fx, fy, fz, tx, ty, tz, t, big),
        onSplash: (fx, fy, fz, tx, ty, tz, t, color) => this.renderer.potion(fx, fy, fz, tx, ty, tz, t, color),
        onInstant: (_p, effect, amount) => this.effects.instant(effect, amount),
        onTrade: (_p, view) => this.onTrades?.(view),
        onSpell: (k, x, y, z) => this.onSpell?.(k, x, y, z),
        onJob: (_playerId, job) => this.setJob(job),
        onStar: (kind, x, y, z, playerId) => this.onStar?.(kind, x, y, z, playerId === null ? null : 'me'),
        onFeat: (_playerId, kind, what) => this.onFeat?.(kind, what),
        onThrow: (fx, fy, fz, tx, ty, tz, t, color) => this.renderer.potion(fx, fy, fz, tx, ty, tz, t, color),
        onRide: (_p, mobId) => this.ride(mobId),
        onIsland: (_o, view, news) => this.isleUpdate(view, news),
        onOpenCart: (_p, key, size) => {
          const view = this.session?.openChest(this.localPlayer, key)
          if (!view) return
          this.chest = { key, slots: view.slots, view }
          this.onCartOpen?.(size)
        }
      },
      () => this.inventory
    )
    // the difficulty first: a Peaceful world lets no saved monster back in
    this.setPeaceful(!!opts.peaceful)
    // Boxity events: the live values (spawns, crops, stars, rewards)
    this.session.setKnobs(this.knobs)
    if (saved?.time) this.session.time = saved.time
    if (saved?.sky) this.session.sky = cleanSkyClock(saved.sky)
    if (saved?.furnaces) this.session.furnaces.load(saved.furnaces)
    if (saved?.chests) this.session.chests.load(saved.chests)
    this.session.resumeBrewing()
    if (saved?.mobs) this.session.sim.load(saved.mobs)
    if (saved?.job) {
      this.session.setJob(LOCAL_ID, saved.job)
      this.setJob(this.session.jobOf(LOCAL_ID))
    }
    // signs: their writing drawn; a change shows at once
    this.signs.clear()
    this.session.signs.load(saved?.signs)
    for (const [key, lines] of this.session.signs.signs) this.signs.set(key, lines)
    this.session.signs.onChange = (key, lines) => this.signs.set(key, lines)
    // crops planted in this world keep growing
    this.session.loadCrops(this.terrain.world.chunkEdits)
    // One Block: the island (made, with its first block, in a new world)
    if (saved?.oneblock) this.session.loadOneBlock(saved.oneblock)
    if (this.terrain.genVersion === GEN_VOID) {
      this.session.ensureIsland('')
      this.isleUpdate(this.session.islandView(''), null)
    }
    this.accumulator = 0
    this.paused = false
  }

  // ------------------------------------------------------------ One Block

  /** One Block: this player's island as last told (null: not a One Block world) */
  island: IslandView | null = null
  /** the island changed (news: what happened; both null: the world stopped) */
  onIsland?: (view: IslandView | null, news: IsleNews) => void
  isleUpdate(view: IslandView | null, news: IsleNews) {
    this.island = view
    this.onIsland?.(view, news)
  }

  /** the panel's Repair: the island's block back if it is gone */
  isleRepair() {
    const room = this.network.room
    if (room) room.send('isle_repair', {})
    else this.session?.repairIsland('')
  }

  /** the player was fetched back from the void (counted on the island) */
  isleRecovered() {
    const room = this.network.room
    if (room) room.send('isle_recover', {})
    else this.session?.recoverIsland('')
  }

  /** One Block: the phases list's Go: the island goes to phase `stage` (single player: false when it may not; multiplayer: the room answers) */
  isleTravel(stage: number) {
    const room = this.network.room
    if (room) {
      room.send('isle_travel', { s: stage })
      return true
    }
    return !!this.session?.travelIsland('', stage)
  }

  /** One Block (multiplayer): the Islands list, invites, the team, visits: asked of the room */
  isleAsk(type: 'isle_list' | 'isle_invite' | 'isle_join' | 'isle_decline' | 'isle_leave' | 'isle_kick' | 'isle_visit', msg: object = {}) {
    this.network.room?.send(type, msg)
  }

  /** where to stand on the island (feet; null: no island) */
  isleHome() {
    const i = this.island
    if (!i) return null
    return isleStand((x, y, z) => SOLID[this.terrain.getBlock(x, y, z)] === 1, i)
  }

  /**
   * The world's game mode (single player): creative = nothing is used up or wears, broken blocks drop
   * nothing, no damage or hunger, monsters leave the player alone. Off again when a world stops.
   */
  setCreative(on: boolean) {
    this.creative = on
    if (this.session) this.session.creative = on
    this.inventory.infinite = on
    this.control.survival.setCreative(on)
    if (!on) this.control.setFlying(false)
    this.localPlayer.creative = on
    document.body.classList.toggle('creative', on)
  }
  creative = false

  /**
   * The world's difficulty (fixed when it was made): Peaceful = no monsters, raids or player blows (the
   * rules: the local session, or the server's in multiplayer), hunger stays full and health comes back.
   */
  setPeaceful(on: boolean) {
    this.peaceful = on
    if (this.session) this.session.peaceful = on
    this.control.survival.peaceful = on
  }
  peaceful = false

  /** creative pick block: the block's item selected in the hotbar (into a free slot, else the held one) */
  pickBlock(blockId: number) {
    if (!this.creative) return
    const item = pickItemFor(blockId)
    if (!item) return
    const slots = this.inventory.slots
    let empty = -1
    for (let i = 0; i < HOTBAR_SIZE; i++) {
      if (slots[i]?.id === item) {
        this.invOp({ op: 'select', i })
        return
      }
      if (empty < 0 && !slots[i]) empty = i
    }
    this.invOp({ op: 'creative', id: item, slot: empty >= 0 ? empty : this.inventory.selected })
  }

  stop() {
    if (this.creative) this.setCreative(false)
    if (this.peaceful) this.setPeaceful(false)
    if (this.island) this.isleUpdate(null, null)
    this.signs.clear()
    this.session = null
    if (this.job) this.setJob(null)
    this.chest = null
    this.wake()
    this.renderer.clear()
    this.paused = false
    this.seq = 0
    this.pending = []
  }

  /** what single player saves besides blocks, position and inventory */
  saveData(): SaveData {
    return {
      time: this.session?.time ?? 0,
      ...(this.session && !skyPlain(this.session.sky) ? { sky: { shift: this.session.sky.shift, hold: this.session.sky.hold, glide: null } } : {}),
      furnaces: this.session?.furnaces.toJSON() ?? [],
      chests: this.session?.chests.toJSON() ?? [],
      mobs: this.session?.sim.toJSON() ?? [],
      signs: this.session?.signs.toJSON() ?? [],
      oneblock: this.session?.oneBlockJSON() ?? undefined,
      job: this.session?.jobOf(LOCAL_ID) ?? undefined
    }
  }

  /** the writing drawn on signs */
  signs: SignText
  private signSync = 0

  /** what is written on the sign at (x, y, z) (null: nothing) */
  signLines(x: number, y: number, z: number) {
    return this.signs.get(editKey(x, y, z))
  }

  /** write on the sign at (x, y, z): the server checks it (multiplayer), else the session */
  writeSign(x: number, y: number, z: number, lines: string[]) {
    const room = this.network.room
    if (room) room.send('sign', { x, y, z, lines })
    else this.session?.writeSign(x, y, z, lines)
  }

  /** multiplayer: the signs in the room state, twice a second (a few strings; nothing when unchanged) */
  private syncRoomSigns(signs: { forEach(cb: (v: string, k: string) => void): void; has(k: string): boolean } | undefined, delta: number) {
    this.signSync += delta
    if (this.signSync < 0.5 || !signs) return
    this.signSync = 0
    signs.forEach((v, k) => {
      const cur = this.signs.get(k)
      if (!cur || packSign(cur) !== v) this.signs.set(k, unpackSign(v))
    })
    for (const k of this.signs.keys()) if (!signs.has(k)) this.signs.set(k, null)
  }

  // ------------------------------------------------------------ actions

  private syncLocalPlayer() {
    const p = this.camera.position
    this.localPlayer.x = p.x
    this.localPlayer.y = p.y
    this.localPlayer.z = p.z
    this.camera.getWorldDirection(lookDir)
    this.localPlayer.ry = Math.atan2(lookDir.x, lookDir.z)
    // animals follow their food; monsters do not see an invisible player
    this.localPlayer.held = this.inventory.held?.id
    this.localPlayer.hidden = (this.inventory.effects.invisibility?.t ?? 0) > this.time
  }

  /**
   * Right-click on the mob under the crosshair: only when the held item means something to it (its
   * food, a taming item, shears on a woolly sheep) or it is a tamed wolf (sit / stand). True when used.
   */
  useMob(mobId: string, type: number, flags: number, variant = 0) {
    const def = MOB_DEFS[type as keyof typeof MOB_DEFS]
    const held = this.inventory.held?.id
    if (!def) return false
    // a townsperson without work has nothing to trade: it shakes its head
    if (type === 19 && !(variant & 15)) {
      this.control.audio.playEffect('deny')
      return true
    }
    const relevant =
      (held !== undefined && def.breed.has(held)) ||
      (!!def.tame && held === def.tame.item && !(flags & FLAG_TAMED)) ||
      (held === 'shears' && !!def.shear && !(flags & FLAG_SHEARED) && !(flags & FLAG_BABY)) ||
      (held === 'bucket' && type === 3 && !(flags & FLAG_BABY)) ||
      (type === 5 && !!held?.endsWith('_dye')) ||
      def.ai === 'townsfolk' ||
      (type === 20 && held === 'gilded_apple') ||
      def.ai === 'cart' ||
      !!(flags & FLAG_TAMED)
    if (!relevant) return false
    if (this.online) {
      // the server decides (the inventory comes back with its answer)
      this.predict(() => {}, seq => this.network.sendUseMob(seq, Number(mobId)))
      return true
    }
    if (!this.session) return false
    this.syncLocalPlayer()
    this.session.useMob(this.localPlayer, Number(mobId), this.inventory)
    return true
  }

  /** the local player was hit from (x, z): damage (after armour), knockback, the sound; tap: a Creative blow */
  private hitLocal(amount: number, x: number, z: number, blocked: boolean, tap = false) {
    const c = this.control
    if (tap) {
      // pushed back with a cry, red for everyone for a moment (ACT_HURT): no harm
      if (c.survival.tap()) {
        c.audio.playEffect('hurt')
        c.knockback(x, z, 6, 5.5)
      }
      return
    }
    if (blocked) {
      c.audio.playEffect('block')
      c.knockback(x, z, 2.5, 0)
      return
    }
    if (amount <= 0 || c.survival.dead) return
    const before = c.survival.health
    c.survival.damage(amount)
    // the survival cooldown may have swallowed it: no knockback then
    if (c.survival.health < before) {
      c.audio.playEffect('hurt')
      c.knockback(x, z, 6, 5.5)
    }
  }

  /** multiplayer: apply now, send with a sequence number, replay until acknowledged */
  /**
   * Today's daily gift (day 1..7) into the inventory: online the server grants it (its record decides),
   * in single player it goes straight in (what does not fit drops at the feet).
   */
  claimDaily(day: number) {
    if (this.online) {
      this.predict(() => {}, seq => this.network.sendDaily(seq, day))
      return
    }
    const left: ItemStack[] = []
    for (const s of rewardOf(day)) {
      const n = this.inventory.add(s.id, s.count)
      if (n > 0) left.push({ id: s.id, count: n })
    }
    this.inventory.changed()
    if (this.session) {
      this.syncLocalPlayer()
      this.session.spill(this.localPlayer, left)
    }
  }

  /** single player: items the game gives (Invite a friend's jade) into the inventory, what does not fit at the feet */
  giveLocal(id: string, count: number) {
    if (this.online || count <= 0) return
    const left = this.inventory.add(id, count)
    this.inventory.changed()
    if (left > 0 && this.session) {
      this.syncLocalPlayer()
      this.session.spill(this.localPlayer, [{ id, count: left }])
    }
  }

  private predict(apply: (inv: Inventory) => void, send: (seq: number) => void) {
    const seq = ++this.seq
    apply(this.inventory)
    this.inventory.changed()
    this.pending.push({ seq, apply })
    send(seq)
  }

  /** an item picked up pops; experience chimes (a little higher or lower each time) */
  private pickupSound(item: string) {
    // the item flies into the player
    this.renderer.pickedUp(item)
    if (item === XP_ORB) this.control.audio.playEffect('xp', (Math.random() - 0.5) * 700)
    else this.control.audio.playEffect('pop')
  }

  /** the enchanting altar's bookshelves for an 'enchant' op (the browser counts like the server) */
  private altarCtx(op: InvOp) {
    if (op.op !== 'enchant' || !Array.isArray(op.at) || op.at.length !== 3) return null
    const [x, y, z] = op.at
    return { shelves: countShelves((bx, by, bz) => this.terrain.getBlock(bx, by, bz), x, y, z) }
  }

  /** the open container's slot rule (an alembic takes bottles, a reagent, wisp powder) */
  private chestRule() {
    const key = this.chest?.key
    if (!key) return undefined
    const [x, y, z] = key.split(',').map(Number)
    return isAlembic(this.terrain.getBlock(x, y, z)) ? alembicAccepts : undefined
  }

  /** an inventory screen / hotbar action */
  invOp(op: InvOp) {
    if (this.online) {
      // replays read the chest at that moment (the latest server copy)
      const altar = this.altarCtx(op)
      const chestRule = this.chestRule()
      this.predict(
        inv => applyInvOp(inv, op, { tableNear: true, cutterNear: true, altar, anvilNear: true, grindstoneNear: true, smithingNear: true, chest: this.chest?.slots ?? null, chestRule }),
        seq => this.network.sendInv(seq, op)
      )
      if (op.op === 'close') this.chest = null
      return
    }
    const session = this.session
    if (session) this.syncLocalPlayer()
    const chest = this.chest
    const at = 'at' in op ? op.at : undefined
    const applied = applyInvOp(this.inventory, op, {
      tableNear: true,
      cutterNear: true,
      altar: session ? (session.altarFor(this.localPlayer, at) ?? null) : null,
      anvilNear: !!session?.stationAt(this.localPlayer, at, 'anvil'),
      onAnvil: () => session?.useAnvil(at),
      grindstoneNear: !!session?.stationAt(this.localPlayer, at, 'grindstone'),
      smithingNear: !!session?.stationAt(this.localPlayer, at, 'smithing'),
      onGrind: xp => session?.grindXp(at, xp),
      spill: stacks => session?.spill(this.localPlayer, stacks),
      chest: chest?.slots ?? null,
      chestRule: this.chestRule()
    })
    // back into the chest(s) (a double chest view is a copy of both halves)
    if (applied && chest?.view && (op.op === 'click' || op.op === 'shift')) session?.commitChest(chest.view)
    if (op.op === 'close') this.chest = null
  }

  /** open the chest at (x, y, z): false when it is not usable (gone, out of reach, refused) */
  async openChest(x: number, y: number, z: number) {
    const key = `${x},${y},${z}`
    if (this.online) {
      const slots = await this.network.openChest(key)
      this.chest = slots ? { key, slots: cleanSlots(slots, 54) } : null
      return !!this.chest
    }
    if (!this.session) return false
    this.syncLocalPlayer()
    const view = this.session.openChest(this.localPlayer, key)
    this.chest = view ? { key, slots: view.slots, view } : null
    return !!view
  }

  /**
   * right-click a block: till (hoe), strip (axe), bone meal, pick berries (blocks.ts useAction).
   * False when nothing happens.
   */
  /**
   * The player's own action: the blocks it changes skip the terrain's burst delays and upload queue
   * (terrain.urgent), so a placed / broken block, a door or a bucket of water shows the next frame.
   */
  private own<T>(f: () => T): T {
    this.terrain.urgent = true
    try {
      return f()
    } finally {
      this.terrain.urgent = false
    }
  }

  /** multiplayer: the cell the player last used (the server's answer for it, a door's other half too, is urgent) */
  private awaitCell: [number, number, number] | null = null
  private awaitUntil = 0
  private awaited(x: number, y: number, z: number) {
    const c = this.awaitCell
    if (!c || performance.now() > this.awaitUntil) return false
    return Math.abs(x - c[0]) <= 1 && Math.abs(y - c[1]) <= 1 && Math.abs(z - c[2]) <= 1
  }

  useOn(x: number, y: number, z: number) {
    return this.own(() => this.useOnNow(x, y, z))
  }

  private useOnNow(x: number, y: number, z: number) {
    const held = this.inventory.held
    const id = this.terrain.getBlock(x, y, z)
    const action = useAction(id, held?.id, x, y, z, (bx, by, bz) => this.terrain.getBlock(bx, by, bz))
    if (!action) return false
    if (this.online) {
      // till and strip at once (the server decides dry / wet farmland); bone meal and picking wait
      // for the server's result
      if (action === 'till') this.terrain.setBlock(x, y, z, B.farmland)
      if (action === 'strip') this.terrain.setBlock(x, y, z, STRIP[id])
      // a plant into / out of a pot shows at once (composting is up to chance: the server says)
      const potting = action === 'pot' && id === B.flower_pot && held ? POTTED.get(held.id) : undefined
      if (potting) this.terrain.setBlock(x, y, z, potting)
      const unpotting = action === 'pot' ? POT_PLANT[id] : undefined
      if (unpotting) this.terrain.setBlock(x, y, z, B.flower_pot)
      // a door, a lever, picked berries...: the server's answer shows first when it comes
      this.awaitCell = [x, y, z]
      this.awaitUntil = performance.now() + 2000
      this.predict(
        inv => {
          if (action === 'till' || action === 'strip') inv.damageHeld(1)
          else if (action === 'meal' || potting || (action === 'compost' && id !== B.composter_ready)) inv.take(1)
          else if (unpotting) inv.add(unpotting, 1)
        },
        seq => this.network.sendUse(seq, x, y, z)
      )
      return true
    }
    if (!this.session) return false
    this.syncLocalPlayer()
    return this.session.useOn(this.localPlayer, x, y, z, this.inventory)
  }

  /** a bucket at cell (x, y, z): scoop up water / lava, pour, fill or empty a cauldron (the server checks in multiplayer) */
  bucket(x: number, y: number, z: number) {
    return this.own(() => this.bucketNow(x, y, z))
  }

  private bucketNow(x: number, y: number, z: number) {
    const r = bucketUse(this.inventory.held?.id, this.terrain.getBlock(x, y, z))
    if (!r) return false
    if (this.online) {
      this.terrain.setBlock(x, y, z, r.block)
      this.predict(inv => void swapHeld(inv, r.into), seq => this.network.sendBucket(seq, x, y, z))
      return true
    }
    if (!this.session) return false
    this.syncLocalPlayer()
    return this.session.bucket(this.localPlayer, x, y, z, this.inventory)
  }

  /** the player landed on farmland: it becomes dirt (the server checks in multiplayer) */
  trample(x: number, y: number, z: number) {
    if (this.online) {
      this.network.sendTrample(x, y, z)
      return
    }
    if (!this.session) return
    this.syncLocalPlayer()
    this.session.trample(this.localPlayer, x, y, z)
  }

  /**
   * Right-click a bed: it becomes the respawn point (unless out of reach); at night with
   * no monsters near, the player sleeps. Single player: the night passes after a moment.
   */
  sleep(x: number, y: number, z: number) {
    if (this.online) {
      this.network.sendSleep(x, y, z)
      return
    }
    if (!this.session) return
    this.syncLocalPlayer()
    const check = this.session.canSleep(this.localPlayer, x, y, z)
    this.onSleep?.(check)
    if (check !== 'ok') return
    this.sleepTimer && clearTimeout(this.sleepTimer)
    this.sleepTimer = setTimeout(() => {
      this.sleepTimer = null
      if (!this.session) return
      this.session.skipNight()
      this.onMorning?.()
    }, 2500)
  }

  /** leave the bed (before morning) */
  wake() {
    if (this.sleepTimer) {
      clearTimeout(this.sleepTimer)
      this.sleepTimer = null
    }
    if (this.online) this.network.sendWake()
  }

  /** the head block of the bed at (x, y, z), or null */
  bedHead(x: number, y: number, z: number): [number, number, number] | null {
    const id = this.terrain.getBlock(x, y, z)
    if (!isBed(id)) return null
    if (isBedHead(id)) return [x, y, z]
    const [hx, hz] = bedPartner(id, x, z)
    return isBedHead(this.terrain.getBlock(hx, y, hz)) ? [hx, y, hz] : null
  }

  /** blocks this player broke or placed in single player (the saves notice progress by it) */
  playerEdits = 0

  breakBlock(x: number, y: number, z: number, id: number) {
    this.own(() => this.breakNow(x, y, z, id))
  }

  private breakNow(x: number, y: number, z: number, id: number) {
    if (this.online) {
      // apply at once; the server echoes the final block (or corrects us). One Block: an island's
      // block is never shown as air (the next one comes from the server; the player stands on it)
      if (this.terrain.genVersion !== GEN_VOID || !isIsleCell(x, y, z)) this.terrain.setBlock(x, y, z, removalResult(this.terrain, x, y, z))
      this.predict(inv => wearForBreak(inv, id), seq => this.network.sendBreak(seq, x, y, z))
      return
    }
    if (!this.session) return
    this.syncLocalPlayer()
    this.playerEdits++
    this.session.breakBlock(this.localPlayer, x, y, z, this.inventory)
  }

  placeBlock(x: number, y: number, z: number, id: number) {
    this.own(() => this.placeNow(x, y, z, id))
  }

  private placeNow(x: number, y: number, z: number, id: number) {
    if (this.online) {
      this.terrain.setBlock(x, y, z, id)
      if (isBed(id) && !isBedHead(id)) {
        const [hx, hz] = bedPartner(id, x, z)
        this.terrain.setBlock(hx, y, hz, id + (B.bed_head_n - B.bed_foot_n))
      }
      this.predict(inv => void consumeForPlace(inv, id), seq => this.network.sendPlace(seq, x, y, z, id))
      return
    }
    if (!this.session) return
    this.syncLocalPlayer()
    this.playerEdits++
    this.session.placeBlock(this.localPlayer, x, y, z, id, this.inventory)
  }

  /** is the block at (x, y, z) solid? (touch aim at other players: nothing in between) */
  private solidAt = (x: number, y: number, z: number) => SOLID[this.terrain.getBlock(x, y, z)] === 1

  /**
   * touch aim assist: the hostile creature nearest the crosshair (within 25 degrees) and within reach,
   * with nothing solid in between; null when there is none. No allocation.
   */
  private assistTarget(ray: THREE.Ray, reach: number): string | null {
    const o = ray.origin
    const d = ray.direction
    let best: string | null = null
    let bestCos = 0.906
    for (const [id, m] of this.renderer.smoothed) {
      const def = MOB_DEFS[m.type as keyof typeof MOB_DEFS]
      if (!def?.hostile || m.dieAt) continue
      const tx = m.x - o.x
      const ty = m.y + def.height * 0.5 - o.y
      const tz = m.z - o.z
      const dist = Math.hypot(tx, ty, tz)
      if (dist > reach + def.width * 0.5 || dist < 0.01) continue
      const cos = (tx * d.x + ty * d.y + tz * d.z) / dist
      if (cos < bestCos) continue
      // nothing solid between the eye and the creature
      let clear = true
      for (let s = 0.5; s < dist - 0.4 && clear; s += 0.5) {
        const k = s / dist
        if (SOLID[this.terrain.getBlock(Math.floor(o.x + tx * k), Math.floor(o.y + ty * k), Math.floor(o.z + tz * k))]) clear = false
      }
      if (!clear) continue
      bestCos = cos
      best = id
    }
    return best
  }

  attack(mobId: string, crit = false) {
    if (this.online) {
      this.predict(inv => wearForAttack(inv), seq => this.network.sendAttack(seq, Number(mobId), crit))
      return
    }
    if (!this.session) return
    this.syncLocalPlayer()
    this.session.attack(this.localPlayer, Number(mobId), this.inventory, crit)
  }

  /** let go of the bow (the server traces the arrow; the browser predicts the arrow used up) */
  shoot(dx: number, dy: number, dz: number, power: number) {
    if (this.online) {
      this.predict(
        inv => {
          const off = inv.offhand
          if (off?.id === 'arrow') {
            off.count--
            if (off.count <= 0) inv.equip[4] = null
          } else {
            const at = inv.slots.findIndex(s => s?.id === 'arrow')
            if (at < 0) return
            inv.take(1, at)
          }
          inv.damageHeld(1)
        },
        seq => this.network.sendShoot(seq, dx, dy, dz, power)
      )
      return
    }
    if (!this.session) return
    this.syncLocalPlayer()
    this.session.shoot(this.localPlayer, dx, dy, dz, power, this.inventory)
  }

  /** a shield up / down */
  guard(on: boolean) {
    if (this.online) {
      this.network.sendGuard(on)
      return
    }
    if (!this.session) return
    this.syncLocalPlayer()
    this.session.setGuard(this.localPlayer, on, this.inventory)
  }

  /** eat the held food; returns its values (hunger is applied by the caller) */
  eat() {
    const held = this.inventory.held
    if (!held || (!FOOD[held.id] && ITEM_REGISTRY.get(held.id)?.use !== 'drink')) return null
    if (this.online) {
      // the prediction gives the instant effects; the server's answer brings the lasting ones
      let r: ReturnType<typeof eatHeld> = null
      this.predict(inv => void (r = eatHeld(inv, this.time)), seq => this.network.sendEat(seq))
      return r
    }
    if (!this.session) return null
    this.syncLocalPlayer()
    return this.session.eat(this.localPlayer, this.inventory)
  }


  /** the local player died: everything they carry falls where they stand */
  die() {
    this.localPlayer.dead = true
    if (this.online) {
      this.predict(inv => inv.clear(), seq => this.network.sendDead(seq, true))
      return
    }
    if (!this.session) return
    this.syncLocalPlayer()
    this.session.playerDied({ ...this.localPlayer, dead: false }, this.inventory)
  }

  respawned() {
    this.localPlayer.dead = false
    if (this.online) this.predict(() => {}, seq => this.network.sendDead(seq, false))
  }

  /**
   * The local player came into the world, or back, at (x, z): no monster waits there and none comes
   * for them for a few seconds (single player; in multiplayer the server does it when they join or respawn)
   */
  spawnedAt(x: number, z: number) {
    if (this.online || !this.session) return
    this.session.playerSpawned(LOCAL_ID, x, z)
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

  /**
   * Furnace action with our cursor (click / right), an inventory slot
   * (insert) or into the inventory (take). Resolves once applied; the
   * inventory then already shows the result.
   */
  furnace(key: string, op: FurnaceOp, slot: FurnaceSlot | null, invIndex = -1): Promise<void> {
    if (this.online) {
      // furnace contents are only known to the server: no prediction, wait for its answer
      const seq = ++this.seq
      this.pending.push({ seq, apply: () => {} })
      return this.network.sendFurnace(seq, key, op, slot, invIndex)
    }
    if (this.session) {
      this.syncLocalPlayer()
      this.session.furnace(this.localPlayer, key, op, slot, this.inventory, invIndex)
    }
    return Promise.resolve()
  }

  /**
   * The Trade button (ui/trade/prompt.ts): the nearest trader the player could trade with now: the
   * peddler (One Block's Skyfarer) or a townsperson with work, within TRADE_REACH blocks and about their
   * level (the server takes 5 from the eyes); null: none
   */
  nearestTrader(): string | null {
    const cam = this.camera.position
    let best: string | null = null
    let bestD = TRADE_REACH * TRADE_REACH
    const near = (type: number, v: number, x: number, y: number, z: number) => {
      if (type !== 26 && !(type === 19 && v & 15)) return Infinity
      if (Math.abs(y + 1 - cam.y) > 2.5) return Infinity
      return (x - cam.x) * (x - cam.x) + (z - cam.z) * (z - cam.z)
    }
    const room = this.network.room
    if (this.online)
      room?.state.mobs?.forEach((m: { type: number; v?: number; x: number; y: number; z: number }, id: string) => {
        const d = near(m.type, m.v ?? 0, m.x, m.y, m.z)
        if (d < bestD) {
          bestD = d
          best = id
        }
      })
    else
      this.session?.sim.mobs.forEach(m => {
        if (m.type !== 26 && m.type !== 19) return
        const d = near(m.type, mobVariant(m), m.x, m.y, m.z)
        if (d < bestD) {
          bestD = d
          best = String(m.id)
        }
      })
    return best
  }

  /** the Trade button pressed: trade with this one, as a right-click on them does */
  tradeWith(id: string) {
    const s = this.mobSnapshot(id)
    return !!s && this.useMob(id, s.type, s.flags ?? 0, s.v ?? 0)
  }

  /** every mob around (single player: the local simulation; multiplayer: the server's), for the minimap */
  forEachMob(cb: (type: number, x: number, z: number) => void) {
    const room = this.network.room
    if (room) room.state.mobs?.forEach((m: { type: number; x: number; z: number }) => cb(m.type, m.x, m.z))
    else this.session?.sim.mobs.forEach(m => cb(m.type, m.x, m.z))
  }

  // ------------------------------------------------------------ frame

  update(delta: number) {
    const cam = this.camera.position
    this.signs.update(delta, cam.x, cam.y, cam.z)
    // riding: the body follows the cart as drawn (smoothed)
    if (this.riding !== null) {
      const s = this.renderer.smoothed.get(String(this.riding))
      // a horse's saddle sits higher than a cart's seat
      this.control.riding = s ? { x: s.x, y: s.y + (s.type === 33 ? 0.62 : 0), z: s.z } : this.control.riding
    }
    const room = this.network.room
    if (room) {
      // health / hunger live in the browser; the server keeps them for saving
      this.statsTimer += delta
      if (this.statsTimer >= STATS_EVERY && this.control.active) {
        this.statsTimer = 0
        this.network.sendStats(this.control.survival.toJSON())
      }
      this.renderer.hurtRecent = this.hurtNetwork
      this.syncRoomSigns(room.state.signs, delta)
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
    // a raid's bar (multiplayer: the server sends it)
    if ((this.raidTimer -= delta) <= 0) {
      this.raidTimer = 0.5
      const p = this.camera.position
      const info = this.session.sim.raidNear(p.x, p.z)
      const json = info ? JSON.stringify({ ...info, left: Math.round(info.left * 50) / 50 }) : ''
      if (json !== this.raidShown) {
        this.raidShown = json
        this.onRaid?.(info ? JSON.parse(json) : null)
      }
      const boss = this.session.sim.bossNear(p.x, p.z)
      const bj = boss ? JSON.stringify({ name: boss.name, left: Math.round(boss.left * 100) / 100 }) : ''
      if (bj !== this.bossShown) {
        this.bossShown = bj
        this.onBoss?.(boss ? JSON.parse(bj) : null)
      }
    }
  }
}
