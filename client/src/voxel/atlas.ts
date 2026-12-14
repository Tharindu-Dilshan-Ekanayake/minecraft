/**
 * Texture atlas for terrain: every block texture in one 512 x 512 canvas
 * (32 x 32 tiles of 16 px), so all chunks share one material and texture.
 * Every texture is original and painted in code (textures.ts and the ores /
 * storage blocks / chests / beds below): no image files. Painted after the menu
 * shows, a few tiles per idle moment, or at once when something needs it first.
 * Also renders isometric inventory icons for block items.
 */
import * as THREE from 'three'
import { BLOCK_DEFS, FACE_TILES, PARTNER_ID, TEXTURE_NAMES, TINT, TINT_BIRCH, TINT_FOLIAGE, TINT_GRASS, TINT_PLANT, TINT_SPRUCE, RENDER, RENDER_CROSS, RENDER_SHAPE, RENDER_TORCH } from '../../../server/src/sim/blocks.ts'
import { KIND_CODE, SHAPE_KIND, shapeBoxes } from '../../../server/src/sim/shapes.ts'
import { ATLAS_TILES } from './mesher'
import { COLOR_RGB, Tile, paintTexture } from './textures'
import { atlasCacheOn, loadAtlasCache, saveAtlasCache } from './atlasCache'


export const ATLAS_SIZE = ATLAS_TILES * 16

const canvas = document.createElement('canvas')
canvas.width = ATLAS_SIZE
canvas.height = ATLAS_SIZE
// CPU-backed: the atlas is painted pixel by pixel and read back (ores, icons, the map, particles)
const ctx = canvas.getContext('2d', { willReadFrequently: true })!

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
  const img = ctx.createImageData(16, 16)
  for (let y = 0; y < 16; y++)
    for (let x = 0; x < 16; x++) {
      const wave = Math.sin((x + y * 0.5) * 0.9) * 0.5 + 0.5
      const v = Math.round(150 + wave * 40 + noise(x, y, 1) * 30)
      setPx(img.data, x, y, [v, v, v])
    }
  ctx.putImageData(img, ox, oy)
}

const drawLava = (ox: number, oy: number) => {
  const img = ctx.createImageData(16, 16)
  for (let y = 0; y < 16; y++)
    for (let x = 0; x < 16; x++) {
      const n = noise(x >> 1, y >> 1, 7) * 0.6 + noise(x, y, 9) * 0.4
      const r = 207 + n * 48
      const g = 70 + n * 120
      const b = 10 + (n > 0.8 ? 60 : 0)
      setPx(img.data, x, y, [r | 0, g | 0, b])
    }
  ctx.putImageData(img, ox, oy)
}

// ------------------------------------------------------------ original textures drawn in code
// (the extra ores and their storage blocks: no copied art)

