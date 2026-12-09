import * as THREE from 'three'
import { uploadFirst } from './utils'
import type VoxelTerrain from './voxel'
import { ghostCell } from './control/physics'
import { quality } from './bloxity/quality'

/**
 * One Block's safe edge, seen (physics.ts ghostCell: the open cells beside a floor's edge, over the
 * void, that hold the player up). While the player stands on it or right beside it, the ring cells
 * round their feet show as faint glass tiles, brightest underfoot, so it is plain where one may walk.
 * One instanced mesh of at most 25 tiles (1 draw call, 50 triangles), worked out again when the player
 * reaches another cell and a few times a second (blocks are placed and broken); a slow shimmer (LOW:
 * still). Nothing is made per frame.
 */
const R = 2
const MAX = (2 * R + 1) * (2 * R + 1)
const RECHECK = 0.25

const tileTexture = () => {
  const c = document.createElement('canvas')
  c.width = c.height = 32
  const g = c.getContext('2d')!
  g.fillStyle = 'rgba(255, 255, 255, 0.16)'
  g.fillRect(2, 2, 28, 28)
  g.strokeStyle = 'rgba(255, 255, 255, 0.9)'
  g.lineWidth = 2
  g.strokeRect(3, 3, 26, 26)
  return new THREE.CanvasTexture(c)
}

const tmpMatrix = new THREE.Matrix4()
const tmpColor = new THREE.Color()

export default class GhostEdge {
  constructor(scene: THREE.Scene, terrain: VoxelTerrain) {
    this.terrain = terrain
    const geometry = new THREE.PlaneGeometry(0.94, 0.94)
    geometry.rotateX(-Math.PI / 2)
    this.material = new THREE.MeshBasicMaterial({
      map: tileTexture(),
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide
    })
    this.mesh = new THREE.InstancedMesh(geometry, this.material, MAX)
    // (a colour for each tile: fainter further from the feet)
    this.mesh.setColorAt(0, tmpColor.setRGB(1, 1, 1))
    this.mesh.count = 0
    this.mesh.visible = false
    this.mesh.frustumCulled = false
    this.mesh.renderOrder = 2
    scene.add(this.mesh)
  }

  terrain: VoxelTerrain
  private mesh: THREE.InstancedMesh
  private material: THREE.MeshBasicMaterial
  /** the ring cells found: x, z pairs (n of them) with their tops at `top` */
  private cells = new Int32Array(MAX * 2)
  private n = 0
  private top = 0
  private cx = NaN
  private cy = NaN
  private cz = NaN
  private timer = 0
  private t = 0
  private fade = 0

  /** each frame: `on` (playing a One Block world on foot: control.ghostEdges); the feet at (x, y, z) */
  update(dt: number, on: boolean, x: number, y: number, z: number) {
    this.t += dt
    const top = Math.floor(y + 1e-3)
    const fx = Math.floor(x)
    const fz = Math.floor(z)
    if (on && ((this.timer -= dt) <= 0 || fx !== this.cx || fz !== this.cz || top !== this.cy)) {
      this.timer = RECHECK
      this.cx = fx
      this.cy = top
      this.cz = fz
      this.find(fx, top, fz)
    }
    // shown while standing on the ring or beside it (a ring cell within a block of the feet, at their level)
    const near = on && y - top < 0.25 && this.nearFeet(x, z)
    this.fade += ((near ? 1 : 0) - this.fade) * Math.min(1, dt * 6)
    if (this.fade < 0.02 || !this.n) {
      this.mesh.visible = false
      return
    }
    const still = quality.get().name === 'LOW'
    this.material.opacity = this.fade * (still ? 0.5 : 0.45 + Math.sin(this.t * 2.6) * 0.1)
    for (let i = 0; i < this.n; i++) {
      const tx = this.cells[i * 2] + 0.5
      const tz = this.cells[i * 2 + 1] + 0.5
      tmpMatrix.makeTranslation(tx, this.top + 0.004, tz)
      this.mesh.setMatrixAt(i, tmpMatrix)
      const k = Math.max(0.12, 1 - Math.hypot(tx - x, tz - z) / 2.6)
      this.mesh.setColorAt(i, tmpColor.setRGB(0.55 * k, 0.85 * k, k))
    }
    this.mesh.count = this.n
    uploadFirst(this.mesh.instanceMatrix, this.n)
    if (this.mesh.instanceColor) uploadFirst(this.mesh.instanceColor, this.n)
    this.mesh.visible = true
  }

  /** the ring cells within R of (fx, fz) whose tops are at `top` */
  private find(fx: number, top: number, fz: number) {
    this.n = 0
    this.top = top
    for (let dz = -R; dz <= R; dz++)
      for (let dx = -R; dx <= R; dx++)
        if (ghostCell(this.terrain, fx + dx, top - 1, fz + dz)) {
          this.cells[this.n * 2] = fx + dx
          this.cells[this.n * 2 + 1] = fz + dz
          this.n++
        }
  }

  /** a ring cell within a block of the feet? */
  private nearFeet(x: number, z: number) {
    for (let i = 0; i < this.n; i++) {
      const cx = this.cells[i * 2]
      const cz = this.cells[i * 2 + 1]
      const dx = Math.max(cx - x, 0, x - (cx + 1))
      const dz = Math.max(cz - z, 0, z - (cz + 1))
      if (dx * dx + dz * dz <= 1) return true
    }
    return false
  }
}
