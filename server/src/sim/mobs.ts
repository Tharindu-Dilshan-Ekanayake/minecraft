/**
 * Mob + item-entity simulation. Runs on the Colyseus server (authoritative
 * for multiplayer) and inside the browser for single player. Plain data, no
 * three.js. Block coordinates follow Minecraft: block (x, y, z) fills
 * [x, x+1) etc., so a mob standing on block g has its feet at y = g + 1.
 *
 * Mobs: zombie, skeleton, creeper (hostile), cow, pig, sheep (passive).
 * Hostiles spawn in darkness (night on the surface, caves at any time, never
 * near torches); zombies and skeletons burn in daylight.
 */
import { B, LIQUID } from './blocks.ts'
import { EYE_HEIGHT } from './constants.ts'

/** what the simulation needs from the world (VoxelWorld provides it) */
export type SimWorld = {
  getBlock(x: number, y: number, z: number): number
  isSolid(x: number, y: number, z: number): boolean
  groundY(x: number, z: number, fromY: number): number
  topY(x: number, z: number): number
  skyExposed(x: number, y: number, z: number): boolean
}

export const MobType = {
  zombie: 0,
  skeleton: 1,
  creeper: 2,
  cow: 3,
  pig: 4,
  sheep: 5
} as const
export type MobTypeId = (typeof MobType)[keyof typeof MobType]

export type MobDef = {
  name: string
  hostile: boolean
  health: number
  /** blocks per second */
  speed: number
  width: number
  height: number
  /** melee damage (half hearts) */
  attack: number
  /** burns in daylight */
  undead: boolean
  drops: { id: string; min: number; max: number }[]
}

export const MOB_DEFS: Record<MobTypeId, MobDef> = {
  [MobType.zombie]: { name: 'Zombie', hostile: true, health: 20, speed: 3, width: 0.6, height: 1.95, attack: 3, undead: true, drops: [{ id: 'rotten_flesh', min: 0, max: 2 }] },
  [MobType.skeleton]: { name: 'Skeleton', hostile: true, health: 20, speed: 3.2, width: 0.6, height: 1.99, attack: 2, undead: true, drops: [{ id: 'bone', min: 0, max: 2 }] },
  [MobType.creeper]: { name: 'Creeper', hostile: true, health: 20, speed: 3.3, width: 0.6, height: 1.7, attack: 0, undead: false, drops: [{ id: 'gunpowder', min: 0, max: 2 }] },
  [MobType.cow]: { name: 'Cow', hostile: false, health: 10, speed: 2, width: 0.9, height: 1.4, attack: 0, undead: false, drops: [{ id: 'beef', min: 1, max: 3 }] },
  [MobType.pig]: { name: 'Pig', hostile: false, health: 10, speed: 2.2, width: 0.9, height: 0.9, attack: 0, undead: false, drops: [{ id: 'porkchop', min: 1, max: 3 }] },
  [MobType.sheep]: { name: 'Sheep', hostile: false, health: 8, speed: 2.2, width: 0.9, height: 1.3, attack: 0, undead: false, drops: [{ id: 'mutton', min: 1, max: 2 }] }
}

/** melee damage by held item id (Java 1.9+ values); anything else is a fist */
export const WEAPON_DAMAGE: Record<string, number> = {
  wooden_sword: 4, stone_sword: 5, iron_sword: 6, diamond_sword: 7,
  wooden_axe: 7, stone_axe: 9, iron_axe: 9, diamond_axe: 9,
  wooden_pickaxe: 2, stone_pickaxe: 3, iron_pickaxe: 4, diamond_pickaxe: 5,
  wooden_shovel: 2.5, stone_shovel: 3.5, iron_shovel: 4.5, diamond_shovel: 5.5
}
export const weaponDamage = (itemId: string | null | undefined) =>
  (itemId && WEAPON_DAMAGE[itemId]) || 1

export type Mob = {
  id: number
  type: MobTypeId
  x: number
  y: number
  z: number
  ry: number
  vy: number
  health: number
  dx: number
  dz: number
  moveTimer: number
  target: string | null
  fleeTimer: number
  attackCd: number
  fuse: number
  hurtAt: number
  burning: boolean
  burnTimer: number
  bornAt: number
}

export type ItemEntity = {
  id: number
  x: number
  y: number
  z: number
  vy: number
  item: string
  count: number
  bornAt: number
  pickupAt: number
}

/** x, y, z = the player's eye (camera) position */
export type SimPlayer = { id: string; x: number; y: number; z: number; dead: boolean }

