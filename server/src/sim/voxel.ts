/**
 * Chunked voxel store shared by the server and the browser.
 *
 * - Chunks are Uint8Array(CHUNK * CHUNK * HEIGHT), index = y<<8 | z<<4 | x.
 * - Player edits are an overlay (x,y,z -> id) applied on top of generated
 *   chunks, so unloaded chunks regenerate with their edits.
 * - Server: `generate` is set, missing chunks are generated on demand with
 *   an LRU cap. Browser: chunks arrive from the worker; missing = unloaded.
 */
import { B, SOLID } from './blocks.ts'
import { CHUNK, HEIGHT } from './constants.ts'
import { generateChunk, type GenOptions } from './worldgen.ts'

export const CHUNK_VOLUME = CHUNK * CHUNK * HEIGHT

export const chunkKey = (cx: number, cz: number) => (cx + 32768) * 65536 + (cz + 32768)
export const chunkOf = (key: number): [number, number] => [Math.floor(key / 65536) - 32768, (key % 65536) - 32768]
export const blockIndex = (lx: number, y: number, lz: number) => (y << 8) | (lz << 4) | lx
export const editKey = (x: number, y: number, z: number) => `${x},${y},${z}`
export const parseEditKey = (k: string): [number, number, number] => {
  const p = k.split(',')
  return [Number(p[0]), Number(p[1]), Number(p[2])]
}

export type WorldOptions = {
  /** generate missing chunks on demand (server) */
  generate?: boolean
  gen?: GenOptions
  /** LRU cap for generated chunks */
  maxChunks?: number
}

export class VoxelWorld {
  constructor(seed: number, opts: WorldOptions = {}) {
    this.seed = seed
    this.generate = !!opts.generate
    this.gen = opts.gen ?? {}
    this.maxChunks = opts.maxChunks ?? 1024
  }

  seed: number
  generate: boolean
  gen: GenOptions
  maxChunks: number
  chunks = new Map<number, Uint8Array>()
  /** top solid y + 1 per column (0 = none), per chunk, computed lazily */
  private heightmaps = new Map<number, Int16Array>()
  private access = new Map<number, number>()
  private tick = 0
  edits = new Map<string, number>()
  chunkEdits = new Map<number, Map<number, number>>()
  /** called for every recorded edit (server mirrors them into the room state) */
  onEdit: ((x: number, y: number, z: number, id: number) => void) | null = null

  // fast path: most lookups hit the same chunk
  private lastKey = -1
  private lastData: Uint8Array | null = null

  getChunk(cx: number, cz: number): Uint8Array | undefined {
    const key = chunkKey(cx, cz)
    if (key === this.lastKey && this.lastData) return this.lastData
    let data = this.chunks.get(key)
    if (!data && this.generate) data = this.generateInto(cx, cz)
    if (data) {
      this.lastKey = key
      this.lastData = data
      if (this.generate) this.access.set(key, ++this.tick)
    }
    return data
  }

  private generateInto(cx: number, cz: number) {
    const data = new Uint8Array(CHUNK_VOLUME)
    generateChunk(this.seed, cx, cz, data, this.gen)
    const key = chunkKey(cx, cz)
    this.applyChunkEdits(key, data)
    this.chunks.set(key, data)
    if (this.chunks.size > this.maxChunks) this.evict()
    return data
  }

  private evict() {
    // drop the least recently used quarter
    const entries = [...this.access.entries()].sort((a, b) => a[1] - b[1])
    const n = Math.floor(entries.length / 4)
    for (let i = 0; i < n; i++) {
      const key = entries[i][0]
      this.chunks.delete(key)
      this.heightmaps.delete(key)
      this.access.delete(key)
    }
    this.lastKey = -1
    this.lastData = null
  }

  /** Put chunk data received from elsewhere (browser: from the worker). Edits are re-applied. */
  setChunkData(cx: number, cz: number, data: Uint8Array) {
    const key = chunkKey(cx, cz)
    this.applyChunkEdits(key, data)
    this.chunks.set(key, data)
    this.heightmaps.delete(key)
    if (key === this.lastKey) this.lastData = data
  }

  removeChunk(cx: number, cz: number) {
    const key = chunkKey(cx, cz)
    this.chunks.delete(key)
    this.heightmaps.delete(key)
    this.access.delete(key)
    if (key === this.lastKey) {
      this.lastKey = -1
      this.lastData = null
    }
  }

  hasChunk(cx: number, cz: number) {
    return this.chunks.has(chunkKey(cx, cz))
  }

