/**
 * Block registry shared by the server, the browser and the mesher worker.
 * Ids are stored in Uint8Array chunks (0 = air). Mining values follow
 * Java Edition (hardness, tool, required tier, drops).
 */
export type ToolType = 'pickaxe' | 'axe' | 'shovel' | 'sword'
export type ToolTier = 'wood' | 'stone' | 'iron' | 'diamond'
export type SoundGroup = 'grass' | 'dirt' | 'stone' | 'wood' | 'sand' | 'leaf' | 'glass'
export type Drop = { id: string; count: number; chance?: number }

export const RENDER_NONE = 0
export const RENDER_CUBE = 1
export const RENDER_LIQUID = 2
export const RENDER_TORCH = 3
export const RENDER_CACTUS = 4

export const TINT_NONE = 0
export const TINT_GRASS = 1
export const TINT_FOLIAGE = 2
export const TINT_BIRCH = 3
export const TINT_SPRUCE = 4
export const TINT_WATER = 5

export const B = {
  air: 0,
  grass_block: 1,
  dirt: 2,
  stone: 3,
  cobblestone: 4,
  bedrock: 5,
  sand: 6,
  gravel: 7,
  sandstone: 8,
  oak_log: 9,
  oak_leaves: 10,
  oak_planks: 11,
  birch_log: 12,
  birch_leaves: 13,
  birch_planks: 14,
  spruce_log: 15,
  spruce_leaves: 16,
  spruce_planks: 17,
  coal_ore: 18,
  iron_ore: 19,
  gold_ore: 20,
  diamond_ore: 21,
  glass: 22,
  quartz_block: 23,
  diamond_block: 24,
  iron_block: 25,
  gold_block: 26,
  coal_block: 27,
  crafting_table: 28,
  furnace_n: 29,
  furnace_e: 30,
  furnace_s: 31,
  furnace_w: 32,
  lit_furnace_n: 33,
  lit_furnace_e: 34,
  lit_furnace_s: 35,
  lit_furnace_w: 36,
  water: 37,
  lava: 38,
  snow_block: 39,
  snowy_grass: 40,
  cactus: 41,
  torch: 42,
  stone_bricks: 43,
  /** client only: chunk not loaded yet (solid, invisible, unbreakable) */
  unloaded: 255
} as const

export type BlockDef = {
  id: number
  /** item id it drops / is placed from */
  name: string
  /** texture per face: +x, -x, +y, -y, +z, -z */
  faces: string[]
  render: number
  /** full cube that hides neighbour faces and blocks light */
  opaque: boolean
  /** has collision */
  solid: boolean
  /** hide faces between two blocks of this kind (glass, leaves, liquids) */
  cullSame: boolean
  tint: number
  /** emitted block light 0..15 */
  light: number
  /** how much light it absorbs (15 = all) */
  lightOpacity: number
  /** -1 = unbreakable, 0 = instant */
  hardness: number
  tool?: ToolType
  requires?: ToolTier
  drops: Drop[]
  liquid: 0 | 1 | 2
  /** placing a block into this cell overwrites it */
  replaceable: boolean
  sound: SoundGroup
  /** blocks the player can hold as an item */
  item: boolean
}

export const BLOCK_DEFS: BlockDef[] = []

const cube = (t: string) => [t, t, t, t, t, t]
const column = (side: string, top: string, bottom = top) => [side, side, top, bottom, side, side]
/** furnace-like: front on one face (face index 0..5), rest side, top / bottom */
const fronted = (front: string, side: string, top: string, frontFace: number, bottom = top) => {
  const f = [side, side, top, bottom, side, side]
  f[frontFace] = front
  return f
}

type Opts = Partial<Omit<BlockDef, 'id' | 'name' | 'faces'>> & { faces: string[] }

const add = (id: number, name: string, o: Opts) => {
  const d: BlockDef = {
    id,
    name,
    faces: o.faces,
    render: o.render ?? RENDER_CUBE,
    opaque: o.opaque ?? true,
    solid: o.solid ?? true,
    cullSame: o.cullSame ?? false,
    tint: o.tint ?? TINT_NONE,
    light: o.light ?? 0,
    lightOpacity: o.lightOpacity ?? ((o.opaque ?? true) ? 15 : 0),
    hardness: o.hardness ?? 1,
    tool: o.tool,
    requires: o.requires,
    drops: o.drops ?? [{ id: name, count: 1 }],
    liquid: o.liquid ?? 0,
    replaceable: o.replaceable ?? false,
    sound: o.sound ?? 'stone',
    item: o.item ?? true
  }
  BLOCK_DEFS[id] = d
  return d
}