export type SimEvents = {
  onHurt(playerId: string, amount: number, x: number, z: number): void
  /** creeper explosion: blocks to remove (caller applies them to the world) */
  onExplosion(x: number, y: number, z: number, blocks: { x: number; y: number; z: number; type: number }[]): void
  onPickup(playerId: string, item: string, count: number): void
  onArrow(fx: number, fy: number, fz: number, tx: number, ty: number, tz: number): void
}

export type SimOptions = {
  maxHostile: number
  maxPassive: number
  despawnDistance: number
  random?: () => number
}

const DEFAULTS: SimOptions = { maxHostile: 12, maxPassive: 16, despawnDistance: 72 }

const GRAVITY = 25
const ITEM_LIFETIME = 300 // Java: 5 minutes
const CREEPER_FUSE = 1.5
const CREEPER_RADIUS = 3

export class MobSim {
  constructor(world: SimWorld, events: SimEvents, options: Partial<SimOptions> = {}) {
    this.world = world
    this.events = events
    this.options = { ...DEFAULTS, ...options }
    this.random = options.random ?? Math.random
  }

  world: SimWorld
  events: SimEvents
  options: SimOptions
  random: () => number
  mobs = new Map<number, Mob>()
  items = new Map<number, ItemEntity>()
  time = 0
  isDay = true
  private nextId = 1
  private spawnTimer = 0
  private arrows: { at: number; playerId: string; amount: number; x: number; z: number }[] = []

  // ------------------------------------------------------------ public

  tick(dt: number, players: SimPlayer[], isDay: boolean) {
    this.time += dt
    this.isDay = isDay
    const alive = players.filter(p => !p.dead)

    this.spawnTimer -= dt
    if (this.spawnTimer <= 0) {
      this.spawnTimer = 1.5
      this.trySpawn(alive)
      this.despawnFar(players)
    }

    for (const mob of this.mobs.values()) this.tickMob(mob, dt, alive)
    this.tickItems(dt, alive)

    for (let i = this.arrows.length - 1; i >= 0; i--) {
      const a = this.arrows[i]
      if (this.time >= a.at) {
        this.arrows.splice(i, 1)
        const p = alive.find(p => p.id === a.playerId)
        if (p) this.events.onHurt(p.id, a.amount, a.x, a.z)
      }
    }
  }

  /** A player hits a mob. Returns false when out of reach or unknown. */
  attack(player: SimPlayer, mobId: number, damage: number) {
    const mob = this.mobs.get(mobId)
    if (!mob || player.dead) return false
    const dx = mob.x - player.x
    const dz = mob.z - player.z
    const dy = mob.y + MOB_DEFS[mob.type].height / 2 - player.y
    if (dx * dx + dz * dz + dy * dy > 5 * 5) return false
    mob.health -= Math.max(0, damage)
    mob.hurtAt = this.time
    const len = Math.hypot(dx, dz) || 1
    this.moveTo(mob, mob.x + (dx / len) * 0.8, mob.z + (dz / len) * 0.8, true)
    const def = MOB_DEFS[mob.type]
    mob.target = player.id
    if (!def.hostile) mob.fleeTimer = 4
    if (mob.health <= 0) this.kill(mob)
    return true
  }

  /** Spawn item entities (block / mob drops, a dead player's inventory). */
  spawnItems(x: number, y: number, z: number, stacks: { id: string; count: number }[], delay = 0.5) {
    for (const s of stacks) {
      if (!s || s.count <= 0) continue
      if (this.items.size >= 256) this.dropOldestItem()
      const a = this.random() * Math.PI * 2
      this.items.set(this.nextId, {
        id: this.nextId++,
        x: x + Math.cos(a) * 0.2,
        y,
        z: z + Math.sin(a) * 0.2,
        vy: 3,
        item: s.id,
        count: s.count,
        bornAt: this.time,
        pickupAt: this.time + delay
      })
    }
  }

  private dropOldestItem() {
    let oldest: ItemEntity | null = null
    for (const it of this.items.values()) if (!oldest || it.bornAt < oldest.bornAt) oldest = it
    if (oldest) this.items.delete(oldest.id)
  }

  // ------------------------------------------------------------ spawning

  private countHostile() {
    let n = 0
    for (const m of this.mobs.values()) if (MOB_DEFS[m.type].hostile) n++
    return n
  }

  private torchNear(x: number, y: number, z: number) {
    for (let dy = -4; dy <= 4; dy++)
      for (let dz = -6; dz <= 6; dz++)
        for (let dx = -6; dx <= 6; dx++) if (this.world.getBlock(x + dx, y + dy, z + dz) === B.torch) return true
    return false
  }

