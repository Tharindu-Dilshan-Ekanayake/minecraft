/**
 * Local player: input, physics (control/physics.ts), mining, placing, using
 * items, survival damage sources (fall, drowning, lava, cactus).
 *
 * The camera is the player's eye; `pos` is the feet. Physics only runs while
 * `active` (a world is loaded and the game has started), so nothing happens
 * to the player in the title menu.
 */
import * as THREE from 'three'
import PointerLockControls from './pointerLock'
import Player, { Mode } from '../player'
import VoxelTerrain from '../voxel'
import BlockHighlight from '../voxel/highlight'
import Audio from '../audio'
import { isMobile } from '../utils'
import Inventory from '../inventory'
import Survival from '../survival'
import { getItem } from '../items'
import { moveBody, liquidAt, touchingCactus, boxBlocked, type Body } from './physics'
import {
  B,
  BLOCK_DEFS,
  REPLACEABLE,
  SOLID,
  breakSeconds,
  furnaceFacing,
  isFurnace,
  ITEM_TO_BLOCK
} from '../../../server/src/sim/blocks.ts'
import { EYE_HEIGHT, PLAYER_HALF_WIDTH, PLAYER_HEIGHT } from '../../../server/src/sim/constants.ts'

const GRAVITY = 32
const JUMP_VELOCITY = 8.95 // 1.25 blocks
const TERMINAL = 78.4
const WALK = 4.317
const SPRINT = 5.612
const SNEAK = 1.31
const FLY = 10.92
const FLY_SPRINT = 21.6
const REACH = 4.5
const ENTITY_REACH = 3.5
const AIR_MAX = 15 // seconds of breath
const SNEAK_EYE = 1.32

// scratch (no allocation per frame)
const CENTER = new THREE.Vector2(0, 0)
const look = new THREE.Vector3()

export type BlockAction = (x: number, y: number, z: number, id: number, tool: string | null) => void

export default class Control {
  constructor(scene: THREE.Scene, camera: THREE.PerspectiveCamera, player: Player, terrain: VoxelTerrain, audio: Audio) {
    this.scene = scene
    this.camera = camera
    this.player = player
    this.terrain = terrain
    this.audio = audio
    this.control = new PointerLockControls(camera, document.body)
    this.highlight = new BlockHighlight(scene)
    this.raycaster.far = ENTITY_REACH
    this.initEventListeners()
  }

  scene: THREE.Scene
  camera: THREE.PerspectiveCamera
  player: Player
  terrain: VoxelTerrain
  audio: Audio
  control: PointerLockControls
  highlight: BlockHighlight
  raycaster = new THREE.Raycaster()
  inventory = new Inventory()
  survival = new Survival()

  /** physics + interaction run only while true */
  active = false
  /** single player pause menu: everything frozen */
  paused = false

  body: Body = { x: 8, y: 80, z: 8, vx: 0, vy: 0, vz: 0, onGround: false, hitWall: false, hitCeiling: false }
  /** kept for older callers: the player's velocity */
  get velocity() {
    return { set: (x: number, y: number, z: number) => { this.body.vx = x; this.body.vy = y; this.body.vz = z } }
  }

  // input state
  keys = { forward: false, back: false, left: false, right: false, jump: false, sneak: false, sprint: false }
  private lastForwardTap = 0
  sprinting = false

  // environment
  inWater = false
  inLava = false
  eyeInWater = false
  eyeInLava = false
  air = AIR_MAX
  private drownTimer = 0
  private eyeHeight = EYE_HEIGHT
  private fallStart = 0
  private wasAirborne = false
  private lastTime = performance.now()

  // targeting / mining
  target = { x: 0, y: 0, z: 0, nx: 0, ny: 0, nz: 0, id: 0, distance: 0, valid: false }
  mining = false
  private miningProgress = 0
  private miningKey = ''
  private breakCooldown = 0
  private placeInterval?: ReturnType<typeof setInterval>
  private eatCooldown = 0
  attackCd = 0

