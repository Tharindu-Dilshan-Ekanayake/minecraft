/**
 * Chunk mesher (runs in the worker, pure TypeScript so it can be tested in Node).
 *
 * - Only faces next to air / see-through blocks are emitted (face culling).
 * - Sky light and block light (torches, lava, lit furnaces) are flood-filled
 *   over the chunk plus an 8-block apron from its neighbours, then sampled
 *   per vertex (smooth lighting) together with ambient occlusion.
 * - Output is compact: Uint16 positions (1/16 block units, chunk-local),
 *   Uint16 atlas UVs (1/16 texel units), Uint8 colour (tint x shade x AO)
 *   and Uint8 light (sky, block).
 */
import {
  B,
  CULL_SAME,
  FACE_TILES,
  LIGHT_EMIT,
  LIGHT_OPACITY,
  OPAQUE,
  RENDER,
  RENDER_CACTUS,
  RENDER_CUBE,
  RENDER_LIQUID,
  RENDER_NONE,
  RENDER_TORCH,
  TINT,
  TINT_BIRCH,
  TINT_FOLIAGE,
  TINT_GRASS,
  TINT_SPRUCE,
  TINT_WATER
} from '../../../server/src/sim/blocks.ts'
import { CHUNK, HEIGHT } from '../../../server/src/sim/constants.ts'
import { climate } from '../../../server/src/sim/worldgen.ts'

export const ATLAS_TILES = 16 // tiles per row (256 px atlas of 16 px tiles)
const TILE = 256 // one tile in packed uv units (16 texels * 16)
const INSET = 2 // keep uvs 1/8 texel inside the tile (no bleeding)

const APRON = 8
const RX = CHUNK + 2 * APRON
const RZ = CHUNK + 2 * APRON
const LAYER = RX * RZ
const MAX_RY = HEIGHT + 2
const REGION_SIZE = LAYER * MAX_RY

export type MeshArrays = {
  position: Uint16Array
  uv: Uint16Array
  color: Uint8Array
  light: Uint8Array
  index: Uint16Array | Uint32Array
  vertices: number
}
export type ChunkMesh = { opaque: MeshArrays | null; water: MeshArrays | null; minY: number; maxY: number }

// ------------------------------------------------------------ face tables
// face order: +x, -x, +y, -y, +z, -z ; corners BL, BR, TR, TL seen from outside
const FACE_N = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1]
]
const FACE_SHADE = [0.6, 0.6, 1.0, 0.5, 0.8, 0.8]
const FACE_CORNERS = [
  [[1, 0, 1], [1, 0, 0], [1, 1, 0], [1, 1, 1]],
  [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]],
  [[0, 1, 1], [1, 1, 1], [1, 1, 0], [0, 1, 0]],
  [[1, 0, 1], [0, 0, 1], [0, 0, 0], [1, 0, 0]],
  [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]],
  [[1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0]]
]
const AXIS_STRIDE = [1, LAYER, RX] // x, y, z in region index space
const AO_CURVE = [1.0, 0.78, 0.62, 0.48]

// region offsets per face: front cell, and per corner the two side cells + diagonal
const FRONT = new Int32Array(6)
const SIDE1 = new Int32Array(24)
const SIDE2 = new Int32Array(24)
for (let f = 0; f < 6; f++) {
  const n = FACE_N[f]
  FRONT[f] = n[0] * AXIS_STRIDE[0] + n[1] * AXIS_STRIDE[1] + n[2] * AXIS_STRIDE[2]
  const normalAxis = n[0] !== 0 ? 0 : n[1] !== 0 ? 1 : 2
  const axes = [0, 1, 2].filter(a => a !== normalAxis)
  for (let k = 0; k < 4; k++) {
    const c = FACE_CORNERS[f][k]
    SIDE1[f * 4 + k] = (c[axes[0]] ? 1 : -1) * AXIS_STRIDE[axes[0]]
    SIDE2[f * 4 + k] = (c[axes[1]] ? 1 : -1) * AXIS_STRIDE[axes[1]]
  }
}