const leaves = (id: number, name: string, tex: string, tint: number, drops: Drop[]) =>
  add(id, name, {
    faces: cube(tex),
    opaque: false,
    cullSame: true,
    tint,
    lightOpacity: 1,
    hardness: 0.2,
    drops,
    sound: 'leaf'
  })

add(B.air, 'air', { faces: cube(''), render: RENDER_NONE, opaque: false, solid: false, hardness: -1, drops: [], replaceable: true, item: false, lightOpacity: 0 })
add(B.grass_block, 'grass_block', { faces: ['grass_block_side', 'grass_block_side', 'grass_block_top', 'dirt', 'grass_block_side', 'grass_block_side'], tint: TINT_GRASS, hardness: 0.6, tool: 'shovel', drops: [{ id: 'dirt', count: 1 }], sound: 'grass' })
add(B.dirt, 'dirt', { faces: cube('dirt'), hardness: 0.5, tool: 'shovel', sound: 'dirt' })
add(B.stone, 'stone', { faces: cube('stone'), hardness: 1.5, tool: 'pickaxe', requires: 'wood', drops: [{ id: 'cobblestone', count: 1 }] })
add(B.cobblestone, 'cobblestone', { faces: cube('cobblestone'), hardness: 2, tool: 'pickaxe', requires: 'wood' })
add(B.bedrock, 'bedrock', { faces: cube('bedrock'), hardness: -1, drops: [] })
add(B.sand, 'sand', { faces: cube('sand'), hardness: 0.5, tool: 'shovel', sound: 'sand' })
add(B.gravel, 'gravel', { faces: cube('gravel'), hardness: 0.6, tool: 'shovel', sound: 'sand' })
add(B.sandstone, 'sandstone', { faces: column('sandstone', 'sandstone_top', 'sandstone_bottom'), hardness: 0.8, tool: 'pickaxe', requires: 'wood' })
add(B.oak_log, 'oak_log', { faces: column('oak_log', 'oak_log_top'), hardness: 2, tool: 'axe', sound: 'wood' })
// Java: 0.5 % apples from oak leaves
leaves(B.oak_leaves, 'oak_leaves', 'oak_leaves', TINT_FOLIAGE, [{ id: 'apple', count: 1, chance: 0.005 }])
add(B.oak_planks, 'oak_planks', { faces: cube('oak_planks'), hardness: 2, tool: 'axe', sound: 'wood' })
add(B.birch_log, 'birch_log', { faces: column('birch_log', 'birch_log_top'), hardness: 2, tool: 'axe', sound: 'wood' })
leaves(B.birch_leaves, 'birch_leaves', 'birch_leaves', TINT_BIRCH, [])
add(B.birch_planks, 'birch_planks', { faces: cube('birch_planks'), hardness: 2, tool: 'axe', sound: 'wood' })
add(B.spruce_log, 'spruce_log', { faces: column('spruce_log', 'spruce_log_top'), hardness: 2, tool: 'axe', sound: 'wood' })
leaves(B.spruce_leaves, 'spruce_leaves', 'spruce_leaves', TINT_SPRUCE, [])
add(B.spruce_planks, 'spruce_planks', { faces: cube('spruce_planks'), hardness: 2, tool: 'axe', sound: 'wood' })
add(B.coal_ore, 'coal_ore', { faces: cube('coal_ore'), hardness: 3, tool: 'pickaxe', requires: 'wood', drops: [{ id: 'coal', count: 1 }] })
add(B.iron_ore, 'iron_ore', { faces: cube('iron_ore'), hardness: 3, tool: 'pickaxe', requires: 'stone' })
add(B.gold_ore, 'gold_ore', { faces: cube('gold_ore'), hardness: 3, tool: 'pickaxe', requires: 'iron' })
add(B.diamond_ore, 'diamond_ore', { faces: cube('diamond_ore'), hardness: 3, tool: 'pickaxe', requires: 'iron', drops: [{ id: 'diamond', count: 1 }] })
// Java: glass drops nothing without silk touch
add(B.glass, 'glass', { faces: cube('glass'), opaque: false, cullSame: true, hardness: 0.3, drops: [], sound: 'glass' })
add(B.quartz_block, 'quartz_block', { faces: column('quartz_block_side', 'quartz_block_top'), hardness: 0.8, tool: 'pickaxe', requires: 'wood' })
add(B.diamond_block, 'diamond_block', { faces: cube('diamond_block'), hardness: 5, tool: 'pickaxe', requires: 'iron' })
add(B.iron_block, 'iron_block', { faces: cube('iron_block'), hardness: 5, tool: 'pickaxe', requires: 'stone' })
add(B.gold_block, 'gold_block', { faces: cube('gold_block'), hardness: 3, tool: 'pickaxe', requires: 'iron' })
add(B.coal_block, 'coal_block', { faces: cube('coal_block'), hardness: 5, tool: 'pickaxe', requires: 'wood' })
add(B.crafting_table, 'crafting_table', { faces: ['crafting_table_side', 'crafting_table_side', 'crafting_table_top', 'oak_planks', 'crafting_table_front', 'crafting_table_front'], hardness: 2.5, tool: 'axe', sound: 'wood' })

