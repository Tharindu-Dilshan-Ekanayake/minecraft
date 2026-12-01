/**
 * Deterministic world generation shared by the server (mob simulation,
 * validation) and the browser worker (rendering). Same seed -> same world.
 *
 * Height from layered Perlin noise, biomes from temperature / humidity,
 * spaghetti + cheese caves sampled on a 4-block grid and interpolated,
 * ore veins and trees placed per chunk from a hashed RNG. Trees from the
 * 8 neighbouring chunks are evaluated too, so trees cross chunk borders.
 */
import { perlin } from './noise.ts'
import { B } from './blocks.ts'
import { CHUNK, HEIGHT, LAVA_LEVEL, SEA_LEVEL } from './constants.ts'

export const BIOME = {
  ocean: 0,
  beach: 1,
  plains: 2,
  forest: 3,
  desert: 4,
  snowy: 5,
  mountains: 6,
  peaks: 7
} as const
export type BiomeId = (typeof BIOME)[keyof typeof BIOME]
export const BIOME_NAMES = ['ocean', 'beach', 'plains', 'forest', 'desert', 'snowy', 'mountains', 'peaks']

// ------------------------------------------------------------ hashing

export const hash32 = (a: number) => {
  a |= 0
  a = Math.imul(a ^ (a >>> 16), 0x85ebca6b)
  a = Math.imul(a ^ (a >>> 13), 0xc2b2ae35)
  return (a ^ (a >>> 16)) >>> 0
}
export const hash3 = (s: number, x: number, z: number, salt: number) =>
  hash32(s ^ hash32(Math.imul(x, 374761393) ^ hash32(Math.imul(z, 668265263) + salt)))

/** mulberry32: small fast deterministic PRNG */
export const rng = (seed: number) => {
  let t = seed >>> 0
  return () => {
    t = (t + 0x6d2b79f5) | 0
    let r = Math.imul(t ^ (t >>> 15), 1 | t)
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296
  }
}

// ------------------------------------------------------------ seed context

type Ctx = { seed: number; si: number; o: Float64Array }
let lastCtx: Ctx | null = null

const ctx = (seed: number): Ctx => {
  if (lastCtx && lastCtx.seed === seed) return lastCtx
  const si = Math.floor(seed * 4294967296) >>> 0
  const o = new Float64Array(16)
  // fractional offsets in [0, 256): each picks an independent slice of the periodic noise
  for (let i = 0; i < 16; i++) o[i] = (hash32(si + Math.imul(i + 1, 0x9e3779b9)) / 4294967296) * 256 + 0.37
  lastCtx = { seed, si, o }
  return lastCtx
}

const fbm2 = (x: number, z: number, off: number, octaves: number) => {
  let sum = 0
  let amp = 1
  let freq = 1
  let norm = 0
  for (let i = 0; i < octaves; i++) {
    sum += perlin(x * freq, z * freq, off + i * 17.31) * amp
    norm += amp
    amp *= 0.5
    freq *= 2
  }
  return sum / norm
}