type Rgb = [number, number, number]
type Shades = { dark: Rgb; base: Rgb; light: Rgb; accent?: Rgb; seed: number; clusters: number }
const ORE_SHADES: Record<string, Shades> = {
  // content phase 2
  tin_ore: { dark: [112, 116, 124], base: [188, 194, 204], light: [238, 242, 248], seed: 43, clusters: 5 },
  azurite_ore: { dark: [18, 36, 116], base: [40, 82, 204], light: [126, 176, 255], seed: 47, clusters: 5 },
  sulfur_ore: { dark: [150, 128, 18], base: [228, 206, 48], light: [255, 248, 150], seed: 53, clusters: 5 },
  glimmer_ore: { dark: [50, 150, 160], base: [130, 236, 238], light: [236, 255, 255], accent: [255, 255, 255], seed: 59, clusters: 5 },
  jade_ore: { dark: [18, 88, 48], base: [48, 160, 90], light: [150, 232, 170], seed: 61, clusters: 3 },
  coal_ore: { dark: [22, 22, 24], base: [52, 52, 56], light: [92, 92, 100], seed: 3, clusters: 6 },
  iron_ore: { dark: [118, 86, 66], base: [198, 162, 128], light: [236, 212, 186], seed: 17, clusters: 5 },
  gold_ore: { dark: [150, 104, 10], base: [240, 198, 42], light: [255, 242, 150], seed: 29, clusters: 4 },
  diamond_ore: { dark: [18, 104, 116], base: [72, 218, 222], light: [208, 255, 250], seed: 37, clusters: 4 },
  copper_ore: { dark: [124, 46, 18], base: [230, 116, 52], light: [255, 182, 112], accent: [62, 176, 138], seed: 11, clusters: 6 },
  ruby_ore: { dark: [104, 10, 30], base: [204, 32, 62], light: [255, 128, 148], seed: 23, clusters: 4 },
  // content phase 9 (in cinderstone)
  sunquartz_ore: { dark: [176, 132, 60], base: [244, 216, 150], light: [255, 250, 226], accent: [255, 255, 255], seed: 67, clusters: 5 },
  // players' asks (2026-12): cinderinum (black with an orange fire inside, in cinderstone), skymond (white-blue, in skystone)
  cinderinum_ore: { dark: [10, 8, 8], base: [34, 24, 22], light: [255, 140, 36], accent: [255, 214, 120], seed: 71, clusters: 3 },
  skymond_ore: { dark: [70, 120, 190], base: [170, 214, 255], light: [250, 254, 255], accent: [255, 255, 255], seed: 73, clusters: 4 }
}
/** ores that sit in another rock than stone */
const ORE_HOST: Record<string, string> = { sunquartz_ore: 'cinderstone', cinderinum_ore: 'cinderstone', skymond_ore: 'skystone' }
const BLOCK_SHADES: Record<string, Shades> = {
  iron_block: { dark: [128, 128, 134], base: [204, 204, 210], light: [240, 240, 246], accent: [255, 255, 255], seed: 7, clusters: 0 },
  gold_block: { dark: [168, 120, 18], base: [236, 194, 52], light: [255, 236, 140], accent: [255, 250, 210], seed: 13, clusters: 0 },
  diamond_block: { dark: [26, 128, 138], base: [92, 222, 224], light: [196, 255, 252], accent: [240, 255, 255], seed: 19, clusters: 0 },
  coal_block: { dark: [12, 12, 14], base: [34, 34, 38], light: [64, 64, 70], accent: [84, 84, 92], seed: 27, clusters: 0 },
  copper_block: { dark: [128, 62, 36], base: [196, 110, 68], light: [236, 160, 108], accent: [255, 206, 160], seed: 5, clusters: 0 },
  bronze_block: { dark: [118, 78, 28], base: [184, 134, 58], light: [226, 186, 112], accent: [250, 224, 168], seed: 17, clusters: 0 },
  tin_block: { dark: [122, 130, 142], base: [184, 192, 204], light: [230, 236, 244], accent: [250, 252, 255], seed: 19, clusters: 0 },
  azurite_block: { dark: [24, 52, 140], base: [58, 104, 214], light: [140, 184, 255], accent: [210, 228, 255], seed: 23, clusters: 0 },
  jade_block: { dark: [30, 104, 62], base: [60, 170, 104], light: [150, 230, 180], accent: [214, 255, 230], seed: 29, clusters: 0 },
  sulfur_block: { dark: [168, 140, 22], base: [226, 200, 50], light: [252, 236, 140], accent: [255, 250, 210], seed: 31, clusters: 0 },
  ruby_block: { dark: [112, 12, 34], base: [196, 30, 60], light: [255, 110, 132], accent: [255, 196, 206], seed: 9, clusters: 0 },
  sunquartz_block: { dark: [196, 160, 96], base: [240, 216, 160], light: [255, 244, 214], accent: [255, 255, 240], seed: 33, clusters: 0 },
  cinderinum_block: { dark: [12, 8, 8], base: [44, 28, 24], light: [255, 132, 34], accent: [255, 210, 110], seed: 37, clusters: 0 },
  skymond_block: { dark: [96, 150, 214], base: [176, 218, 255], light: [244, 252, 255], accent: [255, 255, 255], seed: 41, clusters: 0 }
}

const setPx = (d: Uint8ClampedArray, x: number, y: number, c: Rgb) => {
  const i = (y * 16 + x) * 4
  d[i] = c[0]
  d[i + 1] = c[1]
  d[i + 2] = c[2]
  d[i + 3] = 255
}
const shade = (c: Rgb, f: number): Rgb => [Math.min(255, c[0] * f), Math.min(255, c[1] * f), Math.min(255, c[2] * f)]

