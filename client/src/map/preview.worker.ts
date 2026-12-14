/**
 * Map preview of land nobody has explored yet, worked out from the world's seed (the world map shows
 * it, a little dimmed, round the explored chunks): the ground's height, the biome's ground (grass,
 * sand, snow, stone, red sand...), water darker with depth, the same north-slope shading as the
 * explored map, and (fine tiles) the trees' crowns. Not the buildings, caves or what players changed:
 * a chunk shows its real tile once someone has been near it.
 *
 * Two kinds of tile per chunk: coarse (4 x 4, one sample every 4 blocks: a whole zoomed-out screen in
 * well under a second) and fine (16 x 16 with trees, about 1 ms a chunk).
 */
import { B } from '../../../server/src/sim/blocks.ts'
import { CHUNK, SEA_LEVEL } from '../../../server/src/sim/constants.ts'
import { isCinder } from '../../../server/src/sim/cinder.ts'
import { isDrift } from '../../../server/src/sim/drift.ts'
import { isSky } from '../../../server/src/sim/skylands.ts'
import { WOODS } from '../../../server/src/sim/content/index.ts'
import { BIOME, biomeOf, chunkExtraTrees, chunkTrees, climate, refineBiome, terrainHeight } from '../../../server/src/sim/worldgen.ts'

export type PreviewInit = { type: 'init'; seed: number; version: number; colors: Uint32Array }
export type PreviewJob = { type: 'job'; id: number; fine: boolean; list: Int32Array }
export type PreviewDone = { id: number; fine: boolean; list: Int32Array; data: Uint32Array }

const ids = B as unknown as Record<string, number>
const rgba = (r: number, g: number, b: number) => ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0
const scale = (c: number, f: number) => rgba(Math.min(255, (c & 255) * f), Math.min(255, ((c >>> 8) & 255) * f), Math.min(255, ((c >>> 16) & 255) * f))
const mixc = (a: number, b: number, t: number) =>
  rgba((a & 255) * (1 - t) + (b & 255) * t, ((a >>> 8) & 255) * (1 - t) + ((b >>> 8) & 255) * t, ((a >>> 16) & 255) * (1 - t) + ((b >>> 16) & 255) * t)
/** unexplored land is shown a little darker than explored */
const DIM = 0.84
const CINDER = rgba(78, 34, 26)
const DRIFT = rgba(126, 116, 178)
/** the Skylands, unexplored: open sky (the islands show once seen) */
const SKY = rgba(150, 192, 232)
const WATER = rgba(63, 118, 228)

let seed = 0
let version = 1
let colors: Uint32Array = new Uint32Array(0)
const color = (id: number, fallback: number) => colors[id] || fallback
const leavesOf = (wood: string | undefined) => (wood ? ids[`${wood}_leaves`] ?? ids.oak_leaves : ids.oak_leaves)

/** the biome at a column whose height is known (biomeAt without working the height out again) */
const biomeWith = (x: number, z: number, h: number) => {
  const { t, m } = climate(seed, x, z)
  const b = biomeOf(h, t, m)
  return version >= 2 ? refineBiome(b, h, t, m) : b
}

/** the colour of the ground at a column (no shading); `rough`: a coarse sample stands for 4 x 4 blocks
 *  (patchy ground is blended, not picked by a pattern the sample grid would always hit the same way) */
const ground = (x: number, z: number, h: number, b: number, rough = false) => {
  if (h < SEA_LEVEL) return scale(color(B.water, WATER), Math.max(0.55, 1 - (SEA_LEVEL - h) * 0.04))
  switch (b) {
    case BIOME.desert:
    case BIOME.beach:
      return color(B.sand, rgba(219, 207, 163))
    case BIOME.snowy:
      return h <= SEA_LEVEL + 1 ? color(B.sand, 0) : color(B.snowy_grass, rgba(240, 245, 250))
    case BIOME.mountains:
      return h > SEA_LEVEL + 27 ? color(B.stone, 0) : color(B.grass_block, 0)
    case BIOME.peaks:
      return h > SEA_LEVEL + 42 ? color(B.snow_block, 0) : color(B.stone, 0)
    case BIOME.canyon:
      return (h & 3) < 2 ? color(B.red_sand, 0) : color(B.terracotta, 0)
    case BIOME.glacier:
      return color(B.snow_block, 0)
    case BIOME.marsh:
      if (rough) return mixc(color(B.grass_block, 0), color(B.mud, 0), 0.25)
      return ((x * 7 + z * 13) & 3) === 0 ? color(B.mud, 0) : color(B.grass_block, 0)
    case BIOME.redwood_grove:
      if (rough) return mixc(color(B.grass_block, 0), color(B.moss_block, 0), 0.5)
      return ((x * 5 + z * 11) & 1) === 0 ? color(B.moss_block, 0) : color(B.grass_block, 0)
    default:
      return color(B.grass_block, 0)
  }
}

/** a wooded biome's crowns, and how much of the ground they cover seen from above (coarse tiles blend
 *  them in, about as much as the full tiles' tree dots darken it) */
