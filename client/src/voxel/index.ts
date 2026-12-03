/**
 * Main-thread side of the voxel world.
 *
 * - Keeps a mirror of loaded chunk data (VoxelWorld) for physics, raycasts
 *   and the single-player simulation; edits are applied here first.
 * - Asks the worker for chunks around the camera: data out to radius + 1.5
 *   (neighbours for lighting), meshes out to radius + 0.5, drops beyond + 2.5.
 * - Chunk meshes are merged into 2 x 2 chunk regions: one opaque (+ one
 *   water) draw call per region, frustum culled per region.
 * - Multiplayer ("remote"): a chunk's edits come from the server first
 *   (requestEdits -> receiveEdits); only then is the chunk generated, so the
 *   join cost depends on the view distance, never on the world's age.
 */
import * as THREE from 'three'
import MeshWorker from './worker?worker'
import { VoxelWorld, chunkKey, chunkOf, readChunkSet } from '../../../server/src/sim/voxel.ts'
import { CHUNK } from '../../../server/src/sim/constants.ts'
import { B, OPAQUE, TARGETABLE } from '../../../server/src/sim/blocks.ts'
import { cutoutMaterial, opaqueMaterial, waterMaterial } from './material'
import type { MeshArrays } from './mesher'
import { SECTIONS, SectionCuller } from './sections'
import { cutoutTiles } from './atlas'

/** chunks per render region side (2 x 2 chunks = one draw call) */
const REGION = 2
/** ask the server again for chunk edits that did not arrive in this time (ms) */
const EDITS_RETRY_MS = 1500
type ChunkMeshData = { cx: number; cz: number; opaque: MeshArrays | null; water: MeshArrays | null; minY: number; maxY: number; vis?: Uint16Array }
/** a chunk inside a region mesh: its mesh data and where its vertices start in the region's buffers */
type RegionPart = { key: number; d: ChunkMeshData; ox: number; oz: number; vb: number; cap: number; wb: number }
type Region = { opaque: THREE.Mesh | null; cutout: THREE.Mesh | null; water: THREE.Mesh | null; parts: RegionPart[]; at: number }
/**
 * A region brought up to date this recently (ms) waits before the next change: a circuit switching
 * remeshes its chunks one after another over several frames, and the region then takes them in one
 * merge instead of one per chunk. The first change of a burst (a block placed) shows at once.
 */
const REGION_GAP_MS = 200
/** region updates past the first stop once a frame has spent this long on them (ms) */
const REGION_FRAME_MS = 2
/** a region geometry's vertex arrays (shared by its solid and cutout meshes) */
const regionArrays = (g: THREE.BufferGeometry) => ({
  position: g.attributes.position.array as Uint16Array,
  uv: g.attributes.uvp.array as Uint16Array,
  rep: g.attributes.rep.array as Uint8Array,
  kind: g.attributes.kind.array as Uint8Array,
  color: g.attributes.tint.array as Uint8Array,
  light: g.attributes.light.array as Uint8Array
})
/** upload only vertices lo .. hi of a region geometry (bufferSubData of that range; positions only when they changed) */
const markRange = (g: THREE.BufferGeometry, lo: number, hi: number, positions: boolean) => {
  for (const name of VERTEX_ATTRS) {
    if (name === 'position' && !positions) continue
    const attr = g.attributes[name] as THREE.BufferAttribute
    attr.updateRange.offset = lo * attr.itemSize
    attr.updateRange.count = (hi - lo) * attr.itemSize
    attr.needsUpdate = true
  }
}
const regionKeyOf = (cx: number, cz: number) => chunkKey(Math.floor(cx / REGION), Math.floor(cz / REGION))

const sameArray = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}
/**
 * Two meshes of one chunk with the same shape: the same vertices drawn as the same triangles, only
 * what is on them may differ (a wire's power colour, a lamp's tile, the light). Such a change is
 * patched into the region's buffers in place.
 */
const sameShape = (a: MeshArrays | null, b: MeshArrays | null) =>
  a === b ||
  (!!a &&
    !!b &&
    a.vertices === b.vertices &&
    a.index.length === b.index.length &&
    a.cutIndex.length === b.cutIndex.length &&
    // the worker's fingerprints (the full comparison only for meshes without one)
    (a.shape !== undefined && b.shape !== undefined ? a.shape === b.shape : sameArray(a.bands, b.bands) &&
    sameArray(a.cutBands, b.cutBands) &&
    sameArray(a.index, b.index) &&
    sameArray(a.cutIndex, b.cutIndex) &&
    sameArray(a.position, b.position)))