/** ore: speckle clusters (light centre, shadow below-right) on the stone tile */
const drawOre = (ox: number, oy: number, o: Shades, host = 'stone') => {
  const [sx, sy] = tilePos(TEXTURE_NAMES.indexOf(host))
  ctx.drawImage(canvas, sx, sy, 16, 16, ox, oy, 16, 16)
  const img = ctx.getImageData(ox, oy, 16, 16)
  const d = img.data
  const centres: [number, number][] = []
  for (let k = 0; centres.length < o.clusters && k < 200; k++) {
    const cx = 2 + Math.floor(noise(k, 1, o.seed) * 12)
    const cy = 2 + Math.floor(noise(k, 2, o.seed) * 12)
    if (centres.some(([x, y]) => Math.abs(x - cx) + Math.abs(y - cy) < 5)) continue
    centres.push([cx, cy])
  }
  centres.forEach(([cx, cy], n) => {
    const cells: [number, number][] = [[cx, cy]]
    for (const [dx, dy] of [[1, 0], [0, 1], [-1, 0], [0, -1], [1, 1]] as const) if (noise(cx + dx, cy + dy, o.seed + n) < 0.7) cells.push([cx + dx, cy + dy])
    const has = (x: number, y: number) => cells.some(([a, b]) => a === x && b === y)
    for (const [x, y] of cells) if (!has(x + 1, y + 1) && x < 15 && y < 15) setPx(d, x + 1, y + 1, o.dark)
    for (const [x, y] of cells) setPx(d, x, y, o.base)
    setPx(d, cx, cy, o.light)
    if (o.accent && n % 2 === 0) setPx(d, cells[cells.length - 1][0], cells[cells.length - 1][1], o.accent)
  })
  ctx.putImageData(img, ox, oy)
}

/** storage block: metals = bevelled plate with rivets, gems = faceted, coal = rough lumps */
const GEM_BLOCKS = new Set(['ruby_block', 'diamond_block', 'cinderinum_block', 'skymond_block'])
const drawStorage = (ox: number, oy: number, name: string, o: Shades) => {
  const img = ctx.createImageData(16, 16)
  const d = img.data
  for (let y = 0; y < 16; y++)
    for (let x = 0; x < 16; x++) {
      let c = shade(o.base, 0.94 + noise(x, y, o.seed) * 0.12)
      if (name === 'coal_block') {
        c = shade(noise(x >> 1, y >> 1, o.seed) > 0.55 ? o.light : o.base, 0.9 + noise(x, y, o.seed + 1) * 0.2)
      } else if (GEM_BLOCKS.has(name)) {
        // four facets around a raised centre
        const dx = x - 7.5
        const dy = y - 7.5
        if (Math.abs(dx) + Math.abs(dy) < 4.5) c = shade(o.light, 0.95 + noise(x, y, 3) * 0.1)
        else if (dy < 0 && Math.abs(dx) < -dy + 1) c = shade(o.base, 1.12)
        else if (dx < 0 && Math.abs(dy) <= -dx) c = shade(o.base, 1.02)
        else if (dy > 0 && Math.abs(dx) < dy + 1) c = shade(o.dark, 1.15)
        else c = shade(o.base, 0.86)
      } else if ((x === 3 || x === 12) && y >= 3 && y <= 12) c = x === 3 ? o.dark : o.light
      else if ((y === 3 || y === 12) && x >= 3 && x <= 12) c = y === 3 ? o.dark : o.light
      if (x === 0 || y === 0) c = o.light
      if (x === 15 || y === 15) c = o.dark
      setPx(d, x, y, c)
    }
  if (name === 'coal_block') {
    // nothing more: rough lumps
  } else if (!GEM_BLOCKS.has(name)) {
    for (const [x, y] of [[1, 1], [14, 1], [1, 14], [14, 14]] as const) {
      setPx(d, x, y, o.accent!)
      if (x < 14 && y < 14) setPx(d, x + 1, y + 1, o.dark)
    }
  } else setPx(d, 6, 6, o.accent!)
  ctx.putImageData(img, ox, oy)
}

/**
 * chest textures: a wooden box (plank seams, lid line on the sides, metal latch on the front).
 * Double chest halves leave out the border where the two halves meet ("open" edge) and
 * split the latch between them.
 */