const canopyOf = (b: number): [number, number] =>
  b === BIOME.forest ? [color(ids.oak_leaves, 0), 0.35] : b === BIOME.autumn_forest ? [color(version >= 5 ? ids.red_oak_leaves : ids.oak_leaves, 0), 0.3] : b === BIOME.redwood_grove ? [color(leavesOf('redwood'), 0), 0.4] : [0, 0]

const heights = new Int16Array(CHUNK * (CHUNK + 1))

const fineTile = (cx: number, cz: number, out: Uint32Array, at: number) => {
  const ox = cx * CHUNK
  const oz = cz * CHUNK
  // the row north of the chunk too (its shading compares with it)
  for (let lz = -1; lz < CHUNK; lz++)
    for (let lx = 0; lx < CHUNK; lx++) heights[(lz + 1) * CHUNK + lx] = terrainHeight(seed, ox + lx, oz + lz)
  for (let lz = 0; lz < CHUNK; lz++)
    for (let lx = 0; lx < CHUNK; lx++) {
      const x = ox + lx
      const z = oz + lz
      if (isCinder(x) || isDrift(z) || isSky(x)) {
        out[at + lz * CHUNK + lx] = scale(isCinder(x) ? CINDER : isDrift(z) ? DRIFT : SKY, DIM)
        continue
      }
      const h = heights[(lz + 1) * CHUNK + lx]
      const hn = heights[lz * CHUNK + lx]
      let c = ground(x, z, h, biomeWith(x, z, h))
      if (h >= SEA_LEVEL) c = scale(c, h > hn ? 1.15 : h < hn ? 0.82 : 1)
      out[at + lz * CHUNK + lx] = scale(c, DIM)
    }
  // tree crowns, from the trees of this chunk and its neighbours (a crown reaches over the border)
  for (let dz = -1; dz <= 1; dz++)
    for (let dx = -1; dx <= 1; dx++) {
      if (isCinder((cx + dx) * CHUNK) || isDrift((cz + dz) * CHUNK) || isSky((cx + dx) * CHUNK)) continue
      for (const list of [chunkTrees(seed, cx + dx, cz + dz), chunkExtraTrees(seed, cx + dx, cz + dz)])
        for (const t of list) {
          if (t.ground < SEA_LEVEL) continue
          const cactus = t.kind === 3
          const wood = t.kind >= 10 ? WOODS[t.kind - 10]?.id : WOODS[t.kind]?.id
          // (generation 5: the autumn forest's oaks and birches wear red and gold)
          const fall = version >= 5 && (wood === 'oak' || wood === 'birch') && biomeWith(t.x, t.z, t.ground) === BIOME.autumn_forest
          const leaf = cactus ? color(ids.cactus, rgba(80, 140, 60)) : color(fall ? (wood === 'oak' ? ids.red_oak_leaves : ids.golden_birch_leaves) : leavesOf(wood), rgba(60, 110, 40))
          const r = cactus ? 0 : wood === 'redwood' ? 3 : 2
          for (let z = t.z - r; z <= t.z + r; z++)
            for (let x = t.x - r; x <= t.x + r; x++) {
              const lx = x - ox
              const lz = z - oz
              if (lx < 0 || lz < 0 || lx >= CHUNK || lz >= CHUNK) continue
              const d = (x - t.x) ** 2 + (z - t.z) ** 2
              if (d > r * r + 1) continue
              // lit from the north like the ground: the crown's north side brighter
              out[at + lz * CHUNK + lx] = scale(leaf, DIM * (z < t.z ? 1.12 : z > t.z && d > 1 ? 0.85 : 1))
            }
        }
    }
}

const coarseTile = (cx: number, cz: number, out: Uint32Array, at: number) => {
  for (let sz = 0; sz < 4; sz++)
    for (let sx = 0; sx < 4; sx++) {
      const x = cx * CHUNK + sx * 4 + 2
      const z = cz * CHUNK + sz * 4 + 2
      if (isCinder(x) || isDrift(z) || isSky(x)) {
        out[at + sz * 4 + sx] = scale(isCinder(x) ? CINDER : isDrift(z) ? DRIFT : SKY, DIM)
        continue
      }
      const h = terrainHeight(seed, x, z)
      const b = biomeWith(x, z, h)
      let c = ground(x, z, h, b, true)
      if (h >= SEA_LEVEL) {
        const [canopy, cover] = canopyOf(b)
        if (canopy) c = mixc(c, canopy, cover)
        const hn = terrainHeight(seed, x, z - 4)
        c = scale(c, h > hn + 1 ? 1.12 : h < hn - 1 ? 0.85 : 1)
      }
      out[at + sz * 4 + sx] = scale(c, DIM)
    }
}

self.onmessage = (e: MessageEvent<PreviewInit | PreviewJob>) => {
  const m = e.data
  if (m.type === 'init') {
    seed = m.seed
    version = m.version
    colors = m.colors
    return
  }
  const n = m.list.length / 2
  const size = m.fine ? CHUNK * CHUNK : 16
  const data = new Uint32Array(n * size)
  for (let i = 0; i < n; i++) (m.fine ? fineTile : coarseTile)(m.list[i * 2], m.list[i * 2 + 1], data, i * size)
  const done: PreviewDone = { id: m.id, fine: m.fine, list: m.list, data }
  ;(self as unknown as Worker).postMessage(done, [data.buffer, m.list.buffer])
}