  // hooks (wired by the world / UI)
  onBreak: BlockAction | null = null
  onPlace: BlockAction | null = null
  onOpenCrafting: (() => void) | null = null
  onOpenFurnace: ((x: number, y: number, z: number) => void) | null = null
  /** left click: true when a mob under the crosshair within maxDistance took the hit */
  onAttack: ((raycaster: THREE.Raycaster, maxDistance: number) => boolean) | null = null

  // ------------------------------------------------------------ keys

  setMovementHandler = (e: { key: string; repeat?: boolean }) => {
    if (e.repeat) return
    switch (e.key) {
      case 'q':
      case 'Q':
        this.player.setMode(this.player.mode === Mode.flying ? Mode.walking : Mode.flying)
        this.body.vy = 0
        break
      case 'w':
      case 'W':
      case 'ArrowUp': {
        const now = performance.now()
        if (!this.keys.forward && now - this.lastForwardTap < 300) this.keys.sprint = true
        this.lastForwardTap = now
        this.keys.forward = true
        break
      }
      case 's':
      case 'S':
      case 'ArrowDown':
        this.keys.back = true
        break
      case 'a':
      case 'A':
      case 'ArrowLeft':
        this.keys.left = true
        break
      case 'd':
      case 'D':
      case 'ArrowRight':
        this.keys.right = true
        break
      case ' ':
        this.keys.jump = true
        break
      case 'Shift':
        this.keys.sneak = true
        break
      case 'Control':
        this.keys.sprint = true
        break
    }
  }

  resetMovementHandler = (e: { key: string; repeat?: boolean }) => {
    switch (e.key) {
      case 'w':
      case 'W':
      case 'ArrowUp':
        this.keys.forward = false
        this.keys.sprint = false
        break
      case 's':
      case 'S':
      case 'ArrowDown':
        this.keys.back = false
        break
      case 'a':
      case 'A':
      case 'ArrowLeft':
        this.keys.left = false
        break
      case 'd':
      case 'D':
      case 'ArrowRight':
        this.keys.right = false
        break
      case ' ':
        this.keys.jump = false
        break
      case 'Shift':
        this.keys.sneak = false
        break
    }
  }

  private releaseKeys() {
    for (const k in this.keys) (this.keys as Record<string, boolean>)[k] = false
  }

  // ------------------------------------------------------------ mouse

  mousedownHandler = (e: { button: number; preventDefault: () => void }) => {
    e.preventDefault()
    if (!this.active || this.survival.dead) return
    if (e.button === 0) {
      // hit a mob in reach (closer than the targeted block), otherwise mine
      if (this.attackCd <= 0 && this.onAttack) {
        this.raycaster.setFromCamera(CENTER, this.camera)
        const maxD = this.target.valid ? Math.min(ENTITY_REACH, this.target.distance) : ENTITY_REACH
        if (this.onAttack(this.raycaster, maxD)) {
          this.attackCd = 0.5
          this.survival.exhaust(0.1)
          return
        }
      }
      this.mining = true
      this.miningProgress = 0
      this.miningKey = ''
    } else if (e.button === 2) {
      this.useItem()
      if (!isMobile && !this.placeInterval) this.placeInterval = setInterval(() => this.useItem(), 250)
    }
  }

  mouseupHandler = (e?: { button: number }) => {
    if (!e || e.button === 0) {
      this.mining = false
      this.miningProgress = 0
      this.highlight.setProgress(0)
    }
    if (!e || e.button === 2) {
      this.placeInterval && clearInterval(this.placeInterval)
      this.placeInterval = undefined
    }
  }

  // ------------------------------------------------------------ actions

