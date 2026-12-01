/**
 * Draws mobs (one InstancedMesh per mob type), dropped items (sprites) and
 * skeleton arrows. Reads any `forEach`-able map of snapshots: the Colyseus
 * MapSchema in multiplayer or the local sim's Map in single player.
 * No allocation in the per-frame path.
 */
import * as THREE from 'three'
import { buildMobModel, MOB_MODELS } from './models'
import { getItem } from '../items'

export type MobSnapshot = {
  type: number
  x: number
  y: number
  z: number
  ry: number
  health: number
  fuse: number
  hurtAt: number
  burning?: boolean
}
export type ItemSnapshot = { x: number; y: number; z: number; item: string; count: number }
type Source<T> = { forEach(cb: (v: T, key: string | number) => void): void }

const MAX_PER_TYPE = 24
const dummy = new THREE.Object3D()
const white = new THREE.Color(1, 1, 1)
const red = new THREE.Color(1, 0.3, 0.3)
const flash = new THREE.Color(2, 2, 2)
const fire = new THREE.Color(1.6, 0.8, 0.3)

type Smoothed = { x: number; y: number; z: number; ry: number; seen: number; type: number }

const arrowGeometry = new THREE.BoxGeometry(0.06, 0.06, 0.6)
const arrowMaterial = new THREE.MeshLambertMaterial({ color: 0xcfcfcf })
const ARROWS = 8

export default class MobRenderer {
  constructor(scene: THREE.Scene) {
    this.scene = scene
    for (const type in MOB_MODELS) {
      const { geometry, material } = buildMobModel(Number(type))
      const mesh = new THREE.InstancedMesh(geometry, material, MAX_PER_TYPE)
      mesh.count = 0
      mesh.frustumCulled = false
      mesh.userData.mobType = Number(type)
      // instance colours (hurt tint / creeper flash)
      for (let i = 0; i < MAX_PER_TYPE; i++) mesh.setColorAt(i, white)
      scene.add(mesh)
      this.meshes[Number(type)] = mesh
      this.ids[Number(type)] = new Array(MAX_PER_TYPE).fill('')
      this.counts[Number(type)] = 0
    }
    for (let i = 0; i < ARROWS; i++) {
      const a = new THREE.Mesh(arrowGeometry, arrowMaterial)
      a.visible = false
      scene.add(a)
      this.arrows.push({ mesh: a, from: new THREE.Vector3(), to: new THREE.Vector3(), t: 1 })
    }
  }

  scene: THREE.Scene
  meshes: Record<number, THREE.InstancedMesh> = {}
  /** mob id per instance slot, for attack raycasts */
  ids: Record<number, string[]> = {}
  counts: Record<number, number> = {}
  smoothed = new Map<string, Smoothed>()
  frame = 0
  alpha = 0
  now = 0
  /** tells whether a mob was hit within the last 0.3 s (differs per source) */
  hurtRecent: (m: MobSnapshot) => boolean = () => false

  // items
  sprites = new Map<string, THREE.Sprite>()
  spriteSeen = new Map<string, number>()
  materials = new Map<string, THREE.SpriteMaterial>()

  arrows: { mesh: THREE.Mesh; from: THREE.Vector3; to: THREE.Vector3; t: number }[] = []

  get mobMeshes() {
    return Object.values(this.meshes)
  }

  update(mobs: Source<MobSnapshot> | null, items: Source<ItemSnapshot> | null, delta: number) {
    this.frame++
    this.now = performance.now()
    this.alpha = 1 - Math.exp(-delta * 14)
    for (const t in this.counts) this.counts[t] = 0

    mobs?.forEach(this.updateMob)

    if (this.smoothed.size > 0) {
      for (const [id, s] of this.smoothed) if (s.seen !== this.frame) this.smoothed.delete(id)
    }
    for (const t in this.meshes) {
      const mesh = this.meshes[t]
      mesh.count = this.counts[t]
      mesh.instanceMatrix.needsUpdate = true
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
    }

    items?.forEach(this.updateItem)
    for (const [id, sprite] of this.sprites) {
      if (this.spriteSeen.get(id) !== this.frame) {
        this.scene.remove(sprite)
        this.sprites.delete(id)
        this.spriteSeen.delete(id)
      }
    }

    for (const a of this.arrows) {
      if (a.t >= 1) continue
      a.t = Math.min(1, a.t + delta / 0.45)
      a.mesh.position.lerpVectors(a.from, a.to, a.t)
      if (a.t >= 1) a.mesh.visible = false
    }
  }