// ------------------------------------------------------------ tints

const hex = (h: number) => [(h >> 16) & 255, (h >> 8) & 255, h & 255]
const GRASS_DRY = hex(0xbfb755)
const GRASS_MID = hex(0x91bd59)
const GRASS_LUSH = hex(0x79c05a)
const GRASS_COLD = hex(0x80b497)
const FOLIAGE_DRY = hex(0xaea42a)
const FOLIAGE_MID = hex(0x77ab2f)
const FOLIAGE_LUSH = hex(0x59ae30)
const FOLIAGE_COLD = hex(0x60a17b)
const BIRCH = hex(0x80a755)
const SPRUCE = hex(0x619961)
const WATER = hex(0x3f76e4)
const WHITE = [255, 255, 255]

const smooth = (a: number, b: number, v: number) => {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)))
  return t * t * (3 - 2 * t)
}
const mix3 = (a: number[], b: number[], t: number, out: number[]) => {
  out[0] = a[0] + (b[0] - a[0]) * t
  out[1] = a[1] + (b[1] - a[1]) * t
  out[2] = a[2] + (b[2] - a[2]) * t
  return out
}
const tmpA = [0, 0, 0]
const tmpB = [0, 0, 0]
const climateTint = (dry: number[], mid: number[], lush: number[], cold: number[], t: number, m: number, out: Uint8Array, at: number) => {
  mix3(dry, mid, smooth(-0.12, 0.12, m), tmpA)
  mix3(tmpA, lush, smooth(0.05, 0.3, m), tmpB)
  mix3(tmpB, cold, smooth(-0.08, -0.28, t), tmpA)
  out[at] = tmpA[0]
  out[at + 1] = tmpA[1]
  out[at + 2] = tmpA[2]
}

// ------------------------------------------------------------ scratch

const region = new Uint8Array(REGION_SIZE)
const sky = new Uint8Array(REGION_SIZE)
const blk = new Uint8Array(REGION_SIZE)
const QUEUE = 1 << 19
const queue = new Int32Array(QUEUE)
const grassTint = new Uint8Array(CHUNK * CHUNK * 3)
const foliageTint = new Uint8Array(CHUNK * CHUNK * 3)

class Builder {
  constructor(maxFaces: number) {
    this.max = maxFaces
    this.pos = new Uint16Array(maxFaces * 12)
    this.uv = new Uint16Array(maxFaces * 8)
    this.col = new Uint8Array(maxFaces * 12)
    this.lit = new Uint8Array(maxFaces * 8)
    this.idx = new Uint32Array(maxFaces * 6)
  }
  max: number
  pos: Uint16Array
  uv: Uint16Array
  col: Uint8Array
  lit: Uint8Array
  idx: Uint32Array
  v = 0
  i = 0
  minY = 1e9
  maxY = -1
  reset() {
    this.v = 0
    this.i = 0
    this.minY = 1e9
    this.maxY = -1
  }
  vertex(x: number, y: number, z: number, u: number, w: number, r: number, g: number, b: number, s: number, l: number) {
    const v = this.v++
    this.pos[v * 3] = x
    this.pos[v * 3 + 1] = y
    this.pos[v * 3 + 2] = z
    this.uv[v * 2] = u
    this.uv[v * 2 + 1] = w
    this.col[v * 3] = r
    this.col[v * 3 + 1] = g
    this.col[v * 3 + 2] = b
    this.lit[v * 2] = s
    this.lit[v * 2 + 1] = l
    if (y < this.minY) this.minY = y
    if (y > this.maxY) this.maxY = y
  }
  quad(flip: boolean) {
    const b = this.v - 4
    const i = this.i
    if (flip) {
      this.idx[i] = b + 1
      this.idx[i + 1] = b + 2
      this.idx[i + 2] = b + 3
      this.idx[i + 3] = b + 1
      this.idx[i + 4] = b + 3
      this.idx[i + 5] = b
    } else {
      this.idx[i] = b
      this.idx[i + 1] = b + 1
      this.idx[i + 2] = b + 2
      this.idx[i + 3] = b
      this.idx[i + 4] = b + 2
      this.idx[i + 5] = b + 3
    }
    this.i += 6
  }
  full() {
    return this.v + 4 > this.max * 4
  }
  output(): MeshArrays | null {
    if (this.v === 0) return null
    const n = this.v
    return {
      position: this.pos.slice(0, n * 3),
      uv: this.uv.slice(0, n * 2),
      color: this.col.slice(0, n * 3),
      light: this.lit.slice(0, n * 2),
      index: n > 65535 ? this.idx.slice(0, this.i) : Uint16Array.from(this.idx.subarray(0, this.i)),
      vertices: n
    }
  }
}

