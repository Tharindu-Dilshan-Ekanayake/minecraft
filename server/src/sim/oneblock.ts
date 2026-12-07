/**
 * One Block mode: a void world (worldgen GEN_VOID) where each player has an island that starts as a
 * single block on a small wooden platform. Broken, the block comes straight back as something else: what, depends on the island's
 * phase (content/data/oneblock.ts), which moves on by blocks broken. Now and then the block is a chest
 * (that phase's loot), now and then a creature comes with it; each phase finished leaves a reward
 * chest beside the block (the loot of the phase to come) and the next begins with a wave of its
 * monsters. After the last phase the Void Wyrm comes to circle the island; once it falls the phases
 * begin again (a new cycle, bigger waves). This module keeps the islands and rolls
 * what comes next; GameSession puts it into the world (blocks, chests, creatures, waves).
 *
 * Single player has one island (owner ''); in multiplayer every player gets their own, ISLE_GAP
 * blocks apart on a square spiral round (0, 0), by their player key.
 */
import { BLOCK_DEFS, B } from './blocks.ts'
import { MobType, type MobTypeId } from './mobs.ts'
import { VOID_ISLE_Y } from './worldgen.ts'
import { HEIGHT } from './constants.ts'
import { ONEBLOCK_PHASES, ONEBLOCK_WYRM_STAGE, type OneBlockPhase } from './content/data/oneblock.ts'
import { LOOT_REGISTRY } from './content/index.ts'
import { ISLE_TRADES } from './content/data/townsfolk.ts'

/** blocks between two islands (far past every view distance) */
export const ISLE_GAP = 256
/** an island block's height */
export const ISLE_Y = VOID_ISLE_Y
/**
 * a new island's wooden platform: oak planks a level under the block, this far round it (5 x 5), the
 * block on its middle one: room to stand beside the block and to start building
 */
export const PLATFORM_RADIUS = 2
/** the stage index of the Void Wyrm (after the last phase) */
export const WYRM_STAGE = ONEBLOCK_PHASES.length
/** a chest never comes within this many blocks of the last one */
const CHEST_GAP = 5
/** a share of a phase's weights under this is a rare block (a "lucky" sparkle) */
const RARE_SHARE = 0.025

/**
 * where a phase's reward chest may go round an island's block (offsets), group by group: the ring next
 * to it at the block's own level, then a level up (on a floor built round the block), then the rings
 * further out (to 3) the same way, and a level down only after all that. Each group nearest first (the
 * sides before the corners).
 */
export const REWARD_CELLS: [number, number, number][][] = []
for (const [r, dy] of [[1, 0], [1, 1], [2, 0], [2, 1], [3, 0], [3, 1], [1, -1], [2, -1], [3, -1]]) {
  const group: [number, number, number][] = []
  for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) if (Math.max(Math.abs(dx), Math.abs(dz)) === r) group.push([dx, dy, dz])
  group.sort((a, b) => a[0] ** 2 + a[2] ** 2 - (b[0] ** 2 + b[2] ** 2))
  REWARD_CELLS.push(group)
}

/** island slots: rings round (0, 0), ring by ring (1089 of them) */
const SLOTS: [number, number][] = []
for (let r = 0; r <= 16; r++) {
  const ring: [number, number][] = []
  for (let gx = -r; gx <= r; gx++) for (let gz = -r; gz <= r; gz++) if (Math.max(Math.abs(gx), Math.abs(gz)) === r) ring.push([gx, gz])
  ring.sort((a, b) => Math.atan2(a[1], a[0]) - Math.atan2(b[1], b[0]))
  SLOTS.push(...ring)
}
export const ISLE_SLOTS = SLOTS.length

/** where slot n's block is */
export const slotCell = (n: number): [number, number, number] => {
  const [gx, gz] = SLOTS[n] ?? [0, 0]
  // (| 0: slot 0 would be -0)
  return [(gx * ISLE_GAP) | 0, ISLE_Y, (gz * ISLE_GAP) | 0]
}

/** could (x, y, z) be an island's block (a browser's guess: it then waits for the world to say what comes) */
export const isIsleCell = (x: number, y: number, z: number) => y === ISLE_Y && x % ISLE_GAP === 0 && z % ISLE_GAP === 0

/** block name -> id (coloured blocks are not in B) */
const BLOCK_ID = new Map<string, number>()
for (const d of BLOCK_DEFS) if (d && d.name) BLOCK_ID.set(d.name, d.id)