  /** right click: eat, open a crafting table / furnace, or place the held block */
  useItem = () => {
    if (!this.active || this.survival.dead) return
    const stack = this.inventory.held
    const def = getItem(stack?.id)

    if (def?.food) {
      if (this.eatCooldown > 0) return
      if (this.survival.eat(def.food)) {
        this.inventory.take(1)
        this.eatCooldown = 0.6
      }
      return
    }

    const t = this.target
    if (!t.valid) return
    // containers open unless sneaking with a block in hand (Java)
    const placingBlock = !!def && ITEM_TO_BLOCK.has(def.id)
    if (!(this.keys.sneak && placingBlock)) {
      if (t.id === B.crafting_table) {
        this.onOpenCrafting?.()
        return
      }
      if (isFurnace(t.id)) {
        this.onOpenFurnace?.(t.x, t.y, t.z)
        return
      }
    }
    if (!def || !stack || !placingBlock) return

    let id = ITEM_TO_BLOCK.get(def.id)!
    const x = t.x + t.nx
    const y = t.y + t.ny
    const z = t.z + t.nz
    if (!REPLACEABLE[this.terrain.getBlock(x, y, z)]) return
    if (id === B.torch && !SOLID[this.terrain.getBlock(x, y - 1, z)]) return
    if (isFurnace(id)) {
      this.camera.getWorldDirection(look)
      id = furnaceFacing(look.x, look.z)
    }
    // never place a solid block inside the player
    if (SOLID[id] && this.blockOverlapsPlayer(x, y, z)) return
    this.onPlace?.(x, y, z, id, null)
    this.inventory.take(1)
    this.audio.playSound(BLOCK_DEFS[id].sound)
  }

  private blockOverlapsPlayer(x: number, y: number, z: number) {
    const b = this.body
    return (
      x < b.x + PLAYER_HALF_WIDTH && x + 1 > b.x - PLAYER_HALF_WIDTH &&
      z < b.z + PLAYER_HALF_WIDTH && z + 1 > b.z - PLAYER_HALF_WIDTH &&
      y < b.y + PLAYER_HEIGHT && y + 1 > b.y
    )
  }

  private updateTarget() {
    this.camera.getWorldDirection(look)
    const eye = this.camera.position
    const hit = this.active && !this.survival.dead ? this.terrain.raycast(eye.x, eye.y, eye.z, look.x, look.y, look.z, REACH) : null
    const t = this.target
    if (hit) {
      t.x = hit.x
      t.y = hit.y
      t.z = hit.z
      t.nx = hit.nx
      t.ny = hit.ny
      t.nz = hit.nz
      t.id = hit.id
      t.distance = hit.distance
      t.valid = true
    } else {
      t.valid = false
    }
    this.highlight.set(t.x, t.y, t.z, t.valid && (isMobile || !!document.pointerLockElement))
  }

  private updateMining(dt: number) {
    if (this.breakCooldown > 0) this.breakCooldown -= dt
    const t = this.target
    if (!this.mining || !t.valid || this.breakCooldown > 0) {
      this.highlight.setProgress(0)
      if (!t.valid) this.miningProgress = 0
      return
    }
    const key = `${t.x},${t.y},${t.z}`
    if (key !== this.miningKey) {
      this.miningKey = key
      this.miningProgress = 0
    }
    const tool = this.inventory.held?.id ?? null
    const seconds = breakSeconds(t.id, tool)
    if (!Number.isFinite(seconds)) return
    // flying (dev) mode mines instantly like creative
    this.miningProgress += this.player.mode === Mode.flying || seconds === 0 ? 1 : dt / seconds
    this.highlight.setProgress(Math.min(0.999, this.miningProgress))
    if (this.miningProgress < 1) return
    const def = BLOCK_DEFS[t.id]
    this.onBreak?.(t.x, t.y, t.z, t.id, tool)
    if (getItem(tool)?.tool && def.hardness > 0) this.inventory.damageHeld(1)
    this.survival.exhaust(0.005)
    this.audio.playSound(def.sound)
    this.miningProgress = 0
    this.miningKey = ''
    this.highlight.setProgress(0)
    this.breakCooldown = this.player.mode === Mode.flying ? 0.15 : 0.25
  }