const opaqueOut = new Builder(65536)
const waterOut = new Builder(16384)

// ------------------------------------------------------------ lighting

const propagate = (light: Uint8Array, head: number, tail: number, ry: number) => {
  const limit = LAYER * ry
  while (head !== tail) {
    const i = queue[head]
    head = (head + 1) & (QUEUE - 1)
    const L = light[i]
    if (L <= 1) continue
    const y = (i / LAYER) | 0
    const rem = i - y * LAYER
    const rz = (rem / RX) | 0
    const rx = rem - rz * RX
    for (let d = 0; d < 6; d++) {
      let n: number
      if (d === 0) { if (rx + 1 >= RX) continue; n = i + 1 }
      else if (d === 1) { if (rx === 0) continue; n = i - 1 }
      else if (d === 2) { if (rz + 1 >= RZ) continue; n = i + RX }
      else if (d === 3) { if (rz === 0) continue; n = i - RX }
      else if (d === 4) { if (y + 1 >= ry) continue; n = i + LAYER }
      else { if (y === 0) continue; n = i - LAYER }
      if (n >= limit) continue
      const id = region[n]
      if (OPAQUE[id]) continue
      const nl = L - 1 - LIGHT_OPACITY[id]
      if (nl > light[n]) {
        light[n] = nl
        queue[tail] = n
        tail = (tail + 1) & (QUEUE - 1)
      }
    }
  }
}

// ------------------------------------------------------------ main entry

/**
 * Mesh chunk (cx, cz). `neighbour(dx, dz)` returns chunk data for dx, dz in -1..1
 * (undefined -> treated as air).
 */