const smoothstep = (a: number, b: number, v: number) => {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

// ------------------------------------------------------------ height and biome

/** surface height (y of the top solid block) of a column */
export const terrainHeight = (seed: number, x: number, z: number) => {
  const c = ctx(seed)
  const cont = fbm2(x / 360, z / 360, c.o[0], 3)
  const hills = fbm2(x / 80, z / 80, c.o[1], 4)
  const ridge = 1 - Math.abs(fbm2(x / 170, z / 170, c.o[2], 3)) * 2
  const land = smoothstep(-0.1, 0.12, cont)
  let h = SEA_LEVEL + 4 + cont * 36
  h += hills * (3 + 11 * land)
  const mountains = smoothstep(0.1, 0.4, cont + hills * 0.35)
  h += Math.max(0, ridge - 0.3) * 72 * mountains
  h += perlin(x / 13, z / 13, c.o[3]) * 1.4
  return Math.max(4, Math.min(HEIGHT - 24, Math.floor(h)))
}

/** temperature and humidity, both roughly in [-0.5, 0.5] */
export const climate = (seed: number, x: number, z: number) => {
  const c = ctx(seed)
  return {
    t: fbm2(x / 620, z / 620, c.o[4], 2),
    m: fbm2(x / 500, z / 500, c.o[5], 2)
  }
}

export const biomeOf = (h: number, t: number, m: number): BiomeId => {
  if (h < SEA_LEVEL) return BIOME.ocean
  if (h <= SEA_LEVEL + 1) return t < -0.2 ? BIOME.snowy : BIOME.beach
  if (h >= SEA_LEVEL + 36) return BIOME.peaks
  if (h >= SEA_LEVEL + 21) return t < -0.12 ? BIOME.snowy : BIOME.mountains
  if (t > 0.1 && m < 0.02) return BIOME.desert
  if (t < -0.17) return BIOME.snowy
  if (m > 0.05) return BIOME.forest
  return BIOME.plains
}

export const biomeAt = (seed: number, x: number, z: number) => {
  const h = terrainHeight(seed, x, z)
  const { t, m } = climate(seed, x, z)
  return biomeOf(h, t, m)
}

// ------------------------------------------------------------ caves

const GRID = 4
const GRID_Y = HEIGHT / GRID + 1

/** three noise fields at a grid point (world coords, multiples of GRID) */
const caveFields = (c: Ctx, x: number, y: number, z: number, out: Float32Array, at: number) => {
  out[at] = perlin(x / 30 + c.o[6], y / 19, z / 30)
  out[at + 1] = perlin(x / 30, y / 19 + c.o[7], z / 30 + c.o[8])
  out[at + 2] = perlin(x / 52 + c.o[9], y / 26, z / 52 + c.o[10])
}

/** shared carve rule, so chunk generation and point queries always agree */
const carveRule = (a: number, b: number, cheese: number, y: number, h: number) => {
  if (y < 1) return false
  const underwater = h <= SEA_LEVEL + 1
  if (underwater && y > h - 6) return false
  // tunnels thin out near the surface so only some break through
  const nearSurface = y > h - 5
  const tunnel = a * a + b * b < (nearSurface ? 0.0026 : 0.0048)
  // big caverns deep down only
  const cheeseLimit = 0.44 + Math.max(0, y - 14) * 0.03
  return tunnel || (y < 26 && cheese > cheeseLimit)
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t

/** interpolate one field from a corner block of 8 samples (stride 3) */
const tri = (s: Float32Array, i000: number, i100: number, i010: number, i110: number, i001: number, i101: number, i011: number, i111: number, fx: number, fy: number, fz: number) =>
  lerp(
    lerp(lerp(s[i000], s[i100], fx), lerp(s[i010], s[i110], fx), fy),
    lerp(lerp(s[i001], s[i101], fx), lerp(s[i011], s[i111], fx), fy),
    fz
  )

const pointSamples = new Float32Array(8 * 3)

/** Is (x, y, z) carved by a cave? Point query matching generateChunk exactly. */
export const isCarved = (seed: number, x: number, y: number, z: number, h = terrainHeight(seed, x, z)) => {
  const c = ctx(seed)
  const gx = Math.floor(x / GRID) * GRID
  const gy = Math.floor(y / GRID) * GRID
  const gz = Math.floor(z / GRID) * GRID
  let n = 0
  for (let dz = 0; dz <= 1; dz++)
    for (let dy = 0; dy <= 1; dy++)
      for (let dx = 0; dx <= 1; dx++) caveFields(c, gx + dx * GRID, gy + dy * GRID, gz + dz * GRID, pointSamples, 3 * n++)
  const fx = (x - gx) / GRID
  const fy = (y - gy) / GRID
  const fz = (z - gz) / GRID
  // sample order: index = dz*4 + dy*2 + dx
  const f = (k: number) => tri(pointSamples, k, 3 + k, 6 + k, 9 + k, 12 + k, 15 + k, 18 + k, 21 + k, fx, fy, fz)
  return carveRule(f(0), f(1), f(2), y, h)
}

// ------------------------------------------------------------ ores

const ORES = [
  { id: B.coal_ore, attempts: 16, minY: 5, maxY: 90, size: 9 },
  { id: B.iron_ore, attempts: 11, minY: 4, maxY: 50, size: 7 },
  { id: B.gold_ore, attempts: 2, minY: 4, maxY: 28, size: 6 },
  { id: B.diamond_ore, attempts: 1, minY: 2, maxY: 15, size: 5 }
]

// ------------------------------------------------------------ trees

export type Tree = { x: number; z: number; ground: number; kind: number; height: number }
const KIND_OAK = 0
const KIND_BIRCH = 1
const KIND_SPRUCE = 2
const KIND_CACTUS = 3

/** tree attempts per chunk by the biome at the chunk centre */
const TREE_ATTEMPTS = [0, 0, 1, 8, 2, 3, 2, 0]

const treeCache = new Map<string, Tree[]>()

/** Trees whose trunk stands in chunk (cx, cz). Deterministic, cached. */
export const chunkTrees = (seed: number, cx: number, cz: number): Tree[] => {
  const key = `${seed}:${cx}:${cz}`
  const hit = treeCache.get(key)
  if (hit) return hit
  const trees = computeTrees(seed, cx, cz)
  if (treeCache.size > 1024) treeCache.clear()
  treeCache.set(key, trees)
  return trees
}

const computeTrees = (seed: number, cx: number, cz: number): Tree[] => {
  const c = ctx(seed)
  const r = rng(hash3(c.si, cx, cz, 7771))
  const centre = biomeAt(seed, cx * CHUNK + 8, cz * CHUNK + 8)
  let attempts = TREE_ATTEMPTS[centre]
  // plains: sometimes none, sometimes a small group
  if (centre === BIOME.plains) attempts = r() < 0.55 ? 0 : 1 + Math.floor(r() * 2)
  const trees: Tree[] = []
  for (let i = 0; i < attempts; i++) {
    const x = cx * CHUNK + 2 + Math.floor(r() * 12)
    const z = cz * CHUNK + 2 + Math.floor(r() * 12)
    const roll = r()
    const hRoll = r()
    const ground = terrainHeight(seed, x, z)
    if (ground <= SEA_LEVEL) continue
    const { t, m } = climate(seed, x, z)
    const biome = biomeOf(ground, t, m)
    let kind: number
    if (biome === BIOME.desert) kind = KIND_CACTUS
    else if (biome === BIOME.snowy || (biome === BIOME.mountains && t < 0)) kind = KIND_SPRUCE
    else if (biome === BIOME.forest) kind = roll < 0.3 ? KIND_BIRCH : KIND_OAK
    else if (biome === BIOME.plains || biome === BIOME.mountains) kind = KIND_OAK
    else continue
    // a cave mouth under the trunk: no tree
    if (isCarved(seed, x, ground, z, ground)) continue
    const height =
      kind === KIND_CACTUS ? 1 + Math.floor(hRoll * 3) : kind === KIND_SPRUCE ? 6 + Math.floor(hRoll * 4) : kind === KIND_BIRCH ? 5 + Math.floor(hRoll * 3) : 4 + Math.floor(hRoll * 3)
    trees.push({ x, z, ground, kind, height })
  }
  return trees
}

const index = (lx: number, y: number, lz: number) => (y << 8) | (lz << 4) | lx
const SPRUCE_RADII = [1, 1, 2, 1, 2, 3, 2, 3, 2, 3]

/** write a tree into the chunk where its blocks fall inside it */
const placeTree = (out: Uint8Array, cx: number, cz: number, t: Tree, si: number) => {
  const ox = cx * CHUNK
  const oz = cz * CHUNK
  const set = (x: number, y: number, z: number, id: number, overwrite: boolean) => {
    const lx = x - ox
    const lz = z - oz
    if (lx < 0 || lx >= CHUNK || lz < 0 || lz >= CHUNK || y < 0 || y >= HEIGHT) return
    const i = index(lx, y, lz)
    if (overwrite ? out[i] === B.air || out[i] === B.oak_leaves || out[i] === B.birch_leaves || out[i] === B.spruce_leaves : out[i] === B.air) out[i] = id
  }
  const base = t.ground + 1
  if (t.kind === KIND_CACTUS) {
    for (let i = 0; i < t.height; i++) set(t.x, base + i, t.z, B.cactus, true)
    return
  }
  const log = t.kind === KIND_SPRUCE ? B.spruce_log : t.kind === KIND_BIRCH ? B.birch_log : B.oak_log
  const leaf = t.kind === KIND_SPRUCE ? B.spruce_leaves : t.kind === KIND_BIRCH ? B.birch_leaves : B.oak_leaves
  const top = base + t.height - 1
  for (let y = base; y <= top; y++) set(t.x, y, t.z, log, true)

  if (t.kind === KIND_SPRUCE) {
    // layered cone: radii from the top down, single leaf above the trunk
    set(t.x, top + 1, t.z, leaf, false)
    for (let s = 0; s <= t.height - 3; s++) {
      const y = top - s
      const r = SPRUCE_RADII[Math.min(s, SPRUCE_RADII.length - 1)]
      for (let dz = -r; dz <= r; dz++)
        for (let dx = -r; dx <= r; dx++) {
          if (dx * dx + dz * dz > r * r + 1) continue
          if (dx === 0 && dz === 0) continue
          set(t.x + dx, y, t.z + dz, leaf, false)
        }
    }
    return
  }

  // oak / birch: two wide layers, two narrow layers, random corners (Java style)
  for (let dy = -3; dy <= 0; dy++) {
    const y = top + dy + 1
    const radius = dy < -1 ? 2 : 1
    for (let dz = -radius; dz <= radius; dz++)
      for (let dx = -radius; dx <= radius; dx++) {
        const corner = Math.abs(dx) === radius && Math.abs(dz) === radius
        if (corner && (dy === 0 || (hash3(si, t.x + dx * 31 + dy, t.z + dz * 17, 991) & 1) === 0)) continue
        if (dy === 0 && radius === 1 && corner) continue
        set(t.x + dx, y, t.z + dz, leaf, false)
      }
  }
}

// ------------------------------------------------------------ chunk generation

const heights = new Int16Array(CHUNK * CHUNK)
const biomes = new Uint8Array(CHUNK * CHUNK)
const caveGrid = new Float32Array(5 * 5 * GRID_Y * 3)

export type GenOptions = { ores?: boolean; caves?: boolean; trees?: boolean }

/** Generate chunk (cx, cz) into `out` (CHUNK * CHUNK * HEIGHT, index = y<<8 | z<<4 | x). */
export const generateChunk = (seed: number, cx: number, cz: number, out: Uint8Array, opts: GenOptions = {}) => {
  const c = ctx(seed)
  const ores = opts.ores !== false
  const caves = opts.caves !== false
  const trees = opts.trees !== false
  out.fill(B.air)
  const ox = cx * CHUNK
  const oz = cz * CHUNK

  // 1. heights and biomes
  let maxH = 0
  for (let lz = 0; lz < CHUNK; lz++)
    for (let lx = 0; lx < CHUNK; lx++) {
      const x = ox + lx
      const z = oz + lz
      const h = terrainHeight(seed, x, z)
      const { t, m } = climate(seed, x, z)
      heights[lz * CHUNK + lx] = h
      biomes[lz * CHUNK + lx] = biomeOf(h, t, m)
      if (h > maxH) maxH = h
    }

  // 2. cave grid (5 x 5 x gy samples covering the chunk)
  const gyCount = Math.min(GRID_Y, Math.ceil((maxH + 1) / GRID) + 1)
  if (caves) {
    let n = 0
    for (let gz = 0; gz < 5; gz++)
      for (let gy = 0; gy < gyCount; gy++)
        for (let gx = 0; gx < 5; gx++) {
          caveFields(c, ox + gx * GRID, gy * GRID, oz + gz * GRID, caveGrid, n)
          n += 3
        }
  }
  const gIndex = (gx: number, gy: number, gz: number) => ((gz * gyCount + gy) * 5 + gx) * 3

  // 3. columns
  for (let lz = 0; lz < CHUNK; lz++)
    for (let lx = 0; lx < CHUNK; lx++) {
      const col = lz * CHUNK + lx
      const h = heights[col]
      const biome = biomes[col]
      const x = ox + lx
      const z = oz + lz
      const colHash = hash3(c.si, x, z, 1)

      // layers
      let top: number = B.grass_block
      let filler: number = B.dirt
      let fillerDepth = 3
      let deep: number = B.stone
      let deepDepth = 0
      if (biome === BIOME.desert) {
        top = B.sand
        filler = B.sand
        fillerDepth = 3
        deep = B.sandstone
        deepDepth = 3
      } else if (biome === BIOME.beach) {
        top = B.sand
        filler = B.sand
        fillerDepth = 3
      } else if (biome === BIOME.ocean) {
        const gravelNoise = perlin(x / 9, z / 9, c.o[11])
        top = gravelNoise > 0.25 ? B.gravel : h < SEA_LEVEL - 8 ? B.gravel : B.sand
        filler = top === B.gravel ? B.gravel : B.sand
        fillerDepth = 3
      } else if (biome === BIOME.snowy) {
        top = h <= SEA_LEVEL + 1 ? B.sand : B.snowy_grass
      } else if (biome === BIOME.mountains) {
        top = h > SEA_LEVEL + 27 ? B.stone : B.grass_block
        if (top === B.stone) fillerDepth = 0
      } else if (biome === BIOME.peaks) {
        top = h > SEA_LEVEL + 42 ? B.snow_block : B.stone
        filler = B.stone
        fillerDepth = 0
      }

      // bedrock: y 0 solid, a bumpy layer above
      out[index(lx, 0, lz)] = B.bedrock
      if ((colHash & 3) !== 0) out[index(lx, 1, lz)] = B.bedrock
      if ((colHash & 12) === 0) out[index(lx, 2, lz)] = B.bedrock

      for (let y = 1; y <= h; y++) {
        const i = index(lx, y, lz)
        if (out[i] === B.bedrock) continue
        const depth = h - y
        out[i] = depth === 0 ? top : depth <= fillerDepth ? filler : depth <= fillerDepth + deepDepth ? deep : B.stone
      }
      // water up to sea level
      for (let y = h + 1; y <= SEA_LEVEL; y++) out[index(lx, y, lz)] = B.water

      // caves
      if (caves) {
        const gx = lx >> 2
        const gz = lz >> 2
        const fx = (lx & 3) / GRID
        const fz = (lz & 3) / GRID
        for (let y = 1; y <= h; y++) {
          const i = index(lx, y, lz)
          if (out[i] === B.bedrock) continue
          const gy = y >> 2
          const fy = (y & 3) / GRID
          const i000 = gIndex(gx, gy, gz)
          const i100 = gIndex(gx + 1, gy, gz)
          const i010 = gIndex(gx, gy + 1, gz)
          const i110 = gIndex(gx + 1, gy + 1, gz)
          const i001 = gIndex(gx, gy, gz + 1)
          const i101 = gIndex(gx + 1, gy, gz + 1)
          const i011 = gIndex(gx, gy + 1, gz + 1)
          const i111 = gIndex(gx + 1, gy + 1, gz + 1)
          const a = tri(caveGrid, i000, i100, i010, i110, i001, i101, i011, i111, fx, fy, fz)
          const b = tri(caveGrid, i000 + 1, i100 + 1, i010 + 1, i110 + 1, i001 + 1, i101 + 1, i011 + 1, i111 + 1, fx, fy, fz)
          const ch = tri(caveGrid, i000 + 2, i100 + 2, i010 + 2, i110 + 2, i001 + 2, i101 + 2, i011 + 2, i111 + 2, fx, fy, fz)
          if (carveRule(a, b, ch, y, h)) out[i] = y <= LAVA_LEVEL ? B.lava : B.air
        }
      }
    }

  // 4. ore veins (replace stone only, clipped to the chunk)
  if (ores) {
    for (let k = 0; k < ORES.length; k++) {
      const ore = ORES[k]
      const r = rng(hash3(c.si, cx, cz, 300 + k))
      for (let a = 0; a < ore.attempts; a++) {
        const vx = r() * CHUNK
        const vy = ore.minY + r() * (ore.maxY - ore.minY)
        const vz = r() * CHUNK
        for (let s = 0; s < ore.size; s++) {
          const px = Math.floor(vx + (r() - 0.5) * 3)
          const py = Math.floor(vy + (r() - 0.5) * 2)
          const pz = Math.floor(vz + (r() - 0.5) * 3)
          if (px < 0 || px >= CHUNK || pz < 0 || pz >= CHUNK || py < 1 || py >= HEIGHT) continue
          const i = index(px, py, pz)
          if (out[i] === B.stone) out[i] = ore.id
        }
      }
    }
  }

  // 5. trees and cacti from this chunk and its 8 neighbours
  if (trees) {
    for (let dz = -1; dz <= 1; dz++)
      for (let dx = -1; dx <= 1; dx++) {
        for (const t of chunkTrees(seed, cx + dx, cz + dz)) placeTree(out, cx, cz, t, c.si)
      }
  }
  return out
}

/** A dry, open land column near (x0, z0) to spawn on. */
export const findSpawn = (seed: number, x0 = 0, z0 = 0) => {
  for (let r = 0; r <= 512; r += 4) {
    const steps = r === 0 ? 1 : Math.ceil((2 * Math.PI * r) / 4)
    for (let s = 0; s < steps; s++) {
      const a = (s / steps) * Math.PI * 2
      const x = Math.round(x0 + Math.cos(a) * r)
      const z = Math.round(z0 + Math.sin(a) * r)
      const h = terrainHeight(seed, x, z)
      if (h <= SEA_LEVEL + 1 || h > SEA_LEVEL + 24) continue
      const b = biomeAt(seed, x, z)
      if (b === BIOME.ocean || b === BIOME.peaks) continue
      if (isCarved(seed, x, h, z, h) || isCarved(seed, x, h - 1, z, h)) continue
      return { x: x + 0.5, y: h + 1, z: z + 0.5 }
    }
  }
  return { x: x0 + 0.5, y: terrainHeight(seed, x0, z0) + 1, z: z0 + 0.5 }
}