  private updateMob = (m: MobSnapshot, key: string | number) => {
    const id = String(key)
    const type = m.type
    const mesh = this.meshes[type]
    if (!mesh) return
    const i = this.counts[type]
    if (i >= MAX_PER_TYPE) return

    let s = this.smoothed.get(id)
    if (!s) {
      s = { x: m.x, y: m.y, z: m.z, ry: m.ry, seen: 0, type }
      this.smoothed.set(id, s)
    }
    s.seen = this.frame
    const a = this.alpha
    s.x += (m.x - s.x) * a
    s.y += (m.y - s.y) * a
    s.z += (m.z - s.z) * a
    let d = m.ry - s.ry
    d = Math.atan2(Math.sin(d), Math.cos(d))
    s.ry += d * a

    dummy.position.set(s.x, s.y, s.z)
    dummy.rotation.set(0, s.ry, 0)
    // creeper swells while its fuse burns
    const swell = m.fuse > 0 ? 1 + m.fuse * 0.3 : 1
    dummy.scale.set(swell, swell, swell)
    dummy.updateMatrix()
    mesh.setMatrixAt(i, dummy.matrix)
    const hurt = this.hurtRecent(m)
    const blink = Math.floor(this.now / 120) % 2 === 0
    mesh.setColorAt(i, hurt ? red : m.burning && blink ? fire : m.fuse > 0 && blink ? flash : white)
    this.ids[type][i] = id
    this.counts[type] = i + 1
  }

  private updateItem = (it: ItemSnapshot, key: string | number) => {
    const id = String(key)
    let sprite = this.sprites.get(id)
    if (!sprite) {
      const def = getItem(it.item)
      if (!def) return
      let mat = this.materials.get(it.item)
      if (!mat) {
        const tex = new THREE.TextureLoader().load(def.icon)
        tex.magFilter = THREE.NearestFilter
        tex.minFilter = THREE.NearestFilter
        mat = new THREE.SpriteMaterial({ map: tex, alphaTest: 0.5 })
        this.materials.set(it.item, mat)
      }
      sprite = new THREE.Sprite(mat)
      sprite.scale.setScalar(0.35)
      this.scene.add(sprite)
      this.sprites.set(id, sprite)
    }
    this.spriteSeen.set(id, this.frame)
    // bob like Java's dropped items
    sprite.position.set(it.x, it.y + 0.25 + Math.sin(this.now / 400 + it.x) * 0.06, it.z)
  }

  /** Mob id under a ray (within `maxDistance`), or null. */
  pick(raycaster: THREE.Raycaster, maxDistance: number): string | null {
    const hits = raycaster.intersectObjects(this.mobMeshes)
    const hit = hits[0]
    if (!hit || hit.distance > maxDistance || hit.instanceId === undefined) return null
    const type = hit.object.userData.mobType as number
    return this.ids[type]?.[hit.instanceId] ?? null
  }

  arrow(fx: number, fy: number, fz: number, tx: number, ty: number, tz: number) {
    const a = this.arrows.find(a => a.t >= 1) ?? this.arrows[0]
    a.from.set(fx, fy, fz)
    a.to.set(tx, ty, tz)
    a.t = 0
    a.mesh.position.copy(a.from)
    a.mesh.lookAt(a.to)
    a.mesh.visible = true
  }

  clear() {
    this.smoothed.clear()
    for (const t in this.meshes) {
      this.meshes[t].count = 0
      this.counts[t] = 0
    }
    for (const sprite of this.sprites.values()) this.scene.remove(sprite)
    this.sprites.clear()
    this.spriteSeen.clear()
    for (const a of this.arrows) {
      a.t = 1
      a.mesh.visible = false
    }
  }

  /** draw calls currently used by mobs (for the perf overlay) */
  get drawCalls() {
    let n = 0
    for (const t in this.meshes) if (this.counts[t] > 0) n += Array.isArray(this.meshes[t].material) ? 2 : 1
    return n + this.sprites.size
  }
}