type Phase = {
  data: OneBlockPhase
  blocks: { id: number; w: number; rare: boolean }[]
  total: number
  mobs: { type: MobTypeId; w: number }[]
  mobTotal: number
  wave: [MobTypeId, number][]
}
const mobId = (name: string) => (MobType as Record<string, MobTypeId>)[name]
const PHASES: Phase[] = ONEBLOCK_PHASES.map(data => {
  const total = data.blocks.reduce((s, [, w]) => s + w, 0)
  const blocks = data.blocks.filter(([n]) => BLOCK_ID.has(n)).map(([n, w]) => ({ id: BLOCK_ID.get(n)!, w, rare: w / total < RARE_SHARE }))
  const mobs = (data.mobs ?? []).filter(([n]) => mobId(n) !== undefined).map(([n, w]) => ({ type: mobId(n), w }))
  return {
    data,
    blocks,
    total: blocks.reduce((s, b) => s + b.w, 0),
    mobs,
    mobTotal: mobs.reduce((s, m) => s + m.w, 0),
    wave: (data.wave ?? []).filter(([n]) => mobId(n) !== undefined).map(([n, c]) => [mobId(n), c])
  }
})
/** what the block is while the Wyrm circles: the Drift's */
const phaseOf = (stage: number) => PHASES[Math.min(stage, PHASES.length - 1)]

/** every name in the phases that is not a block, creature or loot table (empty: all good) */
export const oneBlockProblems = () => {
  const out: string[] = []
  for (const p of ONEBLOCK_PHASES) {
    for (const [n] of p.blocks) if (!BLOCK_ID.has(n)) out.push(`${p.id}: no block ${n}`)
    for (const n of p.opening ?? []) if (n !== 'chest' && !BLOCK_ID.has(n)) out.push(`${p.id}: opening has no block ${n}`)
    for (const [n] of p.mobs ?? []) if (mobId(n) === undefined) out.push(`${p.id}: no creature ${n}`)
    for (const [n] of p.wave ?? []) if (mobId(n) === undefined) out.push(`${p.id}: no wave creature ${n}`)
    if (!LOOT_REGISTRY.has(p.chest)) out.push(`${p.id}: no loot table ${p.chest}`)
  }
  if (!LOOT_REGISTRY.has('oneblock/victory')) out.push('no loot table oneblock/victory')
  return out
}

/** a stage's name, colour and length (0: it lasts until the Wyrm falls) */
export const stageInfo = (stage: number) =>
  stage >= WYRM_STAGE ? { ...ONEBLOCK_WYRM_STAGE, length: 0 } : { id: PHASES[stage].data.id, name: PHASES[stage].data.name, color: PHASES[stage].data.color, length: PHASES[stage].data.length }

export type Island = {
  /** the player key it belongs to ('' in single player) */
  owner: string
  slot: number
  x: number
  y: number
  z: number
  /** blocks broken, all told */
  breaks: number
  /** the phase (index; WYRM_STAGE: the Wyrm) and blocks broken in it */
  stage: number
  inStage: number
  /** 1, then one more each time the Wyrm falls */
  cycle: number
  /** the last block that came (id; 0 none) and whether it was a rare one */
  last: number
  rare: boolean
  /** times the player was fetched back from the void */
  recoveries: number
  /** blocks since the last chest */
  sinceChest: number
}

/**
 * where a player stands on an island (feet): the first open spot up its block's column (two free
 * cells over something solid), else just on top of the block
 */
export const isleStand = (solidAt: (x: number, y: number, z: number) => boolean, isle: { x: number; y: number; z: number }) => {
  for (let y = isle.y + 1; y < HEIGHT - 1; y++)
    if (solidAt(isle.x, y - 1, isle.z) && !solidAt(isle.x, y, isle.z) && !solidAt(isle.x, y + 1, isle.z)) return { x: isle.x + 0.5, y, z: isle.z + 0.5 }
  return { x: isle.x + 0.5, y: isle.y + 1, z: isle.z + 0.5 }
}

/**
 * what happened on an island, for its owner's panel (and sounds): a new block (a chest, a rare one,
 * a creature with it), a new phase (a reward chest for the last, its wave), the Wyrm (come, come back, fallen),
 * a fetch back from the void, the block put back (Repair; fine: there was nothing to put back)
 */
export type IsleNews = 'block' | 'chest' | 'lucky' | 'mob' | 'phase' | 'wyrm' | 'wyrm_back' | 'victory' | 'recover' | 'repair' | 'fine' | 'trader' | null