  /** a free 2-high cell with solid ground, not in liquid */
  private standable(x: number, y: number, z: number) {
    const w = this.world
    if (!w.isSolid(x, y - 1, z)) return false
    const below = w.getBlock(x, y - 1, z)
    if (below === B.oak_leaves || below === B.birch_leaves || below === B.spruce_leaves || below === B.cactus || below === B.unloaded) return false
    const a = w.getBlock(x, y, z)
    const b = w.getBlock(x, y + 1, z)
    return a === B.air && (b === B.air || b === B.torch)
  }

  private trySpawn(players: SimPlayer[]) {
    if (players.length === 0) return
    const hostile = this.countHostile()
    const passive = this.mobs.size - hostile
    const p = players[Math.floor(this.random() * players.length)]
    const angle = this.random() * Math.PI * 2
    const dist = 20 + this.random() * 20
    const x = Math.floor(p.x + Math.cos(angle) * dist)
    const z = Math.floor(p.z + Math.sin(angle) * dist)
    const roll = this.random()

    let spot: { y: number; dark: boolean } | null = null
    // caves first: scan around the player's height for a dark, enclosed spot
    if (roll < 0.5 && hostile < this.options.maxHostile) {
      const py = Math.floor(p.y - EYE_HEIGHT)
      for (let dy = 8; dy >= -16; dy--) {
        const y = py + dy
        if (y < 2) break
        if (this.standable(x, y, z) && !this.world.skyExposed(x, y, z)) {
          spot = { y, dark: true }
          break
        }
      }
    }
    if (!spot) {
      const top = this.world.topY(x, z)
      if (top < 0) return
      if (this.standable(x, top + 1, z)) spot = { y: top + 1, dark: !this.isDay }
    }
    if (!spot) return

    for (const q of players) {
      const dx = q.x - x
      const dz = q.z - z
      if (dx * dx + dz * dz < 16 * 16) return
    }

    let type: MobTypeId
    if (spot.dark) {
      if (hostile >= this.options.maxHostile) return
      if (this.torchNear(x, spot.y, z)) return
      const h = this.random()
      type = h < 0.45 ? MobType.zombie : h < 0.8 ? MobType.skeleton : MobType.creeper
    } else {
      if (!this.isDay || passive >= this.options.maxPassive) return
      if (this.world.getBlock(x, spot.y - 1, z) !== B.grass_block) return
      const s = this.random()
      type = s < 0.34 ? MobType.cow : s < 0.67 ? MobType.pig : MobType.sheep
    }
    const def = MOB_DEFS[type]
    this.mobs.set(this.nextId, {
      id: this.nextId++,
      type,
      x: x + 0.5,
      y: spot.y,
      z: z + 0.5,
      ry: this.random() * Math.PI * 2,
      vy: 0,
      health: def.health,
      dx: 0,
      dz: 0,
      moveTimer: this.random() * 2,
      target: null,
      fleeTimer: 0,
      attackCd: 0,
      fuse: 0,
      hurtAt: -10,
      burning: false,
      burnTimer: 0,
      bornAt: this.time
    })
  }

  private despawnFar(players: SimPlayer[]) {
    const limit = this.options.despawnDistance * this.options.despawnDistance
    for (const [id, m] of this.mobs) {
      let near = false
      for (const p of players) {
        const dx = p.x - m.x
        const dz = p.z - m.z
        if (dx * dx + dz * dz < limit) {
          near = true
          break
        }
      }
      if (!near) this.mobs.delete(id)
    }
  }

  // ------------------------------------------------------------ mob ai

  private nearest(mob: Mob, players: SimPlayer[], range: number) {
    let best: SimPlayer | null = null
    let bestD = range * range
    for (const p of players) {
      const dx = p.x - mob.x
      const dz = p.z - mob.z
      const d = dx * dx + dz * dz
      if (d < bestD) {
        bestD = d
        best = p
      }
    }
    return best
  }