/** the vertex attributes of a region mesh, in the order of `writeVertices` */
const VERTEX_ATTRS = ['position', 'uvp', 'rep', 'kind', 'tint', 'light'] as const
/** write one chunk's vertices into region buffers from vertex `vb` (positions shifted to the chunk's place) */
const writeVertices = (out: { position: Uint16Array; uv: Uint16Array; rep: Uint8Array; kind: Uint8Array; color: Uint8Array; light: Uint8Array }, a: MeshArrays, vb: number, ox: number, oz: number, positions = true) => {
  const n = a.vertices
  const position = out.position
  // (the same shape: the positions there are already these)
  if (positions)
    for (let i = 0; i < n; i++) {
      position[(vb + i) * 3] = a.position[i * 3] + ox
      position[(vb + i) * 3 + 1] = a.position[i * 3 + 1]
      position[(vb + i) * 3 + 2] = a.position[i * 3 + 2] + oz
    }
  out.uv.set(a.uv, vb * 2)
  out.rep.set(a.rep, vb * 2)
  out.kind.set(a.kind, vb)
  out.color.set(a.color, vb * 3)
  out.light.set(a.light, vb * 2)
}

/** room to grow: a slot (or index list) of a region that changes, so a chunk's next shape still fits */
const grow = (n: number) => (n ? n + (n >> 2) + 64 : 0)

/**
 * The index lists section by section across the chunks (cave culling draws a slice of sections), each
 * chunk's indices shifted to its slot. Writes `out` from 0; returns the section bands.
 */
const sectionIndex = (parts: MeshArrays[], first: number[], which: 'index' | 'cutIndex', bandsOf: 'bands' | 'cutBands', out: Uint16Array | Uint32Array) => {
  const bands = new Int32Array(SECTIONS + 1)
  let ib = 0
  for (let s = 0; s < SECTIONS; s++) {
    bands[s] = ib
    for (let p = 0; p < parts.length; p++) {
      const a = parts[p]
      const idx = a[which]
      const b = a[bandsOf]
      const base = first[p]
      for (let j = b[s]; j < b[s + 1]; j++) out[ib++] = idx[j] + base
    }
  }
  bands[SECTIONS] = ib
  return bands
}

/**
 * Concatenate chunk mesh arrays into one region mesh (positions shifted per chunk). Each chunk gets a
 * slot of vertices; with `slack` (a region that changes) the slots and index lists have room to grow,
 * so the next change usually rewrites one chunk's slot in place (`patchRegion`).
 */
const merge = (parts: { a: MeshArrays; ox: number; oz: number }[], slack = false) => {
  const first: number[] = []
  const caps: number[] = []
  let vcap = 0
  let indices = 0
  let cutCount = 0
  for (const p of parts) {
    const cap = slack ? grow(p.a.vertices) : p.a.vertices
    first.push(vcap)
    caps.push(cap)
    vcap += cap
    indices += p.a.index.length
    cutCount += p.a.cutIndex.length
  }
  const position = new Uint16Array(vcap * 3)
  const uv = new Uint16Array(vcap * 2)
  const rep = new Uint8Array(vcap * 2)
  const kind = new Uint8Array(vcap)
  const color = new Uint8Array(vcap * 3)
  const light = new Uint8Array(vcap * 2)
  const big = vcap > 65535
  const indexOf = (n: number) => (big ? new Uint32Array(slack ? grow(n) : n) : new Uint16Array(slack ? grow(n) : n))
  const index = indexOf(indices)
  const cutIndex = indexOf(cutCount)
  const out = { position, uv, rep, kind, color, light }
  parts.forEach(({ a, ox, oz }, i) => writeVertices(out, a, first[i], ox, oz))
  const arrays = parts.map(p => p.a)
  const bands = sectionIndex(arrays, first, 'index', 'bands', index)
  const cutBands = sectionIndex(arrays, first, 'cutIndex', 'cutBands', cutIndex)
  const merged: MeshArrays = { position, uv, rep, kind, color, light, index, vertices: vcap, bands, cutIndex, cutBands }
  return { merged, first, caps }
}
type MeshMsg = {
  type: 'mesh'
  gen: number
  cx: number
  cz: number
  opaque: MeshArrays | null
  water: MeshArrays | null
  minY: number
  maxY: number
  vis?: Uint16Array
}
type DataMsg = { type: 'data'; gen: number; cx: number; cz: number; data: Uint16Array }

