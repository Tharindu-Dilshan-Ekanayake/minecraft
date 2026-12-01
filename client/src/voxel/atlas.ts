/**
 * Texture atlas for terrain: every block texture in one 256 x 256 canvas
 * (16 x 16 tiles of 16 px), so all chunks share one material and texture.
 * PNGs are inlined into the bundle (no request per texture). Water and lava
 * are drawn procedurally (the pack has no usable 16 px versions).
 * Also renders isometric inventory icons for block items.
 */
import * as THREE from 'three'
import { BLOCK_DEFS, FACE_TILES, TEXTURE_NAMES, TINT, TINT_BIRCH, TINT_FOLIAGE, TINT_GRASS, TINT_SPRUCE, RENDER, RENDER_TORCH } from '../../../server/src/sim/blocks.ts'
import { ATLAS_TILES } from './mesher'
import t_grass_block_side from '../static/textures/block/grass_block_side.png?inline'
import t_grass_block_top from '../static/textures/block/grass_block_top.png?inline'
import t_dirt from '../static/textures/block/dirt.png?inline'
import t_stone from '../static/textures/block/stone.png?inline'
import t_cobblestone from '../static/textures/block/cobblestone.png?inline'
import t_bedrock from '../static/textures/block/bedrock.png?inline'
import t_sand from '../static/textures/block/sand.png?inline'
import t_gravel from '../static/textures/block/gravel.png?inline'
import t_sandstone from '../static/textures/block/sandstone.png?inline'
import t_sandstone_top from '../static/textures/block/sandstone_top.png?inline'
import t_sandstone_bottom from '../static/textures/block/sandstone_bottom.png?inline'
import t_oak_log from '../static/textures/block/oak_log.png?inline'
import t_oak_log_top from '../static/textures/block/oak_log_top.png?inline'
import t_oak_leaves from '../static/textures/block/oak_leaves.png?inline'
import t_oak_planks from '../static/textures/block/oak_planks.png?inline'
import t_birch_log from '../static/textures/block/birch_log.png?inline'
import t_birch_log_top from '../static/textures/block/birch_log_top.png?inline'
import t_birch_leaves from '../static/textures/block/birch_leaves.png?inline'
import t_birch_planks from '../static/textures/block/birch_planks.png?inline'
import t_spruce_log from '../static/textures/block/spruce_log.png?inline'
import t_spruce_log_top from '../static/textures/block/spruce_log_top.png?inline'
import t_spruce_leaves from '../static/textures/block/spruce_leaves.png?inline'
import t_spruce_planks from '../static/textures/block/spruce_planks.png?inline'
import t_coal_ore from '../static/textures/block/coal_ore.png?inline'
import t_iron_ore from '../static/textures/block/iron_ore.png?inline'
import t_gold_ore from '../static/textures/block/gold_ore.png?inline'
import t_diamond_ore from '../static/textures/block/diamond_ore.png?inline'
import t_glass from '../static/textures/block/glass.png?inline'
import t_quartz_block_side from '../static/textures/block/quartz_block_side.png?inline'
import t_quartz_block_top from '../static/textures/block/quartz_block_top.png?inline'
import t_diamond_block from '../static/textures/block/diamond_block.png?inline'
import t_iron_block from '../static/textures/block/iron_block.png?inline'
import t_gold_block from '../static/textures/block/gold_block.png?inline'
import t_coal_block from '../static/textures/block/coal_block.png?inline'
import t_crafting_table_side from '../static/textures/block/crafting_table_side.png?inline'
import t_crafting_table_top from '../static/textures/block/crafting_table_top.png?inline'
import t_crafting_table_front from '../static/textures/block/crafting_table_front.png?inline'
import t_furnace_side from '../static/textures/block/furnace_side.png?inline'
import t_furnace_top from '../static/textures/block/furnace_top.png?inline'
import t_furnace_front from '../static/textures/block/furnace_front.png?inline'
import t_furnace_front_on from '../static/textures/block/furnace_front_on.png?inline'
import t_snow from '../static/textures/block/snow.png?inline'
import t_grass_block_snow from '../static/textures/block/grass_block_snow.png?inline'
import t_cactus_side from '../static/textures/block/cactus_side.png?inline'
import t_cactus_top from '../static/textures/block/cactus_top.png?inline'
import t_cactus_bottom from '../static/textures/block/cactus_bottom.png?inline'
import t_torch from '../static/textures/block/torch.png?inline'
import t_stone_bricks from '../static/textures/block/stone_bricks.png?inline'