export const meshChunk = (seed: number, cx: number, cz: number, neighbour: (dx: number, dz: number) => Uint8Array | undefined): ChunkMesh => {
  const centre = neighbour(0, 0)
  if (!centre) return { opaque: null, water: null, minY: 0, maxY: 0 }

  // y range of the centre chunk and of the whole region
  let cMin = HEIGHT
  let cMax = -1
  for (let i = 0; i < centre.length; i++) {
    if (centre[i] !== B.air) {
      const y = i >> 8
      if (y < cMin) cMin = y
      if (y > cMax) cMax = y
    }
  }
  if (cMax < 0) return { opaque: null, water: null, minY: 0, maxY: 0 }

  const chunks: (Uint8Array | undefined)[] = []
  for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) chunks.push(neighbour(dx, dz))

  // region top: highest non-air block among the region columns
  let rMax = cMax
  for (let rz = 0; rz < RZ; rz++)
    for (let rx = 0; rx < RX; rx++) {
      const ox = rx - APRON
      const oz = rz - APRON
      const dx = ox < 0 ? -1 : ox >= CHUNK ? 1 : 0
      const dz = oz < 0 ? -1 : oz >= CHUNK ? 1 : 0
      const data = chunks[(dz + 1) * 3 + dx + 1]
      if (!data) continue
      const col = ((oz - dz * CHUNK) << 4) | (ox - dx * CHUNK)
      for (let y = HEIGHT - 1; y > rMax; y--) if (data[(y << 8) | col] !== B.air) { rMax = y; break }
    }
  const RY = Math.min(MAX_RY, rMax + 3)

  // 1. copy blocks into the region
  for (let rz = 0; rz < RZ; rz++)
    for (let rx = 0; rx < RX; rx++) {
      const ox = rx - APRON
      const oz = rz - APRON
      const dx = ox < 0 ? -1 : ox >= CHUNK ? 1 : 0
      const dz = oz < 0 ? -1 : oz >= CHUNK ? 1 : 0
      const data = chunks[(dz + 1) * 3 + dx + 1]
      const col = ((oz - dz * CHUNK) << 4) | (ox - dx * CHUNK)
      const base = rz * RX + rx
      for (let y = 0; y < RY; y++) region[y * LAYER + base] = data && y < HEIGHT ? data[(y << 8) | col] : B.air
    }

  // 2. sky light: straight down, then flood fill sideways / into caves
  for (let c = 0; c < LAYER; c++) {
    let L = 15
    for (let y = RY - 1; y >= 0; y--) {
      const i = y * LAYER + c
      const id = region[i]
      if (OPAQUE[id]) L = 0
      else if (L > 0) L = Math.max(0, L - LIGHT_OPACITY[id])
      sky[i] = L
      blk[i] = 0
    }
  }
  let tail = 0
  const regionCells = LAYER * RY
  for (let i = 0; i < regionCells; i++) {
    const L = sky[i]
    if (L < 2) continue
    if (OPAQUE[region[i]]) continue
    const y = (i / LAYER) | 0
    const rem = i - y * LAYER
    const rz = (rem / RX) | 0
    const rx = rem - rz * RX
    const want = L - 1
    if (
      (rx + 1 < RX && sky[i + 1] < want && !OPAQUE[region[i + 1]]) ||
      (rx > 0 && sky[i - 1] < want && !OPAQUE[region[i - 1]]) ||
      (rz + 1 < RZ && sky[i + RX] < want && !OPAQUE[region[i + RX]]) ||
      (rz > 0 && sky[i - RX] < want && !OPAQUE[region[i - RX]]) ||
      (y > 0 && sky[i - LAYER] < want && !OPAQUE[region[i - LAYER]])
    ) {
      queue[tail] = i
      tail = (tail + 1) & (QUEUE - 1)
    }
  }
  propagate(sky, 0, tail, RY)

  // 3. block light from emitters
  tail = 0
  for (let i = 0; i < regionCells; i++) {
    const e = LIGHT_EMIT[region[i]]
    if (e > 0) {
      blk[i] = e
      queue[tail] = i
      tail = (tail + 1) & (QUEUE - 1)
    }
  }
  if (tail > 0) propagate(blk, 0, tail, RY)

  // 4. tints per column
  for (let lz = 0; lz < CHUNK; lz++)
    for (let lx = 0; lx < CHUNK; lx++) {
      const { t, m } = climate(seed, cx * CHUNK + lx, cz * CHUNK + lz)
      const at = (lz * CHUNK + lx) * 3
      climateTint(GRASS_DRY, GRASS_MID, GRASS_LUSH, GRASS_COLD, t, m, grassTint, at)
      climateTint(FOLIAGE_DRY, FOLIAGE_MID, FOLIAGE_LUSH, FOLIAGE_COLD, t, m, foliageTint, at)
    }

  // 5. faces
  opaqueOut.reset()
  waterOut.reset()
  const top = Math.min(cMax, HEIGHT - 1)
  for (let y = cMin; y <= top; y++)
    for (let lz = 0; lz < CHUNK; lz++)
      for (let lx = 0; lx < CHUNK; lx++) {
        const ri = y * LAYER + (lz + APRON) * RX + (lx + APRON)
        const id = region[ri]
        const render = RENDER[id]
        if (render === RENDER_NONE) continue
        if (render === RENDER_CUBE) emitCube(id, ri, lx, y, lz, regionCells)
        else if (render === RENDER_LIQUID) emitLiquid(id, ri, lx, y, lz, regionCells)
        else if (render === RENDER_TORCH) emitTorch(id, ri, lx, y, lz)
        else if (render === RENDER_CACTUS) emitCactus(id, ri, lx, y, lz, regionCells)
      }

  const minY = Math.min(opaqueOut.minY, waterOut.minY) / 16
  const maxY = Math.max(opaqueOut.maxY, waterOut.maxY) / 16
  return { opaque: opaqueOut.output(), water: waterOut.output(), minY: Math.floor(minY), maxY: Math.ceil(maxY) }
}