/**
 * The Skyfarer, a trader who lands on islands (session.ts isleTraders): his first visit this long after
 * the first phase is done, how long he stays, then the wait for the next (s)
 */
export const SKYFARER_FIRST = 45
export const SKYFARER_STAYS = 300
export const SKYFARER_GAP = 360
export const SKYFARER_GAP_EXTRA = 240
/**
 * what he brings to an island in phase `stage` (indexes into ISLE_TRADES, in its order): up to 6 of the
 * trades open by then, two of them from the newest phases; after the first cycle, any of them
 */
export const skyfarerWares = (stage: number, cycle: number, random: () => number) => {
  const top = cycle > 1 ? 10 : Math.max(1, Math.min(10, stage))
  const open: number[] = []
  for (let i = 0; i < ISLE_TRADES.length; i++) if (ISLE_TRADES[i].lv <= top) open.push(i)
  const take = (from: number[], n: number) => {
    const out: number[] = []
    const pool = [...from]
    while (out.length < n && pool.length) out.push(pool.splice(Math.floor(random() * pool.length), 1)[0])
    return out
  }
  const newest = take(open.filter(i => ISLE_TRADES[i].lv >= Math.min(stage, 10) - 1), 2)
  const rest = take(open.filter(i => !newest.includes(i)), 6 - newest.length)
  return [...newest, ...rest].sort((a, b) => a - b)
}

/**
 * what an island's browser is told (and its panel shows). w only comes with the news of a phase
 * finished or the Wyrm fallen: 1 the reward chest is beside the block, 2 no room, its loot dropped on it
 */
export type IslandView = { x: number; y: number; z: number; b: number; s: number; i: number; c: number; l: number; r: number; rr: boolean; w?: 1 | 2 }
export const islandView = (i: Island): IslandView => ({ x: i.x, y: i.y, z: i.z, b: i.breaks, s: i.stage, i: i.inStage, c: i.cycle, l: i.last, r: i.recoveries, rr: i.rare })

/** what comes after a break */
export type IsleRoll = {
  /** the new block (a chest: B.chest_n) */
  block: number
  /** its loot table when it is a chest */
  chest: string | null
  /** a creature that comes with it (on top) */
  mob: MobTypeId | null
  rare: boolean
  /** a new stage began (its index) */
  stage: number | null
  /** the monsters coming with the new stage */
  wave: [MobTypeId, number][]
  /** the Wyrm's stage began */
  wyrm: boolean
  /** a phase was finished: its reward chest's loot table (the chest goes beside the block) */
  reward: string | null
}

type SavedIsle = { o: string; s: number; b: number; st: number; i: number; c: number; l: number; r: number; sc: number }

export class OneBlock {
  /** islands by owner */
  readonly islands = new Map<string, Island>()
  /** islands by their block's cell ("x,y,z") */
  private readonly cells = new Map<string, Island>()

  constructor(private readonly random: () => number = Math.random) {}

  /** the island whose block is at (x, y, z) */
  atCell(x: number, y: number, z: number) {
    return isIsleCell(x, y, z) ? this.cells.get(`${x},${y},${z}`) : undefined
  }

  /** an owner's island, made in the next free slot when they have none (null: no slot left) */
  ensure(owner: string): { isle: Island; made: boolean } | null {
    const had = this.islands.get(owner)
    if (had) return { isle: had, made: false }
    const used = new Set([...this.islands.values()].map(i => i.slot))
    let slot = 0
    while (used.has(slot)) slot++
    if (slot >= ISLE_SLOTS) return null
    return { isle: this.add(owner, slot), made: true }
  }

  private add(owner: string, slot: number, from?: Partial<Island>) {
    const [x, y, z] = slotCell(slot)
    const isle: Island = {
      owner,
      slot,
      x,
      y,
      z,
      breaks: 0,
      stage: 0,
      inStage: 0,
      cycle: 1,
      last: B.grass_block,
      rare: false,
      recoveries: 0,
      sinceChest: 0,
      ...from
    }
    this.islands.set(owner, isle)
    this.cells.set(`${x},${y},${z}`, isle)
    return isle
  }

  /** the block a new island starts with */
  static readonly FIRST_BLOCK = B.grass_block
  /** what its platform is made of */
  static readonly PLATFORM_BLOCK = B.oak_planks