const URLS: Record<string, string> = {
  grass_block_side: t_grass_block_side,
  grass_block_top: t_grass_block_top,
  dirt: t_dirt,
  stone: t_stone,
  cobblestone: t_cobblestone,
  bedrock: t_bedrock,
  sand: t_sand,
  gravel: t_gravel,
  sandstone: t_sandstone,
  sandstone_top: t_sandstone_top,
  sandstone_bottom: t_sandstone_bottom,
  oak_log: t_oak_log,
  oak_log_top: t_oak_log_top,
  oak_leaves: t_oak_leaves,
  oak_planks: t_oak_planks,
  birch_log: t_birch_log,
  birch_log_top: t_birch_log_top,
  birch_leaves: t_birch_leaves,
  birch_planks: t_birch_planks,
  spruce_log: t_spruce_log,
  spruce_log_top: t_spruce_log_top,
  spruce_leaves: t_spruce_leaves,
  spruce_planks: t_spruce_planks,
  coal_ore: t_coal_ore,
  iron_ore: t_iron_ore,
  gold_ore: t_gold_ore,
  diamond_ore: t_diamond_ore,
  glass: t_glass,
  quartz_block_side: t_quartz_block_side,
  quartz_block_top: t_quartz_block_top,
  diamond_block: t_diamond_block,
  iron_block: t_iron_block,
  gold_block: t_gold_block,
  coal_block: t_coal_block,
  crafting_table_side: t_crafting_table_side,
  crafting_table_top: t_crafting_table_top,
  crafting_table_front: t_crafting_table_front,
  furnace_side: t_furnace_side,
  furnace_top: t_furnace_top,
  furnace_front: t_furnace_front,
  furnace_front_on: t_furnace_front_on,
  snow: t_snow,
  grass_block_snow: t_grass_block_snow,
  cactus_side: t_cactus_side,
  cactus_top: t_cactus_top,
  cactus_bottom: t_cactus_bottom,
  torch: t_torch,
  stone_bricks: t_stone_bricks
}

export const ATLAS_SIZE = ATLAS_TILES * 16

const canvas = document.createElement('canvas')
canvas.width = ATLAS_SIZE
canvas.height = ATLAS_SIZE
const ctx = canvas.getContext('2d')!

export const atlasTexture = new THREE.CanvasTexture(canvas)
atlasTexture.magFilter = THREE.NearestFilter
atlasTexture.minFilter = THREE.NearestFilter
atlasTexture.generateMipmaps = false
atlasTexture.flipY = false

const tilePos = (i: number) => [(i % ATLAS_TILES) * 16, Math.floor(i / ATLAS_TILES) * 16]

/** deterministic pseudo random for procedural tiles */
const noise = (x: number, y: number, s: number) => {
  let h = (x * 374761393 + y * 668265263 + s * 2147483647) | 0
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

const drawWater = (ox: number, oy: number) => {
  // grey ripples; tinted blue per biome in the shader like Java's water
  for (let y = 0; y < 16; y++)
    for (let x = 0; x < 16; x++) {
      const wave = Math.sin((x + y * 0.5) * 0.9) * 0.5 + 0.5
      const v = 150 + wave * 40 + noise(x, y, 1) * 30
      ctx.fillStyle = `rgb(${v},${v},${v})`
      ctx.fillRect(ox + x, oy + y, 1, 1)
    }
}

const drawLava = (ox: number, oy: number) => {
  for (let y = 0; y < 16; y++)
    for (let x = 0; x < 16; x++) {
      const n = noise(x >> 1, y >> 1, 7) * 0.6 + noise(x, y, 9) * 0.4
      const r = 207 + n * 48
      const g = 70 + n * 120
      const b = 10 + (n > 0.8 ? 60 : 0)
      ctx.fillStyle = `rgb(${r | 0},${g | 0},${b | 0})`
      ctx.fillRect(ox + x, oy + y, 1, 1)
    }
}

const loadImage = (url: string) =>
  new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = reject
    img.src = url
  })