// furnaces: one id per facing, lit variants glow (light 13) and drop a furnace
const FACING_FACE = [5, 0, 4, 1] // n -> -z, e -> +x, s -> +z, w -> -x
const furnaceIds = [B.furnace_n, B.furnace_e, B.furnace_s, B.furnace_w]
const litIds = [B.lit_furnace_n, B.lit_furnace_e, B.lit_furnace_s, B.lit_furnace_w]
for (let f = 0; f < 4; f++) {
  add(furnaceIds[f], 'furnace', { faces: fronted('furnace_front', 'furnace_side', 'furnace_top', FACING_FACE[f]), hardness: 3.5, tool: 'pickaxe', requires: 'wood', drops: [{ id: 'furnace', count: 1 }], item: f === 2 })
  add(litIds[f], 'furnace', { faces: fronted('furnace_front_on', 'furnace_side', 'furnace_top', FACING_FACE[f]), hardness: 3.5, tool: 'pickaxe', requires: 'wood', light: 13, drops: [{ id: 'furnace', count: 1 }], item: false })
}

add(B.water, 'water', { faces: cube('water'), render: RENDER_LIQUID, opaque: false, solid: false, cullSame: true, tint: TINT_WATER, lightOpacity: 2, hardness: -1, drops: [], liquid: 1, replaceable: true, item: false, sound: 'sand' })
add(B.lava, 'lava', { faces: cube('lava'), render: RENDER_LIQUID, opaque: false, solid: false, cullSame: true, light: 15, lightOpacity: 0, hardness: -1, drops: [], liquid: 2, replaceable: true, item: false, sound: 'stone' })
add(B.snow_block, 'snow_block', { faces: cube('snow'), hardness: 0.2, tool: 'shovel', sound: 'sand' })
add(B.snowy_grass, 'snowy_grass', { faces: ['grass_block_snow', 'grass_block_snow', 'snow', 'dirt', 'grass_block_snow', 'grass_block_snow'], hardness: 0.6, tool: 'shovel', drops: [{ id: 'dirt', count: 1 }], item: false, sound: 'grass' })
add(B.cactus, 'cactus', { faces: column('cactus_side', 'cactus_top', 'cactus_bottom'), render: RENDER_CACTUS, opaque: false, lightOpacity: 0, hardness: 0.4, sound: 'leaf' })
add(B.torch, 'torch', { faces: cube('torch'), render: RENDER_TORCH, opaque: false, solid: false, light: 14, lightOpacity: 0, hardness: 0, sound: 'wood' })
add(B.stone_bricks, 'stone_bricks', { faces: cube('stone_bricks'), hardness: 1.5, tool: 'pickaxe', requires: 'wood' })
add(B.unloaded, 'unloaded', { faces: cube(''), render: RENDER_NONE, opaque: false, solid: true, hardness: -1, drops: [], item: false, lightOpacity: 0 })

// ------------------------------------------------------------ lookup tables

export const OPAQUE = new Uint8Array(256)
export const SOLID = new Uint8Array(256)
export const RENDER = new Uint8Array(256)
export const CULL_SAME = new Uint8Array(256)
export const TINT = new Uint8Array(256)
export const LIGHT_EMIT = new Uint8Array(256)
export const LIGHT_OPACITY = new Uint8Array(256)
export const LIQUID = new Uint8Array(256)
export const REPLACEABLE = new Uint8Array(256)
/** blocks the crosshair can select (not air, liquids or unloaded) */
export const TARGETABLE = new Uint8Array(256)

/** texture names in atlas order; FACE_TILES[id * 6 + face] = tile index */
export const TEXTURE_NAMES: string[] = []
export const FACE_TILES = new Int16Array(256 * 6).fill(-1)