  private tickMob(mob: Mob, dt: number, players: SimPlayer[]) {
    const def = MOB_DEFS[mob.type]
    if (mob.attackCd > 0) mob.attackCd -= dt
    if (mob.fleeTimer > 0) mob.fleeTimer -= dt

    // undead burn in daylight under open sky (1 damage per second)
    mob.burning = def.undead && this.isDay && this.world.skyExposed(Math.floor(mob.x), Math.floor(mob.y + 1), Math.floor(mob.z))
    if (mob.burning) {
      mob.burnTimer += dt
      if (mob.burnTimer >= 1) {
        mob.burnTimer = 0
        mob.health -= 1
        mob.hurtAt = this.time
        if (mob.health <= 0) {
          this.kill(mob)
          return
        }
      }
    }

    let moveX = 0
    let moveZ = 0
    let speed = def.speed

    if (def.hostile) {
      let target = mob.target ? players.find(p => p.id === mob.target) ?? null : null
      if (!target || dist2(mob, target) > 24 * 24) target = this.nearest(mob, players, 16)
      mob.target = target?.id ?? null

      if (target) {
        const dx = target.x - mob.x
        const dz = target.z - mob.z
        const d = Math.hypot(dx, dz)
        mob.ry = Math.atan2(dx, dz)
        const feetDy = target.y - EYE_HEIGHT - mob.y

        if (mob.type === MobType.zombie) {
          if (d > 1.3) {
            moveX = dx / d
            moveZ = dz / d
          } else if (mob.attackCd <= 0 && Math.abs(feetDy) <= 2) {
            mob.attackCd = 1
            this.events.onHurt(target.id, def.attack, mob.x, mob.z)
          }
        } else if (mob.type === MobType.skeleton) {
          if (d > 9) {
            moveX = dx / d
            moveZ = dz / d
          } else if (d < 5) {
            moveX = -dx / d
            moveZ = -dz / d
            speed *= 0.7
          }
          if (d <= 15 && mob.attackCd <= 0 && this.canSee(mob, target)) {
            mob.attackCd = 2
            const fy = mob.y + 1.5
            this.events.onArrow(mob.x, fy, mob.z, target.x, target.y - 0.4, target.z)
            if (this.random() < 0.75) this.arrows.push({ at: this.time + d / 30, playerId: target.id, amount: def.attack, x: mob.x, z: mob.z })
          }
        } else if (mob.type === MobType.creeper) {
          if (d > 2.5 && mob.fuse <= 0) {
            moveX = dx / d
            moveZ = dz / d
          }
          if (d <= 3 && Math.abs(feetDy) <= 3) {
            mob.fuse = Math.min(1, mob.fuse + dt / CREEPER_FUSE)
            if (mob.fuse >= 1) {
              this.explode(mob, players)
              return
            }
          } else if (d > 6 && mob.fuse > 0) {
            mob.fuse = Math.max(0, mob.fuse - dt / CREEPER_FUSE)
          }
        }
      } else {
        mob.fuse = 0
        this.wander(mob, dt)
        moveX = mob.dx
        moveZ = mob.dz
      }
    } else if (mob.fleeTimer > 0 && mob.target) {
      const t = players.find(p => p.id === mob.target)
      if (t) {
        const dx = mob.x - t.x
        const dz = mob.z - t.z
        const d = Math.hypot(dx, dz) || 1
        moveX = dx / d
        moveZ = dz / d
        speed *= 1.6
        mob.ry = Math.atan2(moveX, moveZ)
      }
    } else {
      this.wander(mob, dt)
      moveX = mob.dx
      moveZ = mob.dz
    }

    if (moveX || moveZ) {
      const ok = this.moveTo(mob, mob.x + moveX * speed * dt, mob.z + moveZ * speed * dt, false)
      if (!ok) mob.moveTimer = 0
      else if (!def.hostile || !mob.target) mob.ry = Math.atan2(moveX, moveZ)
    }

    // gravity onto the block below
    const ground = this.world.groundY(Math.floor(mob.x), Math.floor(mob.z), mob.y + 0.5) + 1
    if (mob.y > ground + 0.01) {
      mob.vy -= GRAVITY * dt
      mob.y = Math.max(ground, mob.y + mob.vy * dt)
    } else {
      mob.y = ground
      mob.vy = 0
    }
    if (mob.y < -20) this.mobs.delete(mob.id)
  }

  /** line of sight from the mob's head to the player's eye (skeletons) */
  private canSee(mob: Mob, p: SimPlayer) {
    const sx = mob.x
    const sy = mob.y + 1.6
    const sz = mob.z
    const dx = p.x - sx
    const dy = p.y - sy
    const dz = p.z - sz
    const len = Math.hypot(dx, dy, dz)
    const steps = Math.ceil(len * 2)
    for (let i = 1; i < steps; i++) {
      const t = i / steps
      if (this.world.isSolid(Math.floor(sx + dx * t), Math.floor(sy + dy * t), Math.floor(sz + dz * t))) return false
    }
    return true
  }