  // ------------------------------------------------------------ physics

  /** put the player at feet position (x, y, z) with full stats */
  respawn = (x: number, y: number, z: number) => {
    this.teleport(x, y, z)
    this.survival.respawn()
    this.air = AIR_MAX
    this.player.setMode(Mode.walking)
  }

  teleport(x: number, y: number, z: number) {
    const b = this.body
    b.x = x
    b.y = y
    b.z = z
    b.vx = b.vy = b.vz = 0
    b.onGround = false
    this.fallStart = y
    this.wasAirborne = false
    this.syncCamera()
  }

  private syncCamera() {
    const b = this.body
    this.camera.position.set(b.x, b.y + this.eyeHeight, b.z)
  }

  private updateBody(dt: number) {
    const b = this.body
    const k = this.keys
    const flying = this.player.mode === Mode.flying
    const dead = this.survival.dead

    // liquids around the body / eye
    const midLiquid = liquidAt(this.terrain, b.x, b.y + 0.4, b.z)
    const feetLiquid = liquidAt(this.terrain, b.x, b.y + 0.05, b.z)
    this.inWater = midLiquid === 1 || feetLiquid === 1
    this.inLava = midLiquid === 2 || feetLiquid === 2
    const eyeLiquid = liquidAt(this.terrain, b.x, this.camera.position.y, b.z)
    this.eyeInWater = eyeLiquid === 1
    this.eyeInLava = eyeLiquid === 2

    // sprint needs food and forward movement
    this.sprinting = !dead && k.sprint && k.forward && !k.sneak && (this.survival.hunger > 6 || flying)
    const sneaking = k.sneak && !flying
    let speed = flying ? (this.sprinting ? FLY_SPRINT : FLY) : sneaking ? SNEAK : this.sprinting ? SPRINT : WALK
    if (this.inWater && !flying) speed *= 0.55
    if (this.inLava && !flying) speed *= 0.35

    // wish direction from the camera yaw
    this.camera.getWorldDirection(look)
    let fx = look.x
    let fz = look.z
    const fl = Math.hypot(fx, fz) || 1
    fx /= fl
    fz /= fl
    const f = dead ? 0 : (k.forward ? 1 : 0) - (k.back ? 1 : 0)
    const s = dead ? 0 : (k.right ? 1 : 0) - (k.left ? 1 : 0)
    let wx = fx * f - fz * s
    let wz = fz * f + fx * s
    const wl = Math.hypot(wx, wz)
    if (wl > 0) {
      wx = (wx / wl) * speed
      wz = (wz / wl) * speed
    }
    const accel = flying ? 10 : this.inWater || this.inLava ? 8 : b.onGround ? 18 : 2.5
    const a = 1 - Math.exp(-dt * accel)
    b.vx += (wx - b.vx) * a
    b.vz += (wz - b.vz) * a

    // vertical
    if (flying) {
      const target = ((k.jump ? 1 : 0) - (k.sneak ? 1 : 0)) * (this.sprinting ? 12 : 7.5)
      b.vy += (target - b.vy) * (1 - Math.exp(-dt * 10))
    } else if (this.inWater || this.inLava) {
      if (k.jump && !dead) {
        b.vy = Math.min(b.vy + 22 * dt, this.inLava ? 2 : 3.4)
        // climb out over a ledge
        if (b.hitWall && this.inWater) b.vy = 6
      } else {
        b.vy = Math.max(b.vy - (this.inLava ? 4 : 7) * dt, this.inLava ? -1.5 : -2.6)
      }
    } else {
      if (b.onGround && k.jump && !dead) {
        b.vy = JUMP_VELOCITY
        this.survival.exhaust(this.sprinting ? 0.2 : 0.05)
      } else {
        b.vy = Math.max(b.vy - GRAVITY * dt, -TERMINAL)
      }
    }

    const x0 = b.x
    const z0 = b.z
    moveBody(this.terrain, b, dt, sneaking && b.onGround)
    if (this.sprinting && !flying) this.survival.exhaust(Math.hypot(b.x - x0, b.z - z0) * 0.1)

    // fall damage from the highest airborne point (water and flying reset it)
    if (flying || this.inWater || this.inLava) {
      this.fallStart = b.y
      this.wasAirborne = false
    } else if (b.onGround) {
      if (this.wasAirborne) this.survival.fall(this.fallStart - b.y)
      this.fallStart = b.y
      this.wasAirborne = false
    } else {
      if (!this.wasAirborne) this.fallStart = b.y
      else if (b.y > this.fallStart) this.fallStart = b.y
      this.wasAirborne = true
    }

    // the void
    if (b.y < -64) {
      this.survival.damage(4)
      if (!this.survival.dead) this.teleport(b.x, 100, b.z)
    }

    // eye height (sneaking lowers the camera)
    const targetEye = sneaking ? SNEAK_EYE : EYE_HEIGHT
    this.eyeHeight += (targetEye - this.eyeHeight) * (1 - Math.exp(-dt * 14))
    this.syncCamera()
  }