for (const d of BLOCK_DEFS) {
  if (!d) continue
  OPAQUE[d.id] = d.opaque ? 1 : 0
  SOLID[d.id] = d.solid ? 1 : 0
  RENDER[d.id] = d.render
  CULL_SAME[d.id] = d.cullSame ? 1 : 0
  TINT[d.id] = d.tint
  LIGHT_EMIT[d.id] = d.light
  LIGHT_OPACITY[d.id] = d.lightOpacity
  LIQUID[d.id] = d.liquid
  REPLACEABLE[d.id] = d.replaceable ? 1 : 0
  TARGETABLE[d.id] = d.render !== RENDER_NONE && d.liquid === 0 ? 1 : 0
  for (let f = 0; f < 6; f++) {
    const t = d.faces[f]
    if (!t) continue
    let i = TEXTURE_NAMES.indexOf(t)
    if (i < 0) {
      i = TEXTURE_NAMES.length
      TEXTURE_NAMES.push(t)
    }
    FACE_TILES[d.id * 6 + f] = i
  }
}

export const getBlock = (id: number): BlockDef | undefined => BLOCK_DEFS[id]
export const isFurnace = (id: number) => id >= B.furnace_n && id <= B.lit_furnace_w
export const isLitFurnace = (id: number) => id >= B.lit_furnace_n && id <= B.lit_furnace_w
/** the lit / unlit variant of a furnace with the same facing */
export const furnaceVariant = (id: number, lit: boolean) => {
  const facing = (id - B.furnace_n) % 4
  return (lit ? B.lit_furnace_n : B.furnace_n) + facing
}
/** furnace id whose front faces the player (dx, dz = horizontal look direction) */
export const furnaceFacing = (dx: number, dz: number) => {
  if (Math.abs(dx) > Math.abs(dz)) return dx > 0 ? B.furnace_w : B.furnace_e
  return dz > 0 ? B.furnace_n : B.furnace_s
}

/** item id -> block id it places (furnace places the south-facing variant; callers re-orient) */
export const ITEM_TO_BLOCK = new Map<string, number>()
for (const d of BLOCK_DEFS) if (d && d.item) ITEM_TO_BLOCK.set(d.name, d.id)

// ------------------------------------------------------------ tools and mining

export type ToolInfo = { type: ToolType; tier: ToolTier; durability: number }
const TIER_PREFIX: Record<ToolTier, string> = { wood: 'wooden', stone: 'stone', iron: 'iron', diamond: 'diamond' }
const TIER_LEVEL: Record<ToolTier, number> = { wood: 1, stone: 2, iron: 3, diamond: 4 }
export const TIER_SPEED: Record<ToolTier, number> = { wood: 2, stone: 4, iron: 6, diamond: 8 }
const TIER_DURABILITY: Record<ToolTier, number> = { wood: 59, stone: 131, iron: 250, diamond: 1561 }

export const TOOLS: Record<string, ToolInfo> = {}
for (const tier of ['wood', 'stone', 'iron', 'diamond'] as ToolTier[])
  for (const type of ['pickaxe', 'axe', 'shovel', 'sword'] as ToolType[])
    TOOLS[`${TIER_PREFIX[tier]}_${type}`] = { type, tier, durability: TIER_DURABILITY[tier] }

/** Can this held item harvest the block (get its drops)? */
export const canHarvest = (id: number, toolItem: string | null | undefined) => {
  const d = BLOCK_DEFS[id]
  if (!d || d.hardness < 0) return false
  if (!d.requires) return true
  const t = toolItem ? TOOLS[toolItem] : undefined
  return !!t && t.type === d.tool && TIER_LEVEL[t.tier] >= TIER_LEVEL[d.requires]
}

/** Seconds to break the block with the held item (Java formula). */
export const breakSeconds = (id: number, toolItem: string | null | undefined) => {
  const d = BLOCK_DEFS[id]
  if (!d || d.hardness < 0) return Infinity
  if (d.hardness === 0) return 0
  const t = toolItem ? TOOLS[toolItem] : undefined
  const speed = t && t.type === d.tool ? TIER_SPEED[t.tier] : 1
  return (d.hardness * (canHarvest(id, toolItem) ? 1.5 : 5)) / speed
}

/** What breaking the block drops with this tool. */
export const blockDrops = (id: number, toolItem: string | null | undefined, random: () => number) => {
  const d = BLOCK_DEFS[id]
  if (!d || !canHarvest(id, toolItem)) return []
  const out: { id: string; count: number }[] = []
  for (const drop of d.drops) {
    if (drop.chance !== undefined && random() >= drop.chance) continue
    out.push({ id: drop.id, count: drop.count })
  }
  return out
}