type ChestSpec = { top?: boolean; latch?: 'full' | 'atRight' | 'atLeft'; open?: 'l' | 'r' | 't' | 'b' }
const CHEST_SPECS: Record<string, ChestSpec> = {
  chest_front: { latch: 'full' },
  chest_side: {},
  chest_top: { top: true },
  chest_front_l: { latch: 'atRight', open: 'r' },
  chest_front_r: { latch: 'atLeft', open: 'l' },
  chest_back_l: { open: 'l' },
  chest_back_r: { open: 'r' },
  chest_top_xn: { top: true, open: 'l' },
  chest_top_xp: { top: true, open: 'r' },
  chest_top_zn: { top: true, open: 't' },
  chest_top_zp: { top: true, open: 'b' }
}
const CHEST_TEX = new Set(Object.keys(CHEST_SPECS))
const drawChest = (ox: number, oy: number, name: string) => {
  const spec = CHEST_SPECS[name]
  const img = ctx.createImageData(16, 16)
  const d = img.data
  const wood: Rgb = [170, 114, 60]
  const dark: Rgb = [98, 62, 28]
  const edge: Rgb = [66, 42, 18]
  for (let y = 0; y < 16; y++)
    for (let x = 0; x < 16; x++) {
      // grain: a little noise along the planks
      let c = shade(wood, 0.9 + noise(x >> 1, y, 21) * 0.2)
      const seam = spec.top ? y === 5 || y === 10 : y === 10
      if (seam) c = shade(dark, 1.1)
      if (!spec.top && (y === 5 || y === 6)) c = y === 5 ? edge : shade(wood, 1.15) // lid
      const borderL = x === 0 && spec.open !== 'l'
      const borderR = x === 15 && spec.open !== 'r'
      const borderT = y === 0 && spec.open !== 't'
      const borderB = y === 15 && spec.open !== 'b'
      if (borderL || borderR || borderT || borderB) c = edge
      else if ((x === 1 && spec.open !== 'l') || (y === 1 && spec.open !== 't')) c = shade(wood, 1.12)
      setPx(d, x, y, c)
    }
  if (spec.latch) {
    // the latch: whole on a single chest, split across the two halves of a double chest
    const [x0, x1] = spec.latch === 'full' ? [6, 9] : spec.latch === 'atRight' ? [14, 17] : [-2, 1]
    for (let y = 4; y <= 8; y++)
      for (let x = x0; x <= x1; x++) {
        if (x < 0 || x > 15) continue
        const rim = x === x0 || x === x1 || y === 4 || y === 8
        setPx(d, x, y, rim ? [70, 70, 74] : [196, 196, 202])
      }
    const hole = spec.latch === 'full' ? [7, 8] : spec.latch === 'atRight' ? [15] : [0]
    for (const x of hole) setPx(d, x, 6, [40, 40, 44])
  }
  ctx.putImageData(img, ox, oy)
}

// ------------------------------------------------------------ beds and wool (drawn here)

const BED_RED: Rgb = [178, 36, 36]
const BED_WOOD: Rgb = [142, 96, 52]
const BED_WHITE: Rgb = [236, 236, 230]
/** bed textures in a blanket colour (the first bed: red); tops are drawn facing north (head end at the top)
 *  and turned for each facing */