export type RayHit = { x: number; y: number; z: number; nx: number; ny: number; nz: number; id: number; distance: number }

export default class VoxelTerrain {
  constructor(scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
    this.scene = scene
    this.camera = camera
    this.worker.onmessage = this.onWorker
    scene.add(this.group)
  }

  scene: THREE.Scene
  camera: THREE.PerspectiveCamera
  group = new THREE.Group()
  world = new VoxelWorld(0)
  worker = new MeshWorker()
  gen = 0
  radius = 4
  active = false
  /** called when chunk data for (cx, cz) arrives (the map draws it) */
  onChunk: ((cx: number, cz: number) => void) | null = null
  /** called after a block changed locally or from the server (the map redraws it) */
  onEdit: ((x: number, y: number, z: number) => void) | null = null
  /** multiplayer: ask the server for these chunks' edits (flat [cx, cz, ...]) */
  requestEdits: ((flat: number[]) => void) | null = null

  /** edits stream from the server per chunk (multiplayer) */
  private remote = false
  /** remote: chunks whose edits arrived */
  private known = new Set<number>()
  /** remote: chunks asked for -> when */
  private asked = new Map<number, number>()
  private retryAt = 0

  private requested = new Map<number, boolean>()
  private chunkMeshes = new Map<number, ChunkMeshData>()
  private regions = new Map<number, Region>()
  private dirtyRegions = new Set<number>()
  /** cave culling: on (tests turn it off to compare); what changed since it last ran */
  caveCulling = true
  private culler = new SectionCuller()
  private cullDirty = true
  /** the camera section (and culling on / off) it last ran for */
  private cullAt = [NaN, NaN, NaN, NaN]
  private centreX = NaN
  private centreZ = NaN
  private areaDirty = true
  private hit: RayHit = { x: 0, y: 0, z: 0, nx: 0, ny: 0, nz: 0, id: 0, distance: 0 }

  get seed() {
    return this.world.seed
  }
  /** world generation version (1: worlds made before content phase 7) */
  get genVersion() {
    return this.world.genVersion
  }

  /**
   * Start a world: seed + existing edits (a single player save), or remote = edits stream from the
   * server. `version`: its world generation version (saved with the world; old worlds are 1).
   */
  newWorld(seed: number, edits: Iterable<[string, number]> = [], remote = false, version = 1) {
    this.clearMeshes()
    this.gen++
    this.world = new VoxelWorld(seed, { gen: { version } })
    this.world.loadEdits(edits)
    this.remote = remote
    this.known.clear()
    this.asked.clear()
    this.requested.clear()
    this.worker.postMessage({ type: 'init', seed, gen: this.gen, version, cut: cutoutTiles(), grass: this.showGrass, flowers: this.flowers3d, lod: this.lodChunks })
    this.centreX = this.centreZ = NaN
    this.active = true
  }

  /** Back to the menu: forget everything. */
  stop() {
    this.active = false
    this.clearMeshes()
    this.requested.clear()
    this.remote = false
    this.known.clear()
    this.asked.clear()
    this.gen++
    this.worker.postMessage({ type: 'init', seed: 0, gen: this.gen, version: 1 })
  }

  /** chunks this far away (and further) get far meshes: flat light, merged faces, no plants (quality) */
  lodChunks = 99
  setLod(chunks: number) {
    if (chunks === this.lodChunks) return
    this.lodChunks = chunks
    this.worker.postMessage({ type: 'lod', chunks })
  }

  /** flowers as 3D models (quality MEDIUM / HIGH); changing it remeshes the loaded chunks */
  flowers3d = false
  setFlowers3d(on: boolean) {
    if (on === this.flowers3d) return
    this.flowers3d = on
    this.worker.postMessage({ type: 'flowers', on })
  }

  /** short grass drawn (quality HIGH); hidden grass is not drawn and the crosshair passes through it */
  showGrass = true
  setGrass(show: boolean) {
    if (show === this.showGrass) return
    this.showGrass = show
    this.worker.postMessage({ type: 'grass', show })
  }

  setRadius(r: number, margin = this.meshMargin) {
    if (r === this.radius && margin === this.meshMargin) return
    this.radius = r
    this.meshMargin = margin
    this.areaDirty = true
  }
  /** chunks get a mesh out to radius + meshMargin (quality preset) */
  meshMargin = 0.5
  /** regions re-merged per frame at most (the quality preset sets it) */
  regionRebuilds = 8