// ------------------------------------------------------------ emitters

const cellAt = (i: number, cells: number) => (i < 0 ? B.bedrock : i >= cells ? B.air : region[i])
const skyAt = (i: number, cells: number) => (i < 0 ? 0 : i >= cells ? 15 : sky[i])
const blkAt = (i: number, cells: number) => (i < 0 || i >= cells ? 0 : blk[i])

const tileU = (tile: number) => (tile % ATLAS_TILES) * TILE
const tileV = (tile: number) => Math.floor(tile / ATLAS_TILES) * TILE

const tintFor = (id: number, face: number, lx: number, lz: number, out: number[]) => {
  const t = TINT[id]
  const at = (lz * CHUNK + lx) * 3
  if (t === TINT_GRASS) {
    if (face !== 2) return WHITE
    out[0] = grassTint[at]
    out[1] = grassTint[at + 1]
    out[2] = grassTint[at + 2]
    return out
  }
  if (t === TINT_FOLIAGE) {
    out[0] = foliageTint[at]
    out[1] = foliageTint[at + 1]
    out[2] = foliageTint[at + 2]
    return out
  }
  if (t === TINT_BIRCH) return BIRCH
  if (t === TINT_SPRUCE) return SPRUCE
  if (t === TINT_WATER) return WATER
  return WHITE
}
const tintTmp = [0, 0, 0]
const occ = [0, 0, 0, 0]
const vSky = [0, 0, 0, 0]
const vBlk = [0, 0, 0, 0]

/** smooth light + AO for the 4 corners of face f of the block at ri */
const sampleCorners = (f: number, ri: number, cells: number, ao: boolean) => {
  const F = ri + FRONT[f]
  const fs = skyAt(F, cells)
  const fb = blkAt(F, cells)
  for (let k = 0; k < 4; k++) {
    const o1 = SIDE1[f * 4 + k]
    const o2 = SIDE2[f * 4 + k]
    const s1 = F + o1
    const s2 = F + o2
    const sc = F + o1 + o2
    const a1 = OPAQUE[cellAt(s1, cells)]
    const a2 = OPAQUE[cellAt(s2, cells)]
    const ac = OPAQUE[cellAt(sc, cells)]
    occ[k] = ao ? (a1 && a2 ? 3 : a1 + a2 + ac) : 0
    let ss = fs
    let sb = fb
    let n = 1
    if (!a1) { ss += skyAt(s1, cells); sb += blkAt(s1, cells); n++ }
    if (!a2) { ss += skyAt(s2, cells); sb += blkAt(s2, cells); n++ }
    if (!ac && !(a1 && a2)) { ss += skyAt(sc, cells); sb += blkAt(sc, cells); n++ }
    vSky[k] = Math.round((ss / n) * 17)
    vBlk[k] = Math.round((sb / n) * 17)
  }
}

