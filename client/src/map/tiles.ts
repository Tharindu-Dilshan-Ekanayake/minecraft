/**
 * Top-down map colours for the minimap and the world map (mod-style).
 *
 * - One 16 x 16 colour tile per chunk (1 KB), built when the chunk's data
 *   arrives and rebuilt when one of its blocks changes. Tiles stay after the
 *   chunk unloads (explored area), capped at MAX_TILES (oldest dropped).
 * - Block colours are the average of each block's top texture in the atlas
 *   (biome tints applied), so the map always matches the world.
 * - Shading like a paper map: brighter where the ground rises to the north,
 *   darker where it falls; water darkens with depth.
 * - Unexplored land: a preview worked out from the seed (preview.worker.ts), a
 *   little dimmed, asked for by the world map for the area it shows (rough
 *   4 x 4 tiles first, then full ones when zoomed in). Explored tiles win.
 */
import { BLOCK_DEFS, BLOCK_LIMIT, B, FACE_TILES, LIQUID, TINT, TINT_WATER } from '../../../server/src/sim/blocks.ts'
import { CHUNK, SEA_LEVEL } from '../../../server/src/sim/constants.ts'
import { chunkKey } from '../../../server/src/sim/voxel.ts'
import { GEN_VOID } from '../../../server/src/sim/worldgen.ts'
import { atlasCanvas, atlasReady, TINTS } from '../voxel/atlas'
import { ATLAS_TILES } from '../voxel/mesher'
import type VoxelTerrain from '../voxel'
import PreviewWorker from './preview.worker?worker'
import type { PreviewDone, PreviewInit, PreviewJob } from './preview.worker'

/** explored chunks kept (1 KB each) */
const MAX_TILES = 4096
/** preview tiles kept: full (1 KB) and rough (64 bytes) */
const MAX_FINE = 8192
const MAX_COARSE = 40000
/** chunks per preview job (a job is ~50 ms of the worker's time either way) */
const FINE_JOB = 48
const COARSE_JOB = 1024
const WATER_TINT: [number, number, number] = [63, 118, 228]

/** RGBA packed little-endian (what a Uint32Array view of ImageData expects) */
const rgba = (r: number, g: number, b: number, a = 255) => ((a << 24) | (b << 16) | (g << 8) | r) >>> 0

export default class MapTiles {
  constructor(terrain: VoxelTerrain) {
    this.terrain = terrain
    terrain.onChunk = (cx, cz) => this.dirty.add(chunkKey(cx, cz))
    terrain.onEdit = (x, _y, z) => {
      const cx = Math.floor(x / CHUNK)
      const cz = Math.floor(z / CHUNK)
      this.dirty.add(chunkKey(cx, cz))
      // the chunk to the south shades against this one's northern edge
      if (z - cz * CHUNK === CHUNK - 1) this.dirty.add(chunkKey(cx, cz + 1))
    }
    void atlasReady.then(() => {
      this.computeColors()
      // tiles built before the colours existed are redone
      for (const key of this.tiles.keys()) this.dirty.add(key)
    })
  }

  terrain: VoxelTerrain
  /** chunk key -> 256 packed colours (row-major z, x); 0 = unknown */
  tiles = new Map<number, Uint32Array>()
  /** bumps whenever a tile changes (map views redraw) */
  version = 0
  private dirty = new Set<number>()
  private colors = new Uint32Array(BLOCK_LIMIT)
  private ready = false
  /** unexplored land worked out from the seed: chunk key -> 256 colours (fine) or 16 (coarse, 4 x 4) */
  private fine = new Map<number, Uint32Array>()
  private coarse = new Map<number, Uint32Array>()
  private worker: Worker | null = null
  /** the world the previews are of (seed : generation version) */
  private previewWorld = ''
  /** jobs answered for an older world or view are dropped */
  private jobId = 0
  private busy = false
  /** chunks still to preview, nearest the view's centre first: key * 2 + (1 fine, 0 coarse) */
  private queue: number[] = []
  private queueAt = 0
  private viewKey = ''

  /** forget everything (another world) */
  clear() {
    this.tiles.clear()
    this.dirty.clear()
    this.clearPreview()
    this.version++
  }

  private clearPreview() {
    this.fine.clear()
    this.coarse.clear()
    this.queue.length = 0
    this.queueAt = 0
    this.viewKey = ''
    this.jobId++
    this.busy = false
  }

  /**
   * The world map shows blocks [x0, x1) x [z0, z1): preview the unexplored chunks there, nearest the
   * centre first (rough tiles for all of them, then full ones if `fine`). Cheap to call every redraw.
   */
  /**
   * Start the preview worker now (its script loads while the internet is there): the title calls it a
   * little after start, so the map still fills in if the connection goes before a world is played.
   */
  warm() {
    if (this.worker) return
    this.worker = new PreviewWorker()
    this.worker.onmessage = this.onPreview
  }

