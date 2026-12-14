/**
 * Achievements: milestones a player reaches once (the first log, a night slept through, the Void Wyrm
 * slain...). Kept per account on this device (localStorage, the save scope: a Boxity user or the
 * guest), in single player and multiplayer alike; a banner and a chime when one is reached (main.ts).
 *
 * What counts comes from what the game already knows: the items ever held (Inventory.seen), blocks
 * placed and broken (the controls), where the player stands (once a second), the mornings slept into,
 * trades, and `feat` events the shared sim sends (a kill, a taming, a fallen star reached, a job
 * done). Nothing here changes play: a missed note only delays a banner.
 */
import { MobType } from '../../../server/src/sim/mobs.ts'
import { CINDER_MIN_X } from '../../../server/src/sim/cinder.ts'
import { DRIFT_MIN_Z } from '../../../server/src/sim/drift.ts'
import { SKY_MAX_X } from '../../../server/src/sim/skylands.ts'

export type Feat = {
  id: string
  name: string
  text: string
  /** the item drawn beside it */
  icon: string
  /** a counter and its goal (progress shown on the list) */
  count?: [string, number]
}

export const FEATS: Feat[] = [
  { id: 'first_log', name: 'Timber', text: 'Take your first log', icon: 'oak_log' },
  { id: 'bench', name: 'Workshop', text: 'Make a crafting table', icon: 'crafting_table' },
  { id: 'pickaxe', name: 'Digging In', text: 'Get your first pickaxe', icon: 'wooden_pickaxe' },
  { id: 'furnace', name: 'Hot Stuff', text: 'Build a furnace', icon: 'furnace' },
  { id: 'torch', name: 'Let There Be Light', text: 'Make a torch', icon: 'torch' },
  { id: 'bread', name: 'Baker', text: 'Bake bread', icon: 'bread' },
  { id: 'morning', name: 'Sweet Dreams', text: 'Sleep through a night', icon: 'bed' },
  { id: 'iron', name: 'Iron Age', text: 'Smelt an iron ingot', icon: 'iron_ingot' },
  { id: 'armour', name: 'Suited Up', text: 'Get an iron chestplate', icon: 'iron_chestplate' },
  { id: 'bow', name: 'Archer', text: 'Make a bow', icon: 'bow' },
  { id: 'monster', name: 'Night Watch', text: 'Slay your first monster', icon: 'iron_sword' },
  { id: 'hunter', name: 'Monster Hunter', text: 'Slay 100 monsters', icon: 'diamond_sword', count: ['kills', 100] },
  { id: 'pet', name: 'Best Friend', text: 'Tame a wolf, a cat or a horse', icon: 'bone' },
  { id: 'jade', name: 'First Jade', text: 'Earn a piece of jade', icon: 'jade' },
  { id: 'trader', name: 'Good Business', text: 'Trade 10 times with townsfolk', icon: 'jade_block', count: ['trades', 10] },
  { id: 'jobs', name: 'Helping Hand', text: 'Finish 5 jobs for townsfolk', icon: 'wheat', count: ['jobs', 5] },
  { id: 'builder', name: 'Builder', text: 'Place 500 blocks', icon: 'stone_bricks', count: ['placed', 500] },
  { id: 'architect', name: 'Architect', text: 'Place 5,000 blocks', icon: 'glass', count: ['placed', 5000] },
  { id: 'miner', name: 'Tunneller', text: 'Break 2,000 blocks', icon: 'iron_pickaxe', count: ['broken', 2000] },
  { id: 'walker', name: 'Wanderer', text: 'Walk 10 km', icon: 'saddle', count: ['walked', 10000] },
  { id: 'diamond', name: 'Sparkle', text: 'Find a diamond', icon: 'diamond' },
  { id: 'diamond_pick', name: 'Master Miner', text: 'Make a diamond pickaxe', icon: 'diamond_pickaxe' },
  { id: 'sky', name: 'Sky High', text: 'Stand higher than 120', icon: 'glider_wings' },
  { id: 'deep', name: 'Deep Down', text: 'Go below height 8', icon: 'lantern' },
  { id: 'cinder', name: 'Into the Cinderlands', text: 'Enter the Cinderlands', icon: 'spark_lamp' },
  { id: 'drift', name: 'Adrift', text: 'Reach the Drift', icon: 'void_pearl' },
  // players' asks (2026-12): the Skylands and the realms' gems
  { id: 'skylands', name: 'Above the Clouds', text: 'Reach the Skylands', icon: 'sky_gate' },
  { id: 'skymond', name: 'Sky Gem', text: 'Find skymond', icon: 'skymond' },
  { id: 'cinderinum', name: 'Born of Fire', text: 'Find cinderinum', icon: 'cinderinum' },
  { id: 'wyrm', name: 'Wyrmslayer', text: 'Slay the Void Wyrm', icon: 'diamond_block' },
  { id: 'star', name: 'Star Catcher', text: 'Reach a fallen star first', icon: 'star_beacon' },
  { id: 'isle_phase', name: 'Island Pioneer', text: 'Finish a phase of your One Block island', icon: 'grass_block' },
  { id: 'isle_epic', name: 'Treasure Island', text: 'Find an epic chest on your One Block island', icon: 'chest' },
  { id: 'isle_cycle', name: 'Full Circle', text: 'Bring down the Void Wyrm over your island', icon: 'wyrm_egg' },
  { id: 'streak', name: 'Regular', text: 'Play 7 days in a row', icon: 'cooked_beef' }
]

