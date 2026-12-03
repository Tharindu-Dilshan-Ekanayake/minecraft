/**
 * Bits flying off a broken block: small cubes in the block's own colours (sampled from its texture
 * once per block type), thrown up and out, falling and shrinking away. One instanced mesh with a
 * fixed pool (no allocation per frame, no new objects per break): one draw call. Off on the LOW preset.
 */
import * as THREE from 'three'
import { FACE_TILES, SOLID } from '../../../server/src/sim/blocks.ts'
import { atlasCanvas } from '../voxel/atlas'
import { ATLAS_TILES } from '../voxel/mesher'

const MAX = 120
const LIFE = 0.75
const GRAVITY = 18
/** critical hit sparks (bright: lit like the world but above 1) */
const SPARK = new THREE.Color(1.6, 1.25, 0.45)
const SPARK_HOT = new THREE.Color(1.8, 1.7, 1.2)
const HEART = new THREE.Color(1.4, 0.15, 0.25)
const HEART_PINK = new THREE.Color(1.6, 0.5, 0.7)

export default class BlockParticles {
  readonly mesh: THREE.InstancedMesh
  private readonly pos = new Float32Array(MAX * 3)
  private readonly vel = new Float32Array(MAX * 3)
  private readonly life = new Float32Array(MAX)
  private readonly size = new Float32Array(MAX)
  /** gravity per bit (hearts float up) */
  private readonly grav = new Float32Array(MAX).fill(1)
  private next = 0
  private alive = 0
  private readonly colors = new Map<number, THREE.Color[]>()
  private readonly m = new THREE.Matrix4()
  private readonly q = new THREE.Quaternion()
  private readonly v = new THREE.Vector3()
  private readonly sv = new THREE.Vector3()