  private applyChunkEdits(key: number, data: Uint8Array) {
    const list = this.chunkEdits.get(key)
    if (!list) return
    for (const [i, id] of list) data[i] = id
  }

  /** Block id at a world position. y < 0 is bedrock, above the world is air. */
  getBlock(x: number, y: number, z: number): number {
    if (y < 0) return B.bedrock
    if (y >= HEIGHT) return B.air
    const cx = Math.floor(x / CHUNK)
    const cz = Math.floor(z / CHUNK)
    const data = this.getChunk(cx, cz)
    if (!data) return B.unloaded
    return data[blockIndex(x - cx * CHUNK, y, z - cz * CHUNK)]
  }

  isSolid(x: number, y: number, z: number) {
    return SOLID[this.getBlock(x, y, z)] === 1
  }

  /** Change a block and record it as an edit. */
  setBlock(x: number, y: number, z: number, id: number) {
    if (y < 0 || y >= HEIGHT) return
    const cx = Math.floor(x / CHUNK)
    const cz = Math.floor(z / CHUNK)
    const key = chunkKey(cx, cz)
    const i = blockIndex(x - cx * CHUNK, y, z - cz * CHUNK)
    this.edits.set(editKey(x, y, z), id)
    let list = this.chunkEdits.get(key)
    if (!list) {
      list = new Map()
      this.chunkEdits.set(key, list)
    }
    list.set(i, id)
    const data = this.chunks.get(key)
    if (data) {
      data[i] = id
      const hm = this.heightmaps.get(key)
      if (hm) hm[(z - cz * CHUNK) * CHUNK + (x - cx * CHUNK)] = this.scanColumn(data, x - cx * CHUNK, z - cz * CHUNK)
    }
    this.onEdit?.(x, y, z, id)
  }

  /** Replace all edits (joining a server world / loading a save). */
  loadEdits(entries: Iterable<[string, number]>) {
    this.edits.clear()
    this.chunkEdits.clear()
    for (const [k, id] of entries) {
      const [x, y, z] = parseEditKey(k)
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || y < 0 || y >= HEIGHT) continue
      const cx = Math.floor(x / CHUNK)
      const cz = Math.floor(z / CHUNK)
      const key = chunkKey(cx, cz)
      let list = this.chunkEdits.get(key)
      if (!list) {
        list = new Map()
        this.chunkEdits.set(key, list)
      }
      list.set(blockIndex(x - cx * CHUNK, y, z - cz * CHUNK), id)
      this.edits.set(k, id)
    }
    for (const [key, data] of this.chunks) this.applyChunkEdits(key, data)
    this.heightmaps.clear()
  }

  /** Edits of one chunk as [localIndex, id] pairs (sent to the mesher worker). */
  editsOf(cx: number, cz: number): [number, number][] {
    const list = this.chunkEdits.get(chunkKey(cx, cz))
    return list ? [...list.entries()] : []
  }

  private scanColumn(data: Uint8Array, lx: number, lz: number) {
    for (let y = HEIGHT - 1; y >= 0; y--) if (SOLID[data[blockIndex(lx, y, lz)]]) return y + 1
    return 0
  }

  /** y of the highest solid block in the column (-1 when there is none or it is not loaded). */
  topY(x: number, z: number) {
    const cx = Math.floor(x / CHUNK)
    const cz = Math.floor(z / CHUNK)
    const data = this.getChunk(cx, cz)
    if (!data) return -1
    const key = chunkKey(cx, cz)
    let hm = this.heightmaps.get(key)
    if (!hm) {
      hm = new Int16Array(CHUNK * CHUNK)
      for (let lz = 0; lz < CHUNK; lz++) for (let lx = 0; lx < CHUNK; lx++) hm[lz * CHUNK + lx] = this.scanColumn(data, lx, lz)
      this.heightmaps.set(key, hm)
    }
    return hm[(z - cz * CHUNK) * CHUNK + (x - cx * CHUNK)] - 1
  }

  /** Highest solid block at or below fromY (-1 if none). */
  groundY(x: number, z: number, fromY: number) {
    let y = Math.min(Math.floor(fromY), HEIGHT - 1)
    for (; y >= 0; y--) if (this.isSolid(x, y, z)) return y
    return -1
  }

  /** Open sky above this cell (nothing solid higher up in the column). */
  skyExposed(x: number, y: number, z: number) {
    return this.topY(x, z) < y
  }
}