/** feats reached by ever holding an item */
const BY_ITEM: Record<string, string> = {
  first_log: 'oak_log',
  bench: 'crafting_table',
  pickaxe: 'wooden_pickaxe',
  furnace: 'furnace',
  torch: 'torch',
  bread: 'bread',
  iron: 'iron_ingot',
  armour: 'iron_chestplate',
  bow: 'bow',
  jade: 'jade',
  diamond: 'diamond',
  diamond_pick: 'diamond_pickaxe',
  skymond: 'skymond',
  cinderinum: 'cinderinum'
}
/** any log, any pickaxe does for those two */
const ITEM_FAMILY: Record<string, RegExp> = { first_log: /_log$/, pickaxe: /_pickaxe$/ }

const MONSTERS = new Set<number>([
  MobType.zombie, MobType.skeleton, MobType.boomer, MobType.spider, MobType.gloop, MobType.small_gloop, MobType.mummy, MobType.frost_skeleton,
  MobType.cinderwisp, MobType.wailer, MobType.ember_gloop, MobType.small_ember_gloop, MobType.ashen_husk, MobType.hollow, MobType.marauder,
  MobType.brute, MobType.hexer, MobType.hag, MobType.tusker, MobType.voidstalker, MobType.void_wyrm, MobType.ashen_revenant
])

type Saved = { done: Record<string, number>; n: Record<string, number> }
const KEY = 'minebuild-feats:'

export default class Achievements {
  /** a feat just reached (the banner, the chime) */
  onUnlock: ((feat: Feat) => void) | null = null
  /** Creative: everything is free, so only the exploration feats count there */
  creative = false
  private scope: () => string
  private loaded = ''
  private data: Saved = { done: {}, n: {} }
  private lastX = NaN
  private lastZ = NaN
  private dirty = false

  constructor(scope: () => string) {
    this.scope = scope
  }

  /** the saved record of the account playing now (read again when the account changes) */
  private load() {
    const s = this.scope()
    if (s === this.loaded) return this.data
    this.loaded = s
    this.data = { done: {}, n: {} }
    try {
      const raw = localStorage.getItem(KEY + s)
      if (raw) {
        const j = JSON.parse(raw) as Partial<Saved>
        if (j.done && typeof j.done === 'object') this.data.done = j.done
        if (j.n && typeof j.n === 'object') this.data.n = j.n
      }
    } catch {
      /* no storage: nothing is kept */
    }
    return this.data
  }