  // ------------------------------------------------------------ blocks

  getBlock(x: number, y: number, z: number) {
    return this.world.getBlock(x, y, z)
  }

  /** Change a block locally (mirror + worker remesh). */
  setBlock(x: number, y: number, z: number, id: number) {
    if (this.world.getBlock(x, y, z) === id && this.world.editAt(x, y, z) === id) return
    // remote: a chunk whose edits we do not have yet gets this one in the server's reply
    if (this.remote && !this.known.has(chunkKey(Math.floor(x / CHUNK), Math.floor(z / CHUNK)))) return
    this.world.setBlock(x, y, z, id)
    this.worker.postMessage({ type: 'edit', x, y, z, id })
    this.onEdit?.(x, y, z)
  }

  /** Chunk data around (x, z) is loaded (physics and spawning can start). */
  isReady(x: number, z: number) {
    const cx = Math.floor(x / CHUNK)
    const cz = Math.floor(z / CHUNK)
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) if (!this.world.hasChunk(cx + dx, cz + dz)) return false
    return true
  }

  /**
   * First solid block along a ray (DDA through the voxel grid), skipping the
   * starting cell. Returns a reused object: copy it before keeping it.
   */
  raycast(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, maxDist: number): RayHit | null {
    let x = Math.floor(ox)
    let y = Math.floor(oy)
    let z = Math.floor(oz)
    const sx = dx > 0 ? 1 : dx < 0 ? -1 : 0
    const sy = dy > 0 ? 1 : dy < 0 ? -1 : 0
    const sz = dz > 0 ? 1 : dz < 0 ? -1 : 0
    const tdx = sx ? Math.abs(1 / dx) : Infinity
    const tdy = sy ? Math.abs(1 / dy) : Infinity
    const tdz = sz ? Math.abs(1 / dz) : Infinity
    let tmx = sx > 0 ? (x + 1 - ox) * tdx : sx < 0 ? (ox - x) * tdx : Infinity
    let tmy = sy > 0 ? (y + 1 - oy) * tdy : sy < 0 ? (oy - y) * tdy : Infinity
    let tmz = sz > 0 ? (z + 1 - oz) * tdz : sz < 0 ? (oz - z) * tdz : Infinity
    let nx = 0
    let ny = 0
    let nz = 0
    let t = 0
    for (let i = 0; i < 256; i++) {
      if (tmx < tmy && tmx < tmz) {
        x += sx
        t = tmx
        tmx += tdx
        nx = -sx
        ny = 0
        nz = 0
      } else if (tmy < tmz) {
        y += sy
        t = tmy
        tmy += tdy
        nx = 0
        ny = -sy
        nz = 0
      } else {
        z += sz
        t = tmz
        tmz += tdz
        nx = 0
        ny = 0
        nz = -sz
      }
      if (t > maxDist) return null
      const id = this.world.getBlock(x, y, z)
      if (TARGETABLE[id] && (this.showGrass || id !== B.short_grass)) {
        const h = this.hit
        h.x = x
        h.y = y
        h.z = z
        h.nx = nx
        h.ny = ny
        h.nz = nz
        h.id = id
        h.distance = t
        return h
      }
    }
    return null
  }

  // ------------------------------------------------------------ chunk streaming

  /** Chunk edits from the server (packChunkSet buffer). */
  receiveEdits(buf: Uint8Array) {
    if (!this.remote) return
    readChunkSet(buf, (cx, cz, packed) => {
      const key = chunkKey(cx, cz)
      // only chunks still wanted; a repeated reply is older than the live edits applied since
      if (!this.asked.has(key) || this.known.has(key)) return
      this.asked.delete(key)
      this.known.add(key)
      this.world.setChunkEdits(cx, cz, packed)
      this.areaDirty = true
    })
  }

  private retryAsks() {
    const now = performance.now()
    this.retryAt = now + EDITS_RETRY_MS
    const flat: number[] = []
    for (const [key, at] of this.asked) {
      if (now - at < EDITS_RETRY_MS) continue
      this.asked.set(key, now)
      const [x, z] = chunkOf(key)
      flat.push(x, z)
    }
    if (flat.length) this.requestEdits?.(flat)
  }

  update() {
    if (!this.active) return
    this.rebuildRegions(this.regionRebuilds)
    this.cull()
    if (this.remote && this.asked.size && performance.now() >= this.retryAt) this.retryAsks()
    const cx = Math.floor(this.camera.position.x / CHUNK)
    const cz = Math.floor(this.camera.position.z / CHUNK)
    if (cx === this.centreX && cz === this.centreZ && !this.areaDirty) return
    this.centreX = cx
    this.centreZ = cz
    this.areaDirty = false
    this.worker.postMessage({ type: 'centre', cx, cz })

    const R = this.radius
    const dataR2 = (R + 1.5) ** 2
    const meshR2 = (R + this.meshMargin) ** 2
    const dropR2 = (R + 2.5) ** 2
    const want: { cx: number; cz: number; mesh: boolean; edits: [number, number][] }[] = []
    const ask: number[] = []
    const now = performance.now()
    // whole chunk offsets (the radius may be fractional: LOW's triangle guard trims it by half a chunk)
    const span = Math.ceil(R + 2)
    for (let dz = -span; dz <= span; dz++)
      for (let dx = -span; dx <= span; dx++) {
        const d2 = dx * dx + dz * dz
        if (d2 > dataR2) continue
        const key = chunkKey(cx + dx, cz + dz)
        const mesh = d2 <= meshR2
        const prev = this.requested.get(key)
        if (prev === mesh) continue
        if (prev === undefined && this.remote && !this.known.has(key)) {
          // multiplayer: the chunk's edits first, then the chunk
          if (!this.asked.has(key)) {
            this.asked.set(key, now)
            ask.push(cx + dx, cz + dz)
          }
          continue
        }
        this.requested.set(key, mesh)
        want.push({ cx: cx + dx, cz: cz + dz, mesh, edits: prev === undefined ? this.world.editsOf(cx + dx, cz + dz) : [] })
        if (!mesh && prev) this.disposeMesh(key)
      }
    const drop: number[] = []
    for (const key of this.requested.keys()) {
      const [kx, kz] = chunkOf(key)
      if ((kx - cx) ** 2 + (kz - cz) ** 2 <= dropR2) continue
      drop.push(key)
    }
    for (const key of drop) {
      const [kx, kz] = chunkOf(key)
      this.requested.delete(key)
      this.world.removeChunk(kx, kz)
      this.disposeMesh(key)
    }
    if (this.remote) {
      // out of range: forget edits (asked again when we come back) and pending asks
      for (const key of this.known) {
        if (this.requested.has(key)) continue
        const [kx, kz] = chunkOf(key)
        if ((kx - cx) ** 2 + (kz - cz) ** 2 <= dropR2) continue
        this.known.delete(key)
        this.world.dropChunkEdits(kx, kz)
      }
      for (const key of this.asked.keys()) {
        const [kx, kz] = chunkOf(key)
        if ((kx - cx) ** 2 + (kz - cz) ** 2 > dropR2) this.asked.delete(key)
      }
      if (ask.length) {
        this.retryAt = now + EDITS_RETRY_MS
        this.requestEdits?.(ask)
      }
    }
    if (drop.length) this.worker.postMessage({ type: 'drop', keys: drop })
    if (want.length) this.worker.postMessage({ type: 'want', chunks: want })
  }

  private onWorker = (e: MessageEvent<DataMsg | MeshMsg>) => {
    const m = e.data
    if (m.gen !== this.gen) return
    const key = chunkKey(m.cx, m.cz)
    if (!this.requested.has(key)) return
    if (m.type === 'data') {
      this.world.setChunkData(m.cx, m.cz, m.data)
      this.onChunk?.(m.cx, m.cz)
    } else if (m.type === 'mesh') {
      if (!this.requested.get(key)) return
      this.setMesh(key, m)
    }
  }

  /**
   * A region's meshes: the solid one and, sharing the same vertices (uploaded once), the cutout one
   * (see-through tiles) with its own index list; the water mesh is built alone (no second material).
   */
  private buildMeshes(a: MeshArrays, material: THREE.Material, cutMaterial: THREE.Material | null, rx: number, rz: number, minY: number, maxY: number): [THREE.Mesh | null, THREE.Mesh | null] {
    const attrs: [string, THREE.BufferAttribute][] = [
      ['position', new THREE.BufferAttribute(a.position, 3)],
      ['uvp', new THREE.BufferAttribute(a.uv, 2)],
      ['rep', new THREE.BufferAttribute(a.rep, 2)],
      ['kind', new THREE.BufferAttribute(a.kind, 1)],
      ['tint', new THREE.BufferAttribute(a.color, 3, true)],
      ['light', new THREE.BufferAttribute(a.light, 2, true)]
    ]
    // geometry units are 1/16 block; the mesh is scaled by 1/16
    const side = REGION * CHUNK * 16
    const half = (maxY - minY) * 8 + 16
    const sphere = new THREE.Sphere(new THREE.Vector3(side / 2, (minY + maxY) * 8, side / 2), Math.sqrt((side / 2) ** 2 * 2 + half * half))
    const box = new THREE.Box3(new THREE.Vector3(0, minY * 16, 0), new THREE.Vector3(side, maxY * 16 + 16, side))
    const make = (index: Uint16Array | Uint32Array, bands: Int32Array, mat: THREE.Material) => {
      if (!index.length) return null
      const g = new THREE.BufferGeometry()
      for (const [name, attr] of attrs) g.setAttribute(name, attr)
      g.setIndex(new THREE.BufferAttribute(index, 1))
      g.boundingSphere = sphere
      g.boundingBox = box
      const mesh = new THREE.Mesh(g, mat)
      mesh.userData.bands = bands
      mesh.position.set(rx * REGION * CHUNK, 0, rz * REGION * CHUNK)
      mesh.scale.setScalar(1 / 16)
      mesh.matrixAutoUpdate = false
      mesh.updateMatrix()
      return mesh
    }
    if (!cutMaterial) {
      // one piece: the cutout list joins the main one (water has none)
      return [make(a.index, a.bands, material), null]
    }
    return [make(a.index, a.bands, material), make(a.cutIndex, a.cutBands, cutMaterial)]
  }

  private setMesh(key: number, m: MeshMsg) {
    this.chunkMeshes.set(key, { cx: m.cx, cz: m.cz, opaque: m.opaque, water: m.water, minY: m.minY, maxY: m.maxY, vis: m.vis })
    this.regionUpdates.meshes++
    this.dirtyRegions.add(regionKeyOf(m.cx, m.cz))
    this.cullDirty = true
  }

  private visOf = (cx: number, cz: number) => this.chunkMeshes.get(chunkKey(cx, cz))?.vis

  /**
   * Cave culling: when the camera enters another section or the terrain changed, find the sections it
   * can see into (sections.ts) and let each region draw only the slice of sections between the lowest
   * and the highest one seen (one draw call still; none when nothing of it can be seen).
   */
  private cull() {
    const p = this.camera.position
    // a camera inside a solid block (spectating, a moment of suffocation) sees through rock: draw everything
    const inside = OPAQUE[this.world.getBlock(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z))] === 1
    // (numbers, not a string: nothing is allocated per frame)
    const sx = Math.floor(p.x / CHUNK)
    const sy = Math.floor(p.y / 16)
    const sz = Math.floor(p.z / CHUNK)
    const mode = this.caveCulling && !inside ? 1 : 0
    const k = this.cullAt
    if (!this.cullDirty && k[0] === sx && k[1] === sy && k[2] === sz && k[3] === mode) return
    this.cullDirty = false
    k[0] = sx
    k[1] = sy
    k[2] = sz
    k[3] = mode
    const r = Math.ceil(this.radius + this.meshMargin) + 1
    const on = this.caveCulling && !inside && this.culler.run(p.x, p.y, p.z, r, this.visOf)
    const ccx = Math.floor(p.x / CHUNK)
    const ccz = Math.floor(p.z / CHUNK)
    const side = this.culler.side
    const seen = this.culler.visible
    for (const [rk, region] of this.regions) {
      let lo = SECTIONS
      let hi = -1
      if (on) {
        const [rx, rz] = chunkOf(rk)
        for (let dz = 0; dz < REGION; dz++)
          for (let dx = 0; dx < REGION; dx++) {
            const ox = rx * REGION + dx - ccx
            const oz = rz * REGION + dz - ccz
            // outside the searched area: drawn whole (to be safe)
            if (ox < -r || ox > r || oz < -r || oz > r) {
              lo = 0
              hi = SECTIONS - 1
              continue
            }
            const col = ((ox + r) * side + (oz + r)) * SECTIONS
            for (let s = 0; s < SECTIONS; s++)
              if (seen[col + s]) {
                if (s < lo) lo = s
                if (s > hi) hi = s
              }
          }
      } else {
        lo = 0
        hi = SECTIONS - 1
      }
      for (const m of [region.opaque, region.cutout, region.water]) {
        if (!m) continue
        const bands = m.userData.bands as Int32Array
        if (hi < lo) {
          m.visible = false
          continue
        }
        m.visible = true
        m.geometry.setDrawRange(bands[lo], bands[hi + 1] - bands[lo])
      }
    }
  }

  private disposeMesh(key: number) {
    const d = this.chunkMeshes.get(key)
    if (!d) return
    this.chunkMeshes.delete(key)
    this.dirtyRegions.add(regionKeyOf(d.cx, d.cz))
  }

  private disposeRegion(rk: number) {
    const r = this.regions.get(rk)
    if (!r) return
    for (const m of [r.opaque, r.cutout, r.water]) {
      if (!m) continue
      this.group.remove(m)
      m.geometry.dispose()
    }
    this.regions.delete(rk)
  }

  /** how changed regions were brought up to date: patched in place, or merged and uploaded again */
  regionUpdates = { patched: 0, rebuilt: 0, meshes: 0 }

  /**
   * A changed region whose chunks still fit their slots gets just the changed chunks' vertices written
   * into its buffers (circuits switching: wire colours, lamp tiles, the light on things); when a chunk's
   * shape changed, the index lists are rebuilt in place too. Only those ranges are uploaded: no merge of
   * the other chunks, no new buffers. Returns its cost (0.25 colours only, 1 with new index lists), or
   * 0: something does not fit, merge it again.
   */
  private patchRegion(region: Region, rx: number, rz: number): number {
    const parts = region.parts
    const solid = (region.opaque ?? region.cutout)?.geometry
    const water = region.water?.geometry
    let i = 0
    let reindex = false
    let indices = 0
    let cutCount = 0
    // check first (nothing is written unless all of it fits)
    for (let dz = 0; dz < REGION; dz++)
      for (let dx = 0; dx < REGION; dx++) {
        const key = chunkKey(rx * REGION + dx, rz * REGION + dz)
        const d = this.chunkMeshes.get(key)
        if (!d || (!d.opaque && !d.water)) continue
        const p = parts[i++]
        if (!p || p.key !== key) return 0
        indices += d.opaque?.index.length ?? 0
        cutCount += d.opaque?.cutIndex.length ?? 0
        if (p.d === d) continue
        if (d.minY !== p.d.minY || d.maxY !== p.d.maxY || !sameShape(p.d.water, d.water)) return 0
        if (sameShape(p.d.opaque, d.opaque)) continue
        if (!d.opaque || !p.d.opaque || d.opaque.vertices > p.cap || !solid) return 0
        reindex = true
      }
    if (i !== parts.length) return 0
    const solidIndex = region.opaque?.geometry.index
    const cutIndex = region.cutout?.geometry.index
    if (reindex) {
      if (indices > (solidIndex?.array.length ?? 0) || cutCount > (cutIndex?.array.length ?? 0)) return 0
    }
    let lo = Infinity
    let hi = -1
    let moved = false
    let wlo = Infinity
    let whi = -1
    for (const p of parts) {
      const d = this.chunkMeshes.get(p.key)!
      if (d === p.d) continue
      if (d.opaque && d.opaque !== p.d.opaque && solid) {
        const reshaped = !sameShape(p.d.opaque, d.opaque)
        writeVertices(regionArrays(solid), d.opaque, p.vb, p.ox, p.oz, reshaped)
        moved ||= reshaped
        lo = Math.min(lo, p.vb)
        hi = Math.max(hi, p.vb + d.opaque.vertices)
      }
      if (d.water && d.water !== p.d.water && water) {
        writeVertices(regionArrays(water), d.water, p.wb, p.ox, p.oz, false)
        wlo = Math.min(wlo, p.wb)
        whi = Math.max(whi, p.wb + d.water.vertices)
      }
      p.d = d
    }
    if (solid && hi > lo) markRange(solid, lo, hi, moved)
    if (water && whi > wlo) markRange(water, wlo, whi, false)
    if (reindex) {
      const arrays = parts.map(p => p.d.opaque).filter((a): a is MeshArrays => !!a)
      const first = parts.filter(p => p.d.opaque).map(p => p.vb)
      const rewrite = (mesh: THREE.Mesh | null, which: 'index' | 'cutIndex', bandsOf: 'bands' | 'cutBands') => {
        const attr = mesh?.geometry.index
        if (!mesh || !attr) return
        const bands = sectionIndex(arrays, first, which, bandsOf, attr.array as Uint16Array | Uint32Array)
        mesh.userData.bands = bands
        attr.updateRange.offset = 0
        attr.updateRange.count = bands[SECTIONS]
        attr.needsUpdate = true
      }
      rewrite(region.opaque, 'index', 'bands')
      rewrite(region.cutout, 'cutIndex', 'cutBands')
      // the draw ranges follow the new bands
      this.cullDirty = true
      return 1
    }
    return 0.25
  }

  /** bring up to `max` changed regions up to date (a merge counts 1, a patch its cost) */
  private rebuildRegions(max: number) {
    let n = 0
    const now = performance.now()
    for (const rk of this.dirtyRegions) {
      // and past the first one, at most ~2 ms a frame (a slow phone does one, a fast PC several)
      if (n >= max || (n > 0 && performance.now() - now > REGION_FRAME_MS)) break
      const old = this.regions.get(rk)
      // updated a moment ago: stays dirty, for later
      if (old && now - old.at < REGION_GAP_MS) continue
      this.dirtyRegions.delete(rk)
      const [rx, rz] = chunkOf(rk)
      const cost = old ? this.patchRegion(old, rx, rz) : 0
      if (cost) {
        old!.at = now
        this.regionUpdates.patched++
        n += cost
        continue
      }
      n++
      this.regionUpdates.rebuilt++
      this.disposeRegion(rk)
      const opaque: { a: MeshArrays; ox: number; oz: number }[] = []
      const water: { a: MeshArrays; ox: number; oz: number }[] = []
      const parts: RegionPart[] = []
      let wb = 0
      let minY = Infinity
      let maxY = -Infinity
      for (let dz = 0; dz < REGION; dz++)
        for (let dx = 0; dx < REGION; dx++) {
          const key = chunkKey(rx * REGION + dx, rz * REGION + dz)
          const d = this.chunkMeshes.get(key)
          if (!d) continue
          const ox = dx * CHUNK * 16
          const oz = dz * CHUNK * 16
          if (d.opaque) opaque.push({ a: d.opaque, ox, oz })
          if (d.water) water.push({ a: d.water, ox, oz })
          if (d.opaque || d.water) {
            parts.push({ key, d, ox, oz, vb: 0, cap: 0, wb })
            wb += d.water?.vertices ?? 0
            minY = Math.min(minY, d.minY)
            maxY = Math.max(maxY, d.maxY)
          }
        }
      if (!opaque.length && !water.length) continue
      // the same chunks as before, one of them changed (circuits, building): its slots get room to grow.
      // (Not while the region fills up as chunks load: no spare memory for terrain nobody changes.)
      const changing = !!old && old.parts.length === parts.length && old.parts.every((p, i) => p.key === parts[i].key)
      const solidMerge = opaque.length ? merge(opaque, changing) : null
      if (solidMerge) {
        let j = 0
        for (const p of parts) {
          if (!p.d.opaque) continue
          p.vb = solidMerge.first[j]
          p.cap = solidMerge.caps[j++]
        }
      }
      const [solid, cutout] = solidMerge ? this.buildMeshes(solidMerge.merged, opaqueMaterial, cutoutMaterial, rx, rz, minY, maxY) : [null, null]
      const region: Region = {
        opaque: solid,
        cutout,
        water: water.length ? this.buildMeshes(merge(water).merged, waterMaterial, null, rx, rz, minY, maxY)[0] : null,
        parts,
        at: now
      }
      for (const m of [region.opaque, region.cutout, region.water]) if (m) this.group.add(m)
      this.regions.set(rk, region)
      this.cullDirty = true
    }
  }

  private clearMeshes() {
    for (const rk of [...this.regions.keys()]) this.disposeRegion(rk)
    this.chunkMeshes.clear()
    this.dirtyRegions.clear()
  }

  /** loaded meshes and their triangle total (perf overlay / tests) */
  /** chunks with a mesh (the title screen waits for its view) */
  get meshedChunks() {
    return this.chunkMeshes.size
  }

  stats() {
    let triangles = 0
    let meshes = 0
    for (const r of this.regions.values())
      for (const m of [r.opaque, r.cutout, r.water]) {
        if (!m) continue
        meshes++
        const bands = m.userData.bands as Int32Array
        triangles += (bands[SECTIONS] - bands[0]) / 3
      }
    return { chunks: this.requested.size, loaded: this.world.chunks.size, meshedChunks: this.chunkMeshes.size, meshes, triangles }
  }
}