  private wander(mob: Mob, dt: number) {
    mob.moveTimer -= dt
    if (mob.moveTimer <= 0) {
      if (mob.dx || mob.dz) {
        mob.dx = mob.dz = 0
        mob.moveTimer = 1 + this.random() * 3
      } else {
        const a = this.random() * Math.PI * 2
        mob.dx = Math.cos(a)
        mob.dz = Math.sin(a)
        mob.moveTimer = 1 + this.random() * 2
      }
    }
  }

  /** Move with a 1-block step up; no walls, no liquids, no deep drops (unless knocked back). */
  private moveTo(mob: Mob, nx: number, nz: number, knockback: boolean) {
    const bx = Math.floor(nx)
    const bz = Math.floor(nz)
    const feet = Math.floor(mob.y + 0.01)
    const ground = this.world.groundY(bx, bz, feet + 1) + 1
    if (ground - mob.y > 1.05) return false // wall
    if (!knockback && mob.y - ground > 3.5 && !mob.target) return false // cliff
    if (ground > mob.y + 0.05 && this.world.isSolid(bx, ground + 1, bz)) return false // no headroom
    const standOn = Math.max(feet, ground)
    if (LIQUID[this.world.getBlock(bx, standOn, bz)] || LIQUID[this.world.getBlock(bx, ground - 1, bz)]) return false
    if (this.world.isSolid(bx, standOn, bz) || this.world.isSolid(bx, standOn + 1, bz)) return false
    mob.x = nx
    mob.z = nz
    if (ground > mob.y) mob.y = ground
    return true
  }

  private explode(mob: Mob, players: SimPlayer[]) {
    this.mobs.delete(mob.id)
    const cx = Math.floor(mob.x)
    const cy = Math.floor(mob.y + 0.5)
    const cz = Math.floor(mob.z)
    const r = CREEPER_RADIUS
    const blocks: { x: number; y: number; z: number; type: number }[] = []
    for (let x = -r; x <= r; x++)
      for (let y = -r; y <= r; y++)
        for (let z = -r; z <= r; z++) {
          if (x * x + y * y + z * z > r * r + 0.5) continue
          const type = this.world.getBlock(cx + x, cy + y, cz + z)
          if (type === B.air || type === B.bedrock || type === B.unloaded || LIQUID[type]) continue
          if (this.random() < 0.1) continue
          blocks.push({ x: cx + x, y: cy + y, z: cz + z, type })
        }
    for (const p of players) {
      const dx = p.x - mob.x
      const dy = p.y - EYE_HEIGHT / 2 - mob.y
      const dz = p.z - mob.z
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz)
      if (d < 6) this.events.onHurt(p.id, Math.round((1 - d / 6) * 30), mob.x, mob.z)
    }
    this.events.onExplosion(mob.x, mob.y, mob.z, blocks)
  }

  private kill(mob: Mob) {
    this.mobs.delete(mob.id)
    const def = MOB_DEFS[mob.type]
    const stacks: { id: string; count: number }[] = []
    for (const d of def.drops) {
      const n = d.min + Math.floor(this.random() * (d.max - d.min + 1))
      if (n > 0) stacks.push({ id: d.id, count: n })
    }
    this.spawnItems(mob.x, mob.y + 0.5, mob.z, stacks, 0.3)
  }

  // ------------------------------------------------------------ items

  private tickItems(dt: number, players: SimPlayer[]) {
    for (const [id, it] of this.items) {
      if (this.time - it.bornAt > ITEM_LIFETIME) {
        this.items.delete(id)
        continue
      }
      const ground = this.world.groundY(Math.floor(it.x), Math.floor(it.z), it.y + 0.3) + 1
      if (it.y > ground + 0.01 || it.vy > 0) {
        it.vy -= GRAVITY * dt
        it.y = Math.max(ground, it.y + it.vy * dt)
      } else {
        it.y = ground
        it.vy = 0
      }
      if (this.time < it.pickupAt) continue
      for (const p of players) {
        const dx = p.x - it.x
        const dz = p.z - it.z
        // Java: player box grown by 1 block sideways; a little extra downwards so
        // drops that fell into a freshly dug hole next to the player are collected
        const feet = p.y - EYE_HEIGHT
        if (dx * dx + dz * dz < 1.6 * 1.6 && it.y + 0.25 > feet - 1.05 && it.y < feet + 2.3) {
          this.items.delete(id)
          this.events.onPickup(p.id, it.item, it.count)
          break
        }
      }
    }
  }
}

const dist2 = (a: { x: number; z: number }, b: { x: number; z: number }) => {
  const dx = a.x - b.x
  const dz = a.z - b.z
  return dx * dx + dz * dz
}