  constructor(
    scene: THREE.Scene,
    private readonly getBlock: (x: number, y: number, z: number) => number,
    /** how many bits per break (0 = off: the LOW preset) */
    private readonly perBreak: () => number
  ) {
    this.mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshLambertMaterial(), MAX)
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    this.mesh.count = 0
    this.mesh.visible = false
    this.mesh.frustumCulled = false
    // stays at the origin (the instances are placed): no matrix work per frame
    this.mesh.matrixAutoUpdate = false
    const white = new THREE.Color(1, 1, 1)
    for (let i = 0; i < MAX; i++) this.mesh.setColorAt(i, white)
    scene.add(this.mesh)
  }

  /** a few colours from the block's side texture (cached) */
  private colorsOf(id: number) {
    let list = this.colors.get(id)
    if (list) return list
    list = []
    const tile = FACE_TILES[id * 6 + 4] >= 0 ? FACE_TILES[id * 6 + 4] : FACE_TILES[id * 6]
    if (tile >= 0) {
      const g = atlasCanvas.getContext('2d')!
      const d = g.getImageData((tile % ATLAS_TILES) * 16, Math.floor(tile / ATLAS_TILES) * 16, 16, 16).data
      for (let k = 0; k < 6; k++) {
        const i = ((3 + k * 2) * 16 + (2 + k * 2)) * 4
        if (d[i + 3] < 128) continue
        list.push(new THREE.Color(d[i] / 255, d[i + 1] / 255, d[i + 2] / 255))
      }
    }
    if (!list.length) list.push(new THREE.Color(0.5, 0.5, 0.5))
    this.colors.set(id, list)
    return list
  }

  /** a critical hit on a mob standing at (x, y, z): golden sparks fly out of it (none on LOW) */
  sparks(x: number, y: number, z: number) {
    const n = Math.min(12, this.perBreak())
    if (n <= 0) return
    for (let k = 0; k < n; k++) {
      const i = this.next
      this.next = (this.next + 1) % MAX
      const a = Math.random() * Math.PI * 2
      const sp = 3 + Math.random() * 3
      this.pos[i * 3] = x
      this.pos[i * 3 + 1] = y + 0.9 + Math.random() * 0.5
      this.pos[i * 3 + 2] = z
      this.vel[i * 3] = Math.cos(a) * sp
      this.vel[i * 3 + 1] = 2 + Math.random() * 4
      this.vel[i * 3 + 2] = Math.sin(a) * sp
      this.life[i] = 0.5 + Math.random() * 0.25
      this.size[i] = 0.05 + Math.random() * 0.04
      this.mesh.setColorAt(i, k % 3 ? SPARK : SPARK_HOT)
      this.grav[i] = 1
    }
    this.alive = MAX
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true
  }

  /** an animal in love (or just tamed): a few red hearts drift up from (x, y, z) (none on LOW) */
  hearts(x: number, y: number, z: number) {
    if (this.perBreak() <= 0) return
    for (let k = 0; k < 2; k++) {
      const i = this.next
      this.next = (this.next + 1) % MAX
      this.pos[i * 3] = x + (Math.random() - 0.5) * 0.6
      this.pos[i * 3 + 1] = y + Math.random() * 0.2
      this.pos[i * 3 + 2] = z + (Math.random() - 0.5) * 0.6
      this.vel[i * 3] = (Math.random() - 0.5) * 0.3
      this.vel[i * 3 + 1] = 0.6
      this.vel[i * 3 + 2] = (Math.random() - 0.5) * 0.3
      this.life[i] = 1
      this.size[i] = 0.1
      this.grav[i] = -0.04
      this.mesh.setColorAt(i, k ? HEART : HEART_PINK)
    }
    this.alive = MAX
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true
  }

  /**
   * content phase 10: motes of one colour at (x, y, z): rising glints (a townsperson's new work or
   * level, a cure) or a burst flung up (a hexer's fangs); none on LOW
   */
  motes(x: number, y: number, z: number, color: string, count: number, burst: boolean) {
    const n = Math.min(count, this.perBreak() + 4)
    if (this.perBreak() <= 0) return
    this.splashColor.set(color)
    for (let k = 0; k < n; k++) {
      const i = this.next
      this.next = (this.next + 1) % MAX
      const a = Math.random() * Math.PI * 2
      const r = burst ? 0.2 : 0.3 + Math.random() * 0.4
      this.pos[i * 3] = x + Math.cos(a) * r
      this.pos[i * 3 + 1] = y + Math.random() * (burst ? 0.2 : 0.8)
      this.pos[i * 3 + 2] = z + Math.sin(a) * r
      this.vel[i * 3] = burst ? Math.cos(a) * 2 : (Math.random() - 0.5) * 0.3
      this.vel[i * 3 + 1] = burst ? 4 + Math.random() * 3 : 0.5 + Math.random() * 0.5
      this.vel[i * 3 + 2] = burst ? Math.sin(a) * 2 : (Math.random() - 0.5) * 0.3
      this.life[i] = burst ? 0.5 : 0.9 + Math.random() * 0.4
      this.size[i] = burst ? 0.09 : 0.06 + Math.random() * 0.03
      this.mesh.setColorAt(i, this.splashColor)
      this.grav[i] = burst ? 1 : -0.03
    }
    this.alive = MAX
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true
  }

  /** a splash potion or a fireball burst at (x, y, z): drops of its colour fly out (none on LOW) */
  splash(x: number, y: number, z: number, color: string, big: boolean) {
    const n = Math.min(big ? 18 : 12, this.perBreak() + 2)
    if (this.perBreak() <= 0) return
    this.splashColor.set(color)
    for (let k = 0; k < n; k++) {
      const i = this.next
      this.next = (this.next + 1) % MAX
      const a = Math.random() * Math.PI * 2
      const sp = (big ? 4 : 2.5) + Math.random() * 2
      this.pos[i * 3] = x
      this.pos[i * 3 + 1] = y + 0.2
      this.pos[i * 3 + 2] = z
      this.vel[i * 3] = Math.cos(a) * sp
      this.vel[i * 3 + 1] = 1.5 + Math.random() * 3
      this.vel[i * 3 + 2] = Math.sin(a) * sp
      this.life[i] = 0.5 + Math.random() * 0.3
      this.size[i] = (big ? 0.12 : 0.07) + Math.random() * 0.05
      this.mesh.setColorAt(i, this.splashColor)
      this.grav[i] = 0.6
    }
    this.alive = MAX
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true
  }
  private splashColor = new THREE.Color()

  /** a block broke at (x, y, z) */
  burst(x: number, y: number, z: number, id: number) {
    const n = this.perBreak()
    if (n <= 0) return
    const cols = this.colorsOf(id)
    for (let k = 0; k < n; k++) {
      const i = this.next
      this.next = (this.next + 1) % MAX
      this.pos[i * 3] = x + 0.2 + Math.random() * 0.6
      this.pos[i * 3 + 1] = y + 0.2 + Math.random() * 0.6
      this.pos[i * 3 + 2] = z + 0.2 + Math.random() * 0.6
      this.vel[i * 3] = (Math.random() - 0.5) * 3
      this.vel[i * 3 + 1] = 2 + Math.random() * 3
      this.vel[i * 3 + 2] = (Math.random() - 0.5) * 3
      this.life[i] = LIFE * (0.6 + Math.random() * 0.4)
      this.size[i] = 0.07 + Math.random() * 0.06
      this.mesh.setColorAt(i, cols[k % cols.length])
      this.grav[i] = 1
    }
    this.alive = MAX
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true
  }

  update(dt: number) {
    if (!this.alive) return
    let live = 0
    let count = 0
    for (let i = 0; i < MAX; i++) {
      if (this.life[i] <= 0) {
        // dead slots draw nothing (scaled to zero)
        this.m.makeScale(0, 0, 0)
        this.mesh.setMatrixAt(i, this.m)
        continue
      }
      live++
      count = i + 1
      this.life[i] -= dt
      const o = i * 3
      this.vel[o + 1] -= GRAVITY * this.grav[i] * dt
      let nx = this.pos[o] + this.vel[o] * dt
      let ny = this.pos[o + 1] + this.vel[o + 1] * dt
      let nz = this.pos[o + 2] + this.vel[o + 2] * dt
      // land on blocks
      if (SOLID[this.getBlock(Math.floor(nx), Math.floor(ny), Math.floor(nz))]) {
        ny = this.pos[o + 1]
        nx = this.pos[o]
        nz = this.pos[o + 2]
        this.vel[o] *= 0.3
        this.vel[o + 1] = 0
        this.vel[o + 2] *= 0.3
      }
      this.pos[o] = nx
      this.pos[o + 1] = ny
      this.pos[o + 2] = nz
      const s = this.size[i] * Math.min(1, this.life[i] / 0.25)
      this.m.compose(this.v.set(nx, ny, nz), this.q, this.sv.set(s, s, s))
      this.mesh.setMatrixAt(i, this.m)
    }
    this.mesh.count = count
    // nothing flying: skip the mesh entirely
    this.mesh.visible = count > 0
    this.mesh.instanceMatrix.needsUpdate = true
    if (!live) this.alive = 0
  }
}