  wantPreview(x0: number, z0: number, x1: number, z1: number, fine: boolean) {
    // (One Block's void has no land to foresee: the map shows what is built)
    if (!this.ready || this.terrain.genVersion === GEN_VOID) return
    const world = `${this.terrain.seed}:${this.terrain.genVersion}`
    if (world !== this.previewWorld) {
      this.previewWorld = world
      this.clearPreview()
      this.warm()
      const init: PreviewInit = { type: 'init', seed: this.terrain.seed, version: this.terrain.genVersion, colors: this.colors }
      this.worker?.postMessage(init)
    }
    const cx0 = Math.floor(x0 / CHUNK)
    const cz0 = Math.floor(z0 / CHUNK)
    const cx1 = Math.floor((x1 - 1) / CHUNK)
    const cz1 = Math.floor((z1 - 1) / CHUNK)
    const view = `${cx0},${cz0},${cx1},${cz1},${fine}`
    if (view !== this.viewKey) {
      this.viewKey = view
      const mx = (cx0 + cx1) / 2
      const mz = (cz0 + cz1) / 2
      const coarse: number[] = []
      const full: number[] = []
      for (let cz = cz0; cz <= cz1; cz++)
        for (let cx = cx0; cx <= cx1; cx++) {
          const key = chunkKey(cx, cz)
          if (this.tiles.has(key)) continue
          if (!this.coarse.has(key) && !this.fine.has(key)) coarse.push(key)
          if (fine && !this.fine.has(key)) full.push(key)
        }
      const dist = (key: number) => {
        const dx = Math.floor(key / 65536) - 32768 - mx
        const dz = (key % 65536) - 32768 - mz
        return dx * dx + dz * dz
      }
      coarse.sort((a, b) => dist(a) - dist(b))
      full.sort((a, b) => dist(a) - dist(b))
      this.queue = coarse.map(k => k * 2).concat(full.map(k => k * 2 + 1))
      this.queueAt = 0
    }
    this.pump()
  }

  /** send the next job (one at a time) */
  private pump() {
    if (this.busy || !this.worker) return
    const list: number[] = []
    let kind = -1
    while (this.queueAt < this.queue.length) {
      const item = this.queue[this.queueAt]
      const fine = item & 1
      if (kind >= 0 && fine !== kind) break
      if (list.length / 2 >= (fine ? FINE_JOB : COARSE_JOB)) break
      this.queueAt++
      const key = (item - fine) / 2
      if (this.tiles.has(key) || this.fine.has(key) || (!fine && this.coarse.has(key))) continue
      kind = fine
      list.push(Math.floor(key / 65536) - 32768, (key % 65536) - 32768)
    }
    if (!list.length) return
    this.busy = true
    const job: PreviewJob = { type: 'job', id: this.jobId, fine: kind === 1, list: Int32Array.from(list) }
    this.worker.postMessage(job, [job.list.buffer])
  }

  private onPreview = (e: MessageEvent<PreviewDone>) => {
    const m = e.data
    if (m.id !== this.jobId) return
    this.busy = false
    const size = m.fine ? CHUNK * CHUNK : 16
    const store = m.fine ? this.fine : this.coarse
    const max = m.fine ? MAX_FINE : MAX_COARSE
    for (let i = 0; i < m.list.length / 2; i++) {
      const key = chunkKey(m.list[i * 2], m.list[i * 2 + 1])
      if (store.size >= max) store.delete(store.keys().next().value!)
      store.set(key, m.data.subarray(i * size, (i + 1) * size))
      if (m.fine) this.coarse.delete(key)
    }
    this.version++
    this.pump()
  }

  /**
   * build the tiles of chunks that arrived or changed, for at most `ms` per call (at least one tile):
   * walking over a chunk border brings a ring of chunks at once, and building them all in that frame
   * (up to 24 used to) made a hitch on a slower computer
   */
  flush(ms = 1) {
    if (!this.ready || !this.dirty.size) return
    const end = performance.now() + ms
    let first = true
    for (const key of this.dirty) {
      if (!first && performance.now() >= end) break
      first = false
      this.dirty.delete(key)
      const cx = Math.floor(key / 65536) - 32768
      const cz = (key % 65536) - 32768
      this.build(cx, cz, key)
    }
  }