const bedTex = (BED_RED: Rgb): Record<string, (x: number, y: number) => Rgb> => ({
  bed_top_head: (x, y) => {
    if (x === 0 || x === 15 || y === 0) return shade(BED_WOOD, 0.8)
    if (y >= 2 && y <= 5 && x >= 2 && x <= 13) return shade(BED_WHITE, x === 2 || y === 5 ? 0.86 : 1) // pillow
    if (y <= 6) return shade(BED_WHITE, 0.94 + noise(x, y, 4) * 0.06) // sheet
    if (y === 7) return shade(BED_WHITE, 0.82) // blanket fold
    return shade(BED_RED, 0.92 + noise(x, y, 5) * 0.1)
  },
  bed_top_foot: (x, y) => {
    if (x === 0 || x === 15 || y === 15) return shade(BED_WOOD, 0.8)
    if (y === 12) return shade(BED_RED, 0.78)
    return shade(BED_RED, 0.92 + noise(x, y, 6) * 0.1)
  },
  // sides and ends: only rows 7-15 show (the bed is 9/16 high)
  bed_side_head: (x, y) => (y >= 13 ? shade(BED_WOOD, 0.9 + noise(x, y, 7) * 0.1) : y <= 9 ? shade(BED_WHITE, 0.9) : shade(BED_RED, 0.9)),
  bed_side_foot: (x, y) => (y >= 13 ? shade(BED_WOOD, 0.9 + noise(x, y, 8) * 0.1) : shade(BED_RED, 0.88 + noise(x, y, 9) * 0.08)),
  bed_end_head: (x, y) => (x === 0 || x === 15 || y === 15 ? shade(BED_WOOD, 0.7) : shade(BED_WOOD, 0.95 + noise(x, y >> 1, 10) * 0.1)),
  bed_end_foot: (_x, y) => (y >= 13 ? shade(BED_WOOD, 0.9) : shade(BED_RED, 0.86)),
  bed_bottom: (x, y) => shade(BED_WOOD, (y % 4 === 3 ? 0.8 : 0.95) + noise(x, y, 11) * 0.08),
  white_wool: (x, y) => {
    const n = noise(x, y, 12)
    const curl = noise(x >> 1, y >> 1, 13) > 0.75 && n > 0.4
    return shade(BED_WHITE, curl ? 0.84 : 0.95 + n * 0.06)
  }
})
const BED_TEX = new Map<string, ReturnType<typeof bedTex>>()
const FACINGS = ['n', 'e', 's', 'w']
/** is this tile drawn by drawBedTex? (bed_..., <colour>_bed_..., white_wool) */
const isBedTile = (name: string) => name.startsWith('bed_') || name === 'white_wool' || /^[a-z_]+_bed_(?:top|side|end)_/.test(name)
const drawBedTex = (ox: number, oy: number, name: string) => {
  // <colour>_bed_...: a coloured bed (data/decor.ts); a white blanket a shade under the sheet
  const cm = /^([a-z_]+?)_(bed_.+)$/.exec(name)
  const colour = cm && COLOR_RGB[cm[1]] ? cm[1] : 'red'
  if (colour !== 'red') name = cm![2]
  let set = BED_TEX.get(colour)
  if (!set) BED_TEX.set(colour, (set = bedTex(colour === 'red' ? BED_RED : colour === 'white' ? [214, 214, 206] : COLOR_RGB[colour])))
  // bed_top_<part>_<facing>: the north drawing turned 0 / 90 / 180 / 270 degrees clockwise
  const m = /^(bed_top_(?:head|foot))_([nesw])$/.exec(name)
  const paint = set[m ? m[1] : name]
  if (!paint) return false
  const rot = m ? FACINGS.indexOf(m[2]) : 0
  const img = ctx.createImageData(16, 16)
  for (let y = 0; y < 16; y++)
    for (let x = 0; x < 16; x++) {
      const [tx, ty] = rot === 1 ? [15 - y, x] : rot === 2 ? [15 - x, 15 - y] : rot === 3 ? [y, 15 - x] : [x, y]
      setPx(img.data, tx, ty, paint(x, y))
    }
  ctx.putImageData(img, ox, oy)
  return true
}

/*
 * Painting every tile takes about a quarter of a second on a fast computer and over a second on a slow
 * phone. It used to run while the game's code loaded, holding the menu back; now paintAtlasIdle paints
 * it in slices of a few milliseconds once the menu shows, and paintAtlas finishes at once whatever is left when
 * something needs all the pixels first (entering a world, the held block, particles). An icon paints
 * only its own few tiles (the title's mode cards show two icons). Two coats: every tile, then what is
 * painted over them (ores over the stone tile, storage blocks, chests, beds).
 */
let resolveAtlas: () => void = () => {}
/** Resolves when every tile is drawn. */
export const atlasReady: Promise<void> = new Promise<void>(resolve => (resolveAtlas = resolve))
const baseTile = new Tile()
const ATLAS_STEPS = TEXTURE_NAMES.length * 2
let atlasStep = 0
let atlasDone = false
/** steps already painted (an icon's tiles may go first, out of turn) */
const stepDone = new Uint8Array(ATLAS_STEPS)
/** an ore's specks and the tile they are painted over (null: not an ore) */
const oreOf = (name: string): [Shades, string] | null =>
  ORE_SHADES[name] ? [ORE_SHADES[name], ORE_HOST[name] ?? 'stone'] : name.startsWith('basalt_') && ORE_SHADES[name.slice(7)] ? [ORE_SHADES[name.slice(7)], 'basalt'] : null