const emitFace = (out: Builder, id: number, f: number, lx: number, y: number, lz: number, tint: number[], yTop = 16, inset = 0) => {
  if (out.full()) return
  const tile = FACE_TILES[id * 6 + f]
  const u0 = tileU(tile) + INSET
  const u1 = tileU(tile) + TILE - INSET
  const v0 = tileV(tile) + INSET
  const v1 = tileV(tile) + TILE - INSET
  const shade = FACE_SHADE[f]
  const corners = FACE_CORNERS[f]
  const bx = lx * 16
  const by = y * 16
  const bz = lz * 16
  for (let k = 0; k < 4; k++) {
    const c = corners[k]
    const a = AO_CURVE[occ[k]] * shade
    let px = c[0] * 16
    let pz = c[2] * 16
    // cactus: sides pulled in by 1/16
    if (inset) {
      if (f === 0) px = 16 - inset
      else if (f === 1) px = inset
      else if (f === 4) pz = 16 - inset
      else if (f === 5) pz = inset
    }
    out.vertex(
      bx + px,
      by + (c[1] ? yTop : 0),
      bz + pz,
      k === 0 || k === 3 ? u0 : u1,
      k >= 2 ? v0 : v1,
      tint[0] * a,
      tint[1] * a,
      tint[2] * a,
      vSky[k],
      vBlk[k]
    )
  }
  out.quad(occ[0] + occ[2] > occ[1] + occ[3])
}

const emitCube = (id: number, ri: number, lx: number, y: number, lz: number, cells: number) => {
  const cull = CULL_SAME[id]
  for (let f = 0; f < 6; f++) {
    const n = cellAt(ri + FRONT[f], cells)
    if (OPAQUE[n]) continue
    if (cull && n === id) continue
    sampleCorners(f, ri, cells, true)
    emitFace(opaqueOut, id, f, lx, y, lz, tintFor(id, f, lx, lz, tintTmp))
  }
}

const emitCactus = (id: number, ri: number, lx: number, y: number, lz: number, cells: number) => {
  for (let f = 0; f < 6; f++) {
    if (f === 2 || f === 3) {
      const n = cellAt(ri + FRONT[f], cells)
      if (OPAQUE[n] || n === id) continue
    }
    sampleCorners(f, ri, cells, false)
    emitFace(opaqueOut, id, f, lx, y, lz, WHITE, 16, f === 2 || f === 3 ? 0 : 1)
  }
}

const emitLiquid = (id: number, ri: number, lx: number, y: number, lz: number, cells: number) => {
  const out = id === B.water ? waterOut : opaqueOut
  const above = cellAt(ri + LAYER, cells)
  const yTop = above === id ? 16 : 14
  for (let f = 0; f < 6; f++) {
    const n = cellAt(ri + FRONT[f], cells)
    if (n === id || OPAQUE[n]) continue
    sampleCorners(f, ri, cells, false)
    emitFace(out, id, f, lx, y, lz, tintFor(id, f, lx, lz, tintTmp), yTop)
  }
}

// torch: a 2 x 10 x 2 px stick in the middle of the cell, lit by its own light
const emitTorch = (id: number, ri: number, lx: number, y: number, lz: number) => {
  const tile = FACE_TILES[id * 6]
  const tu = tileU(tile)
  const tv = tileV(tile)
  const s = Math.round(sky[ri] * 17)
  const l = Math.round(blk[ri] * 17)
  const bx = lx * 16
  const by = y * 16
  const bz = lz * 16
  for (let f = 0; f < 6; f++) {
    if (opaqueOut.full()) return
    const shade = FACE_SHADE[f]
    const corners = FACE_CORNERS[f]
    // uv sub-rect (texels): sides x 7..9 y 6..16, top y 6..8, bottom y 14..16
    const ty0 = f === 2 ? 6 : f === 3 ? 14 : 6
    const ty1 = f === 2 ? 8 : 16
    const u0 = tu + 7 * 16
    const u1 = tu + 9 * 16
    const v0 = tv + ty0 * 16
    const v1 = tv + ty1 * 16
    const c255 = 255 * shade
    for (let k = 0; k < 4; k++) {
      const c = corners[k]
      opaqueOut.vertex(bx + (c[0] ? 9 : 7), by + (c[1] ? 10 : 0), bz + (c[2] ? 9 : 7), k === 0 || k === 3 ? u0 : u1, k >= 2 ? v0 : v1, c255, c255, c255, s, l)
    }
    opaqueOut.quad(false)
  }
}
