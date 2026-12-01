/**
 * Main-thread side of the voxel world.
 *
 * - Keeps a mirror of loaded chunk data (VoxelWorld) for physics, raycasts
 *   and the single-player simulation; edits are applied here first.
 * - Asks the worker for chunks around the camera: data out to radius + 1.5
 *   (neighbours for lighting), meshes out to radius + 0.5, drops beyond + 2.5.
 * - One opaque mesh (+ one water mesh) per chunk; frustum culled per chunk.
 */
import * as THREE from 'three'
import MeshWorker from './worker?worker'
import { VoxelWorld, chunkKey, chunkOf } from '../../../server/src/sim/voxel.ts'
import { CHUNK } from '../../../server/src/sim/constants.ts'
import { TARGETABLE } from '../../../server/src/sim/blocks.ts'
import { opaqueMaterial, waterMaterial } from './material'
import type { MeshArrays } from './mesher'

type ChunkMeshes = { opaque: THREE.Mesh | null; water: THREE.Mesh | null }
type MeshMsg = {
  type: 'mesh'
  gen: number
  cx: number
  cz: number
  opaque: MeshArrays | null
  water: MeshArrays | null
  minY: number
  maxY: number
}
type DataMsg = { type: 'data'; gen: number; cx: number; cz: number; data: Uint8Array }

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
  /** called when chunk data for (cx, cz) arrives */
  onChunk: ((cx: number, cz: number) => void) | null = null

  private requested = new Map<number, boolean>()
  private meshes = new Map<number, ChunkMeshes>()
  private centreX = NaN
  private centreZ = NaN
  private areaDirty = true
  private hit: RayHit = { x: 0, y: 0, z: 0, nx: 0, ny: 0, nz: 0, id: 0, distance: 0 }

  get seed() {
    return this.world.seed
  }

  /** Start a world: seed + existing edits (from a save or the server). */
  newWorld(seed: number, edits: Iterable<[string, number]> = []) {
    this.clearMeshes()
    this.gen++
    this.world = new VoxelWorld(seed)
    this.world.loadEdits(edits)
    this.requested.clear()
    this.worker.postMessage({ type: 'init', seed, gen: this.gen })
    this.centreX = this.centreZ = NaN
    this.active = true
  }

  /** Back to the menu: forget everything. */
  stop() {
    this.active = false
    this.clearMeshes()
    this.requested.clear()
    this.gen++
    this.worker.postMessage({ type: 'init', seed: 0, gen: this.gen })
  }

  setRadius(r: number) {
    if (r === this.radius) return
    this.radius = r
    this.areaDirty = true
  }

  // ------------------------------------------------------------ blocks

  getBlock(x: number, y: number, z: number) {
    return this.world.getBlock(x, y, z)
  }

  /** Change a block locally (mirror + worker remesh). */
  setBlock(x: number, y: number, z: number, id: number) {
    if (this.world.getBlock(x, y, z) === id && this.world.edits.get(`${x},${y},${z}`) === id) return
    this.world.setBlock(x, y, z, id)
    this.worker.postMessage({ type: 'edit', x, y, z, id })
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
      if (TARGETABLE[id]) {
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

  update() {
    if (!this.active) return
    const cx = Math.floor(this.camera.position.x / CHUNK)
    const cz = Math.floor(this.camera.position.z / CHUNK)
    if (cx === this.centreX && cz === this.centreZ && !this.areaDirty) return
    this.centreX = cx
    this.centreZ = cz
    this.areaDirty = false
    this.worker.postMessage({ type: 'centre', cx, cz })

    const R = this.radius
    const dataR2 = (R + 1.5) ** 2
    const meshR2 = (R + 0.5) ** 2
    const dropR2 = (R + 2.5) ** 2
    const want: { cx: number; cz: number; mesh: boolean; edits: [number, number][] }[] = []
    const span = R + 2
    for (let dz = -span; dz <= span; dz++)
      for (let dx = -span; dx <= span; dx++) {
        const d2 = dx * dx + dz * dz
        if (d2 > dataR2) continue
        const key = chunkKey(cx + dx, cz + dz)
        const mesh = d2 <= meshR2
        const prev = this.requested.get(key)
        if (prev === mesh) continue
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

  private buildMesh(a: MeshArrays, material: THREE.Material, cx: number, cz: number, minY: number, maxY: number) {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(a.position, 3))
    g.setAttribute('uvp', new THREE.BufferAttribute(a.uv, 2))
    g.setAttribute('tint', new THREE.BufferAttribute(a.color, 3, true))
    g.setAttribute('light', new THREE.BufferAttribute(a.light, 2, true))
    g.setIndex(new THREE.BufferAttribute(a.index, 1))
    // geometry units are 1/16 block; the mesh is scaled by 1/16
    const half = (maxY - minY) * 8 + 16
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(128, (minY + maxY) * 8, 128), Math.sqrt(128 * 128 * 2 + half * half))
    g.boundingBox = new THREE.Box3(new THREE.Vector3(0, minY * 16, 0), new THREE.Vector3(256, maxY * 16 + 16, 256))
    const mesh = new THREE.Mesh(g, material)
    mesh.position.set(cx * CHUNK, 0, cz * CHUNK)
    mesh.scale.setScalar(1 / 16)
    mesh.matrixAutoUpdate = false
    mesh.updateMatrix()
    return mesh
  }

  private setMesh(key: number, m: MeshMsg) {
    this.disposeMesh(key)
    const entry: ChunkMeshes = {
      opaque: m.opaque ? this.buildMesh(m.opaque, opaqueMaterial, m.cx, m.cz, m.minY, m.maxY) : null,
      water: m.water ? this.buildMesh(m.water, waterMaterial, m.cx, m.cz, m.minY, m.maxY) : null
    }
    if (entry.opaque) this.group.add(entry.opaque)
    if (entry.water) this.group.add(entry.water)
    this.meshes.set(key, entry)
  }

  private disposeMesh(key: number) {
    const e = this.meshes.get(key)
    if (!e) return
    for (const m of [e.opaque, e.water]) {
      if (!m) continue
      this.group.remove(m)
      m.geometry.dispose()
    }
    this.meshes.delete(key)
  }

  private clearMeshes() {
    for (const key of [...this.meshes.keys()]) this.disposeMesh(key)
  }

  /** loaded meshes and their triangle total (perf overlay / tests) */
  stats() {
    let triangles = 0
    let meshes = 0
    for (const e of this.meshes.values())
      for (const m of [e.opaque, e.water]) {
        if (!m) continue
        meshes++
        triangles += (m.geometry.index?.count ?? 0) / 3
      }
    return { chunks: this.requested.size, loaded: this.world.chunks.size, meshes, triangles }
  }
}