  /**
   * Paint `w` x `h` pixels into `out` (row-major, packed RGBA), pixel (i, j) showing block
   * (x0 + i * step, z0 + j * step): one pixel per block, or every 2nd / 4th block zoomed out; chunk by
   * chunk, explored tiles first, else the preview; unknown ground = `empty`.
   */
  paint(out: Uint32Array, w: number, h: number, x0: number, z0: number, empty: number, step = 1) {
    out.fill(empty)
    const cx0 = Math.floor(x0 / CHUNK)
    const cx1 = Math.floor((x0 + w * step - 1) / CHUNK)
    const cz0 = Math.floor(z0 / CHUNK)
    const cz1 = Math.floor((z0 + h * step - 1) / CHUNK)
    for (let cz = cz0; cz <= cz1; cz++)
      for (let cx = cx0; cx <= cx1; cx++) {
        const key = chunkKey(cx, cz)
        const tile = this.tiles.get(key) ?? this.fine.get(key)
        const rough = tile ? undefined : this.coarse.get(key)
        if (!tile && !rough) continue
        const bx = cx * CHUNK
        const bz = cz * CHUNK
        const i0 = Math.max(0, Math.ceil((bx - x0) / step))
        const i1 = Math.min(w, Math.ceil((bx + CHUNK - x0) / step))
        const j0 = Math.max(0, Math.ceil((bz - z0) / step))
        const j1 = Math.min(h, Math.ceil((bz + CHUNK - z0) / step))
        for (let j = j0; j < j1; j++) {
          const lz = z0 + j * step - bz
          const row = j * w
          if (tile) {
            const trow = lz * CHUNK + x0 - bx
            for (let i = i0; i < i1; i++) {
              const c = tile[trow + i * step]
              if (c) out[row + i] = c
            }
          } else {
            const crow = (lz >> 2) * 4
            for (let i = i0; i < i1; i++) out[row + i] = rough![crow + ((x0 + i * step - bx) >> 2)]
          }
        }
      }
  }

  private computeColors() {
    const g = atlasCanvas.getContext('2d')!
    const img = g.getImageData(0, 0, atlasCanvas.width, atlasCanvas.height).data
    const W = atlasCanvas.width
    for (const d of BLOCK_DEFS) {
      if (!d) continue
      const tile = FACE_TILES[d.id * 6 + 2]
      if (tile < 0) continue
      const tx = (tile % ATLAS_TILES) * 16
      const ty = Math.floor(tile / ATLAS_TILES) * 16
      let r = 0
      let gr = 0
      let b = 0
      let n = 0
      for (let y = 0; y < 16; y++)
        for (let x = 0; x < 16; x++) {
          const i = ((ty + y) * W + tx + x) * 4
          if (img[i + 3] < 128) continue
          r += img[i]
          gr += img[i + 1]
          b += img[i + 2]
          n++
        }
      if (!n) continue
      r /= n
      gr /= n
      b /= n
      const tint = TINT[d.id] === TINT_WATER ? WATER_TINT : TINTS[TINT[d.id]] ? hex(TINTS[TINT[d.id]]) : null
      // grass blocks are tinted on top only; the atlas holds the grey texture
      if (tint) {
        r = (r * tint[0]) / 255
        gr = (gr * tint[1]) / 255
        b = (b * tint[2]) / 255
      }
      this.colors[d.id] = rgba(r, gr, b)
    }
    this.colors[B.water] = rgba(...WATER_TINT)
    this.ready = true
  }

  private build(cx: number, cz: number, key: number) {
    const world = this.terrain.world
    const data = world.getChunk(cx, cz)
    if (!data) return
    const north = world.getChunk(cx, cz - 1)
    let tile = this.tiles.get(key)
    if (!tile) {
      tile = new Uint32Array(CHUNK * CHUNK)
      if (this.tiles.size >= MAX_TILES) this.tiles.delete(this.tiles.keys().next().value!)
    } else this.tiles.delete(key) // re-insert: most recent last
    this.tiles.set(key, tile)
    const ox = cx * CHUNK
    const oz = cz * CHUNK
    for (let lz = 0; lz < CHUNK; lz++)
      for (let lx = 0; lx < CHUNK; lx++) {
        const top = world.topY(ox + lx, oz + lz)
        // the first visible block from above: water / leaves over the solid top
        let y = Math.max(top, SEA_LEVEL)
        let id = 0
        for (; y >= 0; y--) {
          id = data[(y << 8) | (lz << 4) | lx]
          if (id !== B.air && id !== B.torch) break
        }
        if (y < 0) {
          tile[lz * CHUNK + lx] = 0
          continue
        }
        let c = this.colors[id] || rgba(255, 0, 255)
        let f = 1
        if (LIQUID[id] === 1) {
          // deeper water is darker
          f = Math.max(0.55, 1 - (y - top) * 0.04)
        } else {
          // compare with the column to the north
          const hn = lz > 0 ? world.topY(ox + lx, oz + lz - 1) : north ? world.topY(ox + lx, oz - 1) : top
          f = top > hn ? 1.15 : top < hn ? 0.82 : 1
        }
        if (f !== 1) c = scale(c, f)
        tile[lz * CHUNK + lx] = c
      }
    this.version++
  }
}

const hex = (s: string): [number, number, number] => [parseInt(s.slice(1, 3), 16), parseInt(s.slice(3, 5), 16), parseInt(s.slice(5, 7), 16)]
const scale = (c: number, f: number) => {
  const r = Math.min(255, (c & 255) * f)
  const g = Math.min(255, ((c >>> 8) & 255) * f)
  const b = Math.min(255, ((c >>> 16) & 255) * f)
  return rgba(r, g, b)
}
