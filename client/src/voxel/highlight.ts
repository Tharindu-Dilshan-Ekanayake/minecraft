/**
 * Block selection outline + mining crack overlay (2 draw calls at most).
 * The outline and the cracks fit the block's own shape (a slab, a torch, a lantern on its stand), not
 * always the whole cell. The cracks are pixel art on the block's own 16 x 16 grid: dark crack pixels
 * that grow out from the middle in 10 stages, the pixels around them darkening a stage later, and the
 * whole face going mottled near the end. When the block breaks it is simply gone (its pieces are the
 * particles'). The crack stages are drawn procedurally (no texture files).
 */
import * as THREE from 'three'
import { COLLIDE_TOP, RENDER, RENDER_CROP, RENDER_CROSS, RENDER_LOW, RENDER_SHAPE, RENDER_TORCH } from '../../../server/src/sim/blocks.ts'
import { SHAPE_KIND, shapeBoxes } from '../../../server/src/sim/shapes.ts'

const STAGES = 10
/** how dark: a crack pixel, a pixel next to one, a mottled pixel (alpha of near-black) */
const CRACK = 0.66
const NEAR = 0.3
const MOTTLE = 0.2

/**
 * the crack stages (one 16 x 16 tile per stage, stacked): every pixel gets the stage it darkens at,
 * from crack paths that branch out from near the middle (deterministic), so each stage holds the last
 */
const crackCanvas = () => {
  const c = document.createElement('canvas')
  c.width = 16
  c.height = 16 * STAGES
  const g = c.getContext('2d')!
  let s = 7654321
  const rnd = () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff
    return s / 0x7fffffff
  }
  // the stage each pixel cracks at (STAGES: never)
  const at = new Uint8Array(256).fill(STAGES)
  let paths = 0
  const walk = (x: number, y: number, a: number, len: number, from: number) => {
    paths++
    let fx = x + 0.5
    let fy = y + 0.5
    for (let k = 0; k < len; k++) {
      a += (rnd() - 0.5) * 1.1
      fx += Math.cos(a)
      fy += Math.sin(a)
      const ix = Math.floor(fx)
      const iy = Math.floor(fy)
      if (ix < 0 || iy < 0 || ix > 15 || iy > 15) break
      const stage = Math.min(STAGES - 1, from + Math.floor((k / len) * (STAGES - from)))
      const i = iy * 16 + ix
      at[i] = Math.min(at[i], stage)
      if (k > 0 && rnd() < 0.2 && paths < 34) walk(ix, iy, a + (rnd() < 0.5 ? 1 : -1) * (0.7 + rnd() * 0.7), 3 + Math.floor(rnd() * 5), Math.min(STAGES - 2, stage + 1))
    }
  }
  const cx = 7 + Math.floor(rnd() * 2)
  const cy = 7 + Math.floor(rnd() * 2)
  at[cy * 16 + cx] = 0
  const arms = 6
  for (let i = 0; i < arms; i++) walk(cx, cy, (i / arms) * Math.PI * 2 + rnd() * 0.7, 7 + Math.floor(rnd() * 6), i % 3)
  // the mottling: a random stage (late) for every pixel, nearer the cracks sooner
  const mottle = new Uint8Array(256)
  for (let i = 0; i < 256; i++) mottle[i] = 5 + Math.floor(rnd() * 9)
  const img = g.createImageData(16, 16 * STAGES)
  for (let stage = 0; stage < STAGES; stage++)
    for (let i = 0; i < 256; i++) {
      const x = i & 15
      const y = i >> 4
      let a = 0
      if (at[i] <= stage) a = CRACK
      else {
        // next to a crack pixel that is a stage old
        let near = false
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nx = x + dx
          const ny = y + dy
          if (nx >= 0 && ny >= 0 && nx < 16 && ny < 16 && at[ny * 16 + nx] + 1 <= stage) near = true
        }
        if (near) a = NEAR
        else if (mottle[i] <= stage) a = MOTTLE
      }
      if (!a) continue
      const o = ((stage * 16 + y) * 16 + x) * 4
      img.data[o] = 18
      img.data[o + 1] = 14
      img.data[o + 2] = 10
      img.data[o + 3] = Math.round(a * 255)
    }
  g.putImageData(img, 0, 0)
  return c
}