  /** the island's block was broken: count it, move the phase on, and say what comes now */
  roll(isle: Island): IsleRoll {
    isle.breaks++
    isle.inStage++
    isle.sinceChest++
    const out: IsleRoll = { block: B.grass_block, chest: null, mob: null, rare: false, stage: null, wave: [], wyrm: false, reward: null }
    // the phase is done: a reward chest for it (the loot of the phase to come; the Drift's, a bow and
    // arrows among it, for the Wyrm), and the next begins with its wave; the block is the new phase's
    if (isle.stage < WYRM_STAGE && isle.inStage >= PHASES[isle.stage].data.length) {
      isle.stage++
      isle.inStage = 0
      isle.sinceChest = 0
      out.stage = isle.stage
      out.wyrm = isle.stage === WYRM_STAGE
      const p = phaseOf(isle.stage)
      out.reward = p.data.chest
      // bigger each cycle (up to 3 more of each kind)
      if (!out.wyrm) out.wave = p.wave.map(([t, n]) => [t, n + Math.min(3, isle.cycle - 1)])
    }
    const p = phaseOf(isle.stage)
    // the tutorial's sure start
    const opening = isle.cycle === 1 && isle.stage === 0 ? p.data.opening : undefined
    if (opening && isle.inStage <= opening.length) {
      const name = opening[isle.inStage - 1]
      if (name === 'chest') {
        out.block = B.chest_n
        out.chest = p.data.chest
        isle.sinceChest = 0
      } else out.block = BLOCK_ID.get(name) ?? B.grass_block
    } else if (p.data.chestChance > 0 && isle.sinceChest >= CHEST_GAP && this.random() < p.data.chestChance) {
      out.block = B.chest_n
      out.chest = p.data.chest
      isle.sinceChest = 0
    } else {
      let r = this.random() * p.total
      const pick = p.blocks.find(b => (r -= b.w) < 0) ?? p.blocks[0]
      out.block = pick.id
      out.rare = pick.rare
      if (p.mobTotal > 0 && this.random() < (p.data.mobChance ?? 0)) {
        let m = this.random() * p.mobTotal
        out.mob = (p.mobs.find(c => (m -= c.w) < 0) ?? p.mobs[0]).type
      }
    }
    isle.last = out.block
    isle.rare = out.rare
    return out
  }

  /** an island let go (a guest left: nothing of theirs is kept); its blocks stay where they are */
  forget(owner: string) {
    const isle = this.islands.get(owner)
    if (!isle) return
    this.islands.delete(owner)
    this.cells.delete(`${isle.x},${isle.y},${isle.z}`)
  }

  /** a block for an island's empty cell (blown up, pushed away, Repair): the phase's, not counted as a break */
  refill(isle: Island) {
    const p = phaseOf(isle.stage)
    let r = this.random() * p.total
    const pick = p.blocks.find(b => (r -= b.w) < 0) ?? p.blocks[0]
    isle.last = pick.id
    isle.rare = false
    return pick.id
  }

  /** the Wyrm fell over the island: the phases begin again, one cycle on */
  victory(isle: Island) {
    isle.cycle++
    isle.stage = 1
    isle.inStage = 0
  }

  toJSON() {
    return {
      v: 1,
      isles: [...this.islands.values()].map(
        (i): SavedIsle => ({ o: i.owner, s: i.slot, b: i.breaks, st: i.stage, i: i.inStage, c: i.cycle, l: i.last, r: i.recoveries, sc: i.sinceChest })
      )
    }
  }

  /** islands from a save (anything odd is left out) */
  load(data: unknown) {
    this.islands.clear()
    this.cells.clear()
    const list = (data as { isles?: unknown } | null)?.isles
    if (!Array.isArray(list)) return
    const int = (v: unknown, lo: number, hi: number, d: number) => (Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi ? (v as number) : d)
    const slots = new Set<number>()
    for (const d of list.slice(0, ISLE_SLOTS) as Partial<SavedIsle>[]) {
      if (!d || typeof d.o !== 'string' || d.o.length > 64 || this.islands.has(d.o)) continue
      const slot = int(d.s, 0, ISLE_SLOTS - 1, -1)
      if (slot < 0 || slots.has(slot)) continue
      slots.add(slot)
      this.add(d.o, slot, {
        breaks: int(d.b, 0, 1e9, 0),
        stage: int(d.st, 0, WYRM_STAGE, 0),
        inStage: int(d.i, 0, 1e6, 0),
        cycle: int(d.c, 1, 1e4, 1),
        last: int(d.l, 0, 65535, B.grass_block),
        recoveries: int(d.r, 0, 1e9, 0),
        sinceChest: int(d.sc, 0, 1e6, 0)
      })
    }
  }
}