/** Resolves when every tile is drawn (the texture is usable before that, just blank). */
export const atlasReady: Promise<void> = (async () => {
  ctx.imageSmoothingEnabled = false
  await Promise.all(
    TEXTURE_NAMES.map(async (name, i) => {
      const [x, y] = tilePos(i)
      if (name === 'water') return drawWater(x, y)
      if (name === 'lava') return drawLava(x, y)
      const url = URLS[name]
      if (!url) return
      try {
        const img = await loadImage(url)
        ctx.drawImage(img, 0, 0, 16, 16, x, y, 16, 16)
      } catch {
        ctx.fillStyle = '#f0f'
        ctx.fillRect(x, y, 16, 16)
      }
    })
  )
  atlasTexture.needsUpdate = true
})()

// ------------------------------------------------------------ isometric icons

const ICON = 48
const TINTS: Record<number, string> = {
  [TINT_GRASS]: '#8fbc59',
  [TINT_FOLIAGE]: '#69a62f',
  [TINT_BIRCH]: '#80a755',
  [TINT_SPRUCE]: '#619961'
}

const tileCanvas = (tile: number, tint: string | null) => {
  const c = document.createElement('canvas')
  c.width = 16
  c.height = 16
  const g = c.getContext('2d')!
  g.imageSmoothingEnabled = false
  const [x, y] = tilePos(tile)
  g.drawImage(canvas, x, y, 16, 16, 0, 0, 16, 16)
  if (tint) {
    g.globalCompositeOperation = 'multiply'
    g.fillStyle = tint
    g.fillRect(0, 0, 16, 16)
    g.globalCompositeOperation = 'destination-in'
    g.drawImage(canvas, x, y, 16, 16, 0, 0, 16, 16)
  }
  return c
}

/** data URL icons for block items, keyed by item id */
export const renderBlockIcons = () => {
  const icons = new Map<string, string>()
  const out = document.createElement('canvas')
  out.width = ICON
  out.height = ICON
  const g = out.getContext('2d')!
  g.imageSmoothingEnabled = false
  for (const d of BLOCK_DEFS) {
    if (!d || !d.item) continue
    g.setTransform(1, 0, 0, 1, 0, 0)
    g.clearRect(0, 0, ICON, ICON)
    const tint = TINTS[TINT[d.id]] ?? null
    if (RENDER[d.id] === RENDER_TORCH) {
      g.drawImage(tileCanvas(FACE_TILES[d.id * 6], null), 0, 0, 16, 16, 8, 8, 32, 32)
      icons.set(d.name, out.toDataURL())
      continue
    }
    const s = (ICON - 4) / 2 / 16 // half width of the cube per texel
    const top = tileCanvas(FACE_TILES[d.id * 6 + 2], d.id === 1 ? tint : tint && d.id !== 1 ? tint : null)
    const left = tileCanvas(FACE_TILES[d.id * 6 + 4], d.id === 1 ? null : tint)
    const right = tileCanvas(FACE_TILES[d.id * 6 + 0], d.id === 1 ? null : tint)
    const cx = ICON / 2
    // top face
    g.setTransform(s, s / 2, -s, s / 2, cx, 2)
    g.drawImage(top, 0, 0)
    // left face (+z)
    g.setTransform(s, s / 2, 0, s, 2, 2 + 8 * s)
    g.drawImage(left, 0, 0)
    g.fillStyle = 'rgba(0,0,0,0.2)'
    g.fillRect(0, 0, 16, 16)
    // right face (+x)
    g.setTransform(s, -s / 2, 0, s, cx, 2 + 16 * s)
    g.drawImage(right, 0, 0)
    g.fillStyle = 'rgba(0,0,0,0.4)'
    g.fillRect(0, 0, 16, 16)
    icons.set(d.name, out.toDataURL())
  }
  return icons
}

export { canvas as atlasCanvas }