  private updateHazards(dt: number) {
    if (this.survival.dead || this.player.mode === Mode.flying) {
      this.air = AIR_MAX
      return
    }
    // drowning: 15 s of air, then 2 damage per second
    if (this.eyeInWater) {
      this.air = Math.max(0, this.air - dt)
      if (this.air <= 0) {
        this.drownTimer += dt
        if (this.drownTimer >= 1) {
          this.drownTimer = 0
          this.survival.damage(2)
        }
      }
    } else {
      this.air = Math.min(AIR_MAX, this.air + dt * 4)
      this.drownTimer = 0
    }
    // lava: 4 damage per half second (survival's hurt cooldown sets the pace)
    if (this.inLava) this.survival.damage(4)
    // cactus
    const b = this.body
    if (touchingCactus(this.terrain, b.x, b.y, b.z)) this.survival.damage(1)
  }

  /** stuck inside a block (e.g. one placed by someone else): push up */
  private unstick() {
    const b = this.body
    if (!boxBlocked(this.terrain, b.x, b.y, b.z)) return
    for (let up = 1; up <= 3; up++) {
      if (!boxBlocked(this.terrain, b.x, Math.floor(b.y) + up, b.z)) {
        b.y = Math.floor(b.y) + up
        return
      }
    }
  }

  update = () => {
    const now = performance.now()
    const dt = Math.min((now - this.lastTime) / 1000, 0.05)
    this.lastTime = now
    if (!this.active || this.paused) return
    // wait until the chunks around the player are loaded
    if (!this.terrain.isReady(this.body.x, this.body.z)) return

    this.unstick()
    this.updateBody(dt)
    this.updateHazards(dt)
    this.updateTarget()
    this.updateMining(dt)
    if (this.eatCooldown > 0) this.eatCooldown -= dt
    if (this.attackCd > 0) this.attackCd -= dt
    this.survival.tick(dt)
  }

  // ------------------------------------------------------------ listeners

  private onWheelBlocked = (e: Event) => e.preventDefault()

  initEventListeners = () => {
    document.addEventListener('pointerlockchange', () => {
      if (document.pointerLockElement) {
        document.body.addEventListener('keydown', this.setMovementHandler)
        document.body.addEventListener('keyup', this.resetMovementHandler)
        document.body.addEventListener('mousedown', this.mousedownHandler)
        document.body.addEventListener('mouseup', this.mouseupHandler)
      } else {
        document.body.removeEventListener('keydown', this.setMovementHandler)
        document.body.removeEventListener('keyup', this.resetMovementHandler)
        document.body.removeEventListener('mousedown', this.mousedownHandler)
        document.body.removeEventListener('mouseup', this.mouseupHandler)
        this.mouseupHandler()
        this.releaseKeys()
      }
    })
    void this.onWheelBlocked
  }
}