const paintStep = (s: number) => {
  if (stepDone[s]) return
  stepDone[s] = 1
  const first = s < TEXTURE_NAMES.length
  const i = first ? s : s - TEXTURE_NAMES.length
  const name = TEXTURE_NAMES[i]
  const [x, y] = tilePos(i)
  if (first) {
    if (name === 'water') return drawWater(x, y)
    if (name === 'lava') return drawLava(x, y)
    if (paintTexture(name, baseTile)) ctx.putImageData(new ImageData(baseTile.data.slice(), 16, 16), x, y)
    return
  }
  const ore = oreOf(name)
  if (ore) drawOre(x, y, ore[0], ore[1])
  else if (BLOCK_SHADES[name]) drawStorage(x, y, name, BLOCK_SHADES[name])
  else if (CHEST_TEX.has(name)) drawChest(x, y, name)
  else if (isBedTile(name)) drawBedTex(x, y, name)
}
const atlasFinished = (fromCache = false) => {
  atlasDone = true
  // (boot timeline: when the last block picture was painted)
  performance.mark('mb:atlas')
  atlasTexture.needsUpdate = true
  resolveAtlas()
  // painted (not loaded): kept on the device for the next launch, a little later, off the busy moments
  if (!fromCache && atlasCacheOn) setTimeout(() => void saveAtlasCache(ATLAS_TILES, ctx.getImageData(0, 0, ATLAS_SIZE, ATLAS_SIZE).data), 4000)
}

/** every tile, now (nothing to do once painted): call before reading the atlas's pixels */
export const paintAtlas = () => {
  if (atlasDone) return
  ctx.imageSmoothingEnabled = false
  while (atlasStep < ATLAS_STEPS) paintStep(atlasStep++)
  atlasFinished()
}

/** one tile with both its coats (and, for an ore, the stone under it): what an icon reads */
const paintTile = (i: number) => {
  if (atlasDone || i < 0 || i >= TEXTURE_NAMES.length) return
  ctx.imageSmoothingEnabled = false
  const ore = oreOf(TEXTURE_NAMES[i])
  if (ore) paintStep(TEXTURE_NAMES.indexOf(ore[1]))
  paintStep(i)
  paintStep(TEXTURE_NAMES.length + i)
}

/**
 * The rest in slices of a few milliseconds, one task each: taps and frames go in between, so the menu
 * stays responsive, and it is done in about twice the time of painting at once (idle moments alone
 * took 15 s on a slow phone, the menu's other warm-ups sharing them; a world created meanwhile then
 * waited for the rest at once).
 */
export const paintAtlasIdle = () => {
  // a returning player: the pixels kept from last time are put in at once (nothing is painted); a first launch,
  // a new version, or a browser that keeps nothing paints as before
  void loadAtlasCache(ATLAS_TILES, ATLAS_SIZE * ATLAS_SIZE * 4).then(kept => {
    if (atlasDone) return
    if (!kept) return paintSlices()
    ctx.putImageData(new ImageData(kept, ATLAS_SIZE, ATLAS_SIZE), 0, 0)
    stepDone.fill(1)
    atlasStep = ATLAS_STEPS
    atlasFinished(true)
  })
}
const paintSlices = () => {
  const step = () => {
    if (atlasDone) return
    ctx.imageSmoothingEnabled = false
    const until = performance.now() + 6
    while (atlasStep < ATLAS_STEPS && performance.now() < until) paintStep(atlasStep++)
    if (atlasStep < ATLAS_STEPS) setTimeout(step, 0)
    else atlasFinished()
  }
  setTimeout(step, 0)
}

// ------------------------------------------------------------ isometric icons

const ICON = 48
/** biome tints used for icons and the map */
export const TINTS: Record<number, string> = {
  [TINT_GRASS]: '#8fbc59',
  [TINT_PLANT]: '#8fbc59',
  [TINT_FOLIAGE]: '#69a62f',
  [TINT_BIRCH]: '#80a755',
  [TINT_SPRUCE]: '#619961'
}

