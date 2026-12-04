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
 */
import { BLOCK_DEFS, BLOCK_LIMIT, B, FACE_TILES, LIQUID, TINT, TINT_WATER } from '../../../server/src/sim/blocks.ts'
import { CHUNK, SEA_LEVEL } from '../../../server/src/sim/constants.ts'
import { chunkKey } from '../../../server/src/sim/voxel.ts'
import { atlasCanvas, atlasReady, TINTS } from '../voxel/atlas'
import { ATLAS_TILES } from '../voxel/mesher'
import type VoxelTerrain from '../voxel'

/** explored chunks kept (1 KB each) */
const MAX_TILES = 4096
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

  /** forget everything (another world) */
  clear() {
    this.tiles.clear()
    this.dirty.clear()
    this.version++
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
   * Paint the area [x0, x0 + w) x [z0, z0 + h) at one pixel per block into
   * `out` (row-major, packed RGBA), chunk by chunk; unknown ground = `empty`.
   */
  paint(out: Uint32Array, w: number, h: number, x0: number, z0: number, empty: number) {
    out.fill(empty)
    const cx0 = Math.floor(x0 / CHUNK)
    const cx1 = Math.floor((x0 + w - 1) / CHUNK)
    const cz0 = Math.floor(z0 / CHUNK)
    const cz1 = Math.floor((z0 + h - 1) / CHUNK)
    for (let cz = cz0; cz <= cz1; cz++)
      for (let cx = cx0; cx <= cx1; cx++) {
        const tile = this.tiles.get(chunkKey(cx, cz))
        if (!tile) continue
        const bx = cx * CHUNK
        const bz = cz * CHUNK
        const xa = Math.max(bx, x0)
        const xb = Math.min(bx + CHUNK, x0 + w)
        const za = Math.max(bz, z0)
        const zb = Math.min(bz + CHUNK, z0 + h)
        for (let z = za; z < zb; z++) {
          const row = (z - z0) * w - x0
          const trow = (z - bz) * CHUNK - bx
          for (let x = xa; x < xb; x++) {
            const c = tile[trow + x]
            if (c) out[row + x] = c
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