  private save() {
    if (!this.dirty) return
    this.dirty = false
    try {
      localStorage.setItem(KEY + this.loaded, JSON.stringify(this.data))
    } catch {
      /* full or blocked: the feats of this session are lost at the next visit */
    }
  }

  has(id: string) {
    return id in this.load().done
  }

  /** when each was reached (ms since the epoch) */
  doneAt(id: string) {
    return this.load().done[id]
  }

  /** a counter's value */
  count(name: string) {
    return this.load().n[name] ?? 0
  }

  /** how many of all */
  get total() {
    const d = this.load().done
    return FEATS.reduce((n, f) => n + (f.id in d ? 1 : 0), 0)
  }

  private unlock(id: string) {
    const d = this.load()
    if (id in d.done) return
    const feat = FEATS.find(f => f.id === id)
    if (!feat) return
    d.done[id] = Date.now()
    this.dirty = true
    this.save()
    this.onUnlock?.(feat)
  }

  private add(name: string, by: number) {
    const d = this.load()
    d.n[name] = (d.n[name] ?? 0) + by
    this.dirty = true
    for (const f of FEATS) if (f.count && f.count[0] === name && d.n[name] >= f.count[1]) this.unlock(f.id)
  }

  /** the items ever held (Inventory.seen): the feats for having one */
  items(seen: Iterable<string>) {
    if (this.creative) return
    const d = this.load()
    const left = Object.keys(BY_ITEM).filter(id => !(id in d.done))
    if (!left.length) return
    for (const item of seen) {
      for (const id of left) {
        const fam = ITEM_FAMILY[id]
        if (item === BY_ITEM[id] || (fam && fam.test(item))) this.unlock(id)
      }
    }
  }

  /**
   * Something happened: 'kill' / 'tame' a creature (type), 'place' / 'break' a block, 'morning' slept
   * into, 'trade' done, 'job' finished, 'star' reached first, 'streak' of days (the count).
   */
  note(kind: string, what: number | string = 0) {
    if (this.creative && kind !== 'morning' && kind !== 'star' && kind !== 'streak') return
    switch (kind) {
      case 'kill': {
        const type = Number(what)
        if (type === MobType.void_wyrm) this.unlock('wyrm')
        if (MONSTERS.has(type)) {
          this.unlock('monster')
          this.add('kills', 1)
        }
        break
      }
      case 'tame':
        this.unlock('pet')
        break
      case 'place':
        this.add('placed', 1)
        break
      case 'break':
        this.add('broken', 1)
        break
      case 'morning':
        this.unlock('morning')
        break
      case 'trade':
        this.add('trades', 1)
        break
      case 'job':
        this.add('jobs', 1)
        break
      case 'star':
        this.unlock('star')
        break
      case 'streak':
        if (Number(what) >= 7) this.unlock('streak')
        break
      // One Block: a phase finished, an epic chest, the Wyrm fallen over the island
      case 'isle':
        if (what === 'phase' || what === 'epic' || what === 'cycle') this.unlock(`isle_${what}`)
        break
    }
    this.save()
  }

  /** once a second while playing: where the player stands (the heights, the far lands, the distance walked) */
  tick(x: number, y: number, z: number) {
    if (y > 120) this.unlock('sky')
    if (y < 8) this.unlock('deep')
    if (x >= CINDER_MIN_X) this.unlock('cinder')
    if (z >= DRIFT_MIN_Z) this.unlock('drift')
    if (x < SKY_MAX_X) this.unlock('skylands')
    if (!Number.isNaN(this.lastX)) {
      const d = Math.hypot(x - this.lastX, z - this.lastZ)
      // a walk, not a teleport or a flight (at most sprint speed and a bit)
      if (d < 9 && !this.creative) this.add('walked', d)
    }
    this.lastX = x
    this.lastZ = z
    // written out now and then, not every second
    if (this.dirty && Math.random() < 0.1) this.save()
  }

  /** leaving a world: the counters written */
  flush() {
    this.lastX = this.lastZ = NaN
    this.save()
  }
}