/** a tile (tinted) as its own canvas: many icons share tiles, so each is cut once */
const tileCanvases = new Map<string, HTMLCanvasElement>()
const tileCanvas = (tile: number, tint: string | null) => {
  const key = `${tile}${tint ?? ''}`
  const known = tileCanvases.get(key)
  if (known) return known
  const c = document.createElement('canvas')
  c.width = 16
  c.height = 16
  tileCanvases.set(key, c)
  // CPU-backed: tiny canvases drawn and read back (icons), no GPU round trips
  const g = c.getContext('2d', { willReadFrequently: true })!
  g.imageSmoothingEnabled = false
  paintTile(tile)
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

const iconBoxes: number[] = []
/**
 * An isometric icon of a shaped block (stairs, slab, wall, fence, pane, gate, trapdoor, carpet): its
 * boxes back to front, each with its top, +z and +x faces cropped from the block's textures. Fences,
 * walls and panes are shown joined east and west. Same projection as the cube icons.
 */
const drawShapeIcon = (g: CanvasRenderingContext2D, id: number, tint: string | null) => {
  const kind = SHAPE_KIND[id]
  const joins = kind === KIND_CODE.fence || kind === KIND_CODE.wall || kind === KIND_CODE.pane
  iconBoxes.length = 0
  shapeBoxes(id, 0, 0, 0, (x, _y, z) => (joins && z === 0 && (x === 1 || x === -1) ? id : 0), false, iconBoxes)
  const order: number[] = []
  for (let k = 0; k < iconBoxes.length; k += 6) order.push(k)
  order.sort((a, b) => iconBoxes[a] + iconBoxes[a + 2] + iconBoxes[a + 1] * 0.5 - (iconBoxes[b] + iconBoxes[b + 2] + iconBoxes[b + 1] * 0.5))
  const s = (ICON - 4) / 2 / 16
  const cx = ICON / 2
  const proj = (x: number, y: number, z: number): [number, number] => [cx + (x - z) * s, 2 + (x + z) * (s / 2) + (16 - y) * s]
  const top = tileCanvas(FACE_TILES[id * 6 + 2], tint)
  const left = tileCanvas(FACE_TILES[id * 6 + 4], tint)
  const right = tileCanvas(FACE_TILES[id * 6 + 0], tint)
  for (const k of order) {
    const [x0, y0, z0, x1, y1, z1] = iconBoxes.slice(k, k + 6)
    const w = x1 - x0
    const h = y1 - y0
    const d = z1 - z0
    // top face (u = x, v = z)
    let [ox, oy] = proj(0, y1, 0)
    g.setTransform(s, s / 2, -s, s / 2, ox, oy)
    g.drawImage(top, x0, z0, w, d, x0, z0, w, d)
    // +z face (u = x, v = 16 - y)
    ;[ox, oy] = proj(0, 16, z1)
    g.setTransform(s, s / 2, 0, s, ox, oy)
    g.drawImage(left, x0, 16 - y1, w, h, x0, 16 - y1, w, h)
    g.fillStyle = 'rgba(0,0,0,0.2)'
    g.fillRect(x0, 16 - y1, w, h)
    // +x face (u = 16 - z, v = 16 - y)
    ;[ox, oy] = proj(x1, 16, 16)
    g.setTransform(s, -s / 2, 0, s, ox, oy)
    g.drawImage(right, 16 - z1, 16 - y1, d, h, 16 - z1, 16 - y1, d, h)
    g.fillStyle = 'rgba(0,0,0,0.4)'
    g.fillRect(16 - z1, 16 - y1, d, h)
  }
  g.setTransform(1, 0, 0, 1, 0, 0)
}
/** small shapes (a flower pot, a lantern) drawn small: scaled up to fill the icon */
let iconCopy: HTMLCanvasElement | null = null
const fillIcon = (g: CanvasRenderingContext2D) => {
  g.setTransform(1, 0, 0, 1, 0, 0)
  const px = g.getImageData(0, 0, ICON, ICON).data
  let x0 = ICON
  let y0 = ICON
  let x1 = -1
  let y1 = -1
  for (let y = 0; y < ICON; y++)
    for (let x = 0; x < ICON; x++)
      if (px[(y * ICON + x) * 4 + 3] > 0) {
        if (x < x0) x0 = x
        if (x > x1) x1 = x
        if (y < y0) y0 = y
        if (y > y1) y1 = y
      }
  const w = x1 - x0 + 1
  const h = y1 - y0 + 1
  if (x1 < 0 || Math.max(w, h) > ICON * 0.7) return
  const k = Math.min(2, (ICON - 6) / Math.max(w, h))
  if (!iconCopy) {
    iconCopy = document.createElement('canvas')
    iconCopy.width = iconCopy.height = ICON
  }
  const c = iconCopy.getContext('2d', { willReadFrequently: true })!
  c.clearRect(0, 0, ICON, ICON)
  c.drawImage(g.canvas, 0, 0)
  g.clearRect(0, 0, ICON, ICON)
  g.imageSmoothingEnabled = false
  g.drawImage(iconCopy, x0, y0, w, h, (ICON - w * k) / 2, (ICON - h * k) / 2, w * k, h * k)
}
/** a door's icon: both halves, flat */
const drawDoorIcon = (g: CanvasRenderingContext2D, id: number) => {
  const w = ICON / 2
  g.drawImage(tileCanvas(FACE_TILES[PARTNER_ID[id] * 6 + 4], null), 0, 0, 16, 16, (ICON - w) / 2, 0, w, ICON / 2)
  g.drawImage(tileCanvas(FACE_TILES[id * 6 + 4], null), 0, 0, 16, 16, (ICON - w) / 2, ICON / 2, w, ICON / 2)
}

let iconOut: CanvasRenderingContext2D | null = null
/**
 * The data URL icon of one block item (its block's own name), drawn on demand: null when the block
 * has no item of that name. Each tile it reads is painted first if the atlas has not got to it yet.
 */
export const blockIcon = (block: number, name: string): string | null => {
  const d = BLOCK_DEFS[block]
  if (!d || !d.item || d.name !== name) return null
  if (!iconOut) {
    const out = document.createElement('canvas')
    out.width = ICON
    out.height = ICON
    iconOut = out.getContext('2d', { willReadFrequently: true })!
  }
  const g = iconOut
  const out = g.canvas
  g.imageSmoothingEnabled = false
  {
    g.setTransform(1, 0, 0, 1, 0, 0)
    g.clearRect(0, 0, ICON, ICON)
    const tint = TINTS[TINT[d.id]] ?? null
    if (RENDER[d.id] === RENDER_SHAPE) {
      if (SHAPE_KIND[d.id] === KIND_CODE.door) drawDoorIcon(g, d.id)
      // ladders and chains: their flat texture (thin boxes make a poor picture)
      else if (SHAPE_KIND[d.id] === KIND_CODE.ladder || SHAPE_KIND[d.id] === KIND_CODE.chain) g.drawImage(tileCanvas(FACE_TILES[d.id * 6 + 4], null), 0, 0, 16, 16, 8, 8, 32, 32)
      // rails: their track seen from above
      else if (SHAPE_KIND[d.id] === KIND_CODE.rail) g.drawImage(tileCanvas(FACE_TILES[d.id * 6 + 2], null), 0, 0, 16, 16, 8, 8, 32, 32)
      else {
        drawShapeIcon(g, d.id, tint)
        fillIcon(g)
      }
      return out.toDataURL()
    }
    // torches and plants (saplings, flowers, reeds...): the flat texture
    if (RENDER[d.id] === RENDER_TORCH || RENDER[d.id] === RENDER_CROSS) {
      g.drawImage(tileCanvas(FACE_TILES[d.id * 6], null), 0, 0, 16, 16, 8, 8, 32, 32)
      return out.toDataURL()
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
    return out.toDataURL()
  }
}

export { canvas as atlasCanvas }

/**
 * Tiles with see-through pixels (alpha under half): leaves, plants, glass, panes, doors, ladders,
 * rails... Their faces go to the cutout terrain mesh (the only one that tests alpha); every other tile
 * is solid, so the solid mesh's shader has no discard and the GPU can skip hidden pixels early.
 */
let cutCache: Uint8Array | null = null
export const cutoutTiles = () => {
  if (cutCache) return cutCache
  paintAtlas()
  const out = new Uint8Array(ATLAS_TILES * ATLAS_TILES)
  const d = ctx.getImageData(0, 0, ATLAS_SIZE, ATLAS_SIZE).data
  for (let t = 0; t < out.length; t++) {
    const x0 = (t % ATLAS_TILES) * 16
    const y0 = Math.floor(t / ATLAS_TILES) * 16
    for (let y = 0; y < 16 && !out[t]; y++) for (let x = 0; x < 16; x++) if (d[((y0 + y) * ATLAS_SIZE + x0 + x) * 4 + 3] < 128) { out[t] = 1; break }
  }
  return (cutCache = out)
}