/** the part of its cell a block shows (x0 y0 z0 x1 y1 z1, 0..1): its shape's boxes, a plant's, a torch's */
const boundsOf = (id: number, x: number, y: number, z: number, get: (x: number, y: number, z: number) => number, out: number[]) => {
  const r = RENDER[id]
  out.length = 0
  if (r === RENDER_SHAPE || SHAPE_KIND[id]) {
    const boxes: number[] = []
    shapeBoxes(id, x, y, z, get, false, boxes)
    if (boxes.length) {
      out.push(1, 1, 1, 0, 0, 0)
      for (let k = 0; k < boxes.length; k += 6)
        for (let a = 0; a < 3; a++) {
          out[a] = Math.min(out[a], boxes[k + a] / 16)
          out[a + 3] = Math.max(out[a + 3], boxes[k + a + 3] / 16)
        }
      return out
    }
  }
  if (r === RENDER_CROSS || r === RENDER_CROP) out.push(0.125, 0, 0.125, 0.875, 0.8, 0.875)
  else if (r === RENDER_TORCH) out.push(0.375, 0, 0.375, 0.625, 0.65, 0.625)
  else if (r === RENDER_LOW) out.push(0, 0, 0, 1, Math.max(0.0625, COLLIDE_TOP[id] || 0.5625), 1)
  else out.push(0, 0, 0, 1, 1, 1)
  return out
}

export default class BlockHighlight {
  constructor(
    scene: THREE.Scene,
    private readonly get: (x: number, y: number, z: number) => number = () => 0
  ) {
    // a unit box from 0 to 1: placed and scaled to the block's bounds
    const box = new THREE.BoxGeometry(1, 1, 1)
    box.translate(0.5, 0.5, 0.5)
    this.outline = new THREE.LineSegments(
      new THREE.EdgesGeometry(box),
      new THREE.LineBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.45 })
    )
    this.outline.visible = false
    this.outline.matrixAutoUpdate = false
    scene.add(this.outline)

    const tex = new THREE.CanvasTexture(crackCanvas())
    tex.magFilter = THREE.NearestFilter
    tex.minFilter = THREE.NearestFilter
    tex.generateMipmaps = false
    tex.flipY = false
    tex.repeat.set(1, 1 / STAGES)
    this.crackTexture = tex
    this.crack = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshBasicMaterial({
        map: tex,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1
      })
    )
    this.crack.visible = false
    this.crack.matrixAutoUpdate = false
    scene.add(this.crack)
  }

  outline: THREE.LineSegments
  crack: THREE.Mesh
  crackTexture: THREE.CanvasTexture
  private key = ''
  private bounds: number[] = [0, 0, 0, 1, 1, 1]

  /** show the outline around block (x, y, z), or hide it (its bounds are worked out when it changes) */
  set(x: number, y: number, z: number, visible: boolean) {
    this.outline.visible = visible
    if (!visible) {
      this.crack.visible = false
      this.key = ''
      return
    }
    const id = this.get(x, y, z)
    const key = `${x},${y},${z},${id}`
    if (key === this.key) return
    this.key = key
    const b = boundsOf(id, x, y, z, this.get, this.bounds)
    const e = 0.002
    this.outline.position.set(x + b[0] - e, y + b[1] - e, z + b[2] - e)
    this.outline.scale.set(b[3] - b[0] + 2 * e, b[4] - b[1] + 2 * e, b[5] - b[2] + 2 * e)
    this.outline.updateMatrix()
    this.crack.position.set(x + (b[0] + b[3]) / 2, y + (b[1] + b[4]) / 2, z + (b[2] + b[5]) / 2)
    this.crack.scale.set(b[3] - b[0] + 0.004, b[4] - b[1] + 0.004, b[5] - b[2] + 0.004)
    this.crack.updateMatrix()
  }

  /** mining progress 0..1 (0 hides the cracks) */
  setProgress(p: number) {
    if (p <= 0 || !this.outline.visible) {
      this.crack.visible = false
      return
    }
    const stage = Math.min(STAGES - 1, Math.floor(p * STAGES))
    this.crackTexture.offset.y = stage / STAGES
    this.crack.visible = true
  }
}
