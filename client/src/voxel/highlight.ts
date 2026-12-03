/**
 * Block selection outline + mining crack overlay (2 draw calls at most).
 * The outline and the cracks fit the block's own shape (a slab, a torch, a lantern on its stand), not
 * always the whole cell. Crack lines branch out from near the middle and grow with each stage; they
 * swell a little with each dig. When the block breaks it is simply gone (its pieces are the
 * particles'). The crack stages are drawn procedurally (no texture files).
 */
import * as THREE from 'three'
import { COLLIDE_TOP, RENDER, RENDER_CROP, RENDER_CROSS, RENDER_LOW, RENDER_SHAPE, RENDER_TORCH } from '../../../server/src/sim/blocks.ts'
import { SHAPE_KIND, shapeBoxes } from '../../../server/src/sim/shapes.ts'

const STAGES = 10
/** a dig's pulse: how much the cracks swell, and how fast it settles (s) */
const PULSE = 0.035
const PULSE_TIME = 0.14

/**
 * the crack stages: crack lines branch out from near the middle of the face (deterministic) and grow
 * longer with each stage, more branches joining; a dark line with a faint light edge so it reads on
 * dark and light blocks alike
 */
const crackCanvas = () => {
  const c = document.createElement('canvas')
  c.width = 16
  c.height = 16 * STAGES
  const g = c.getContext('2d')!
  let s = 1234567
  const rnd = () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff
    return s / 0x7fffffff
  }
  // each path: the pixels it walks through, and the stage it starts growing at
  type Path = { px: [number, number][]; from: number }
  const paths: Path[] = []
  const walk = (x: number, y: number, a: number, len: number, from: number) => {
    const px: [number, number][] = []
    let fx = x + 0.5
    let fy = y + 0.5
    for (let k = 0; k < len; k++) {
      a += (rnd() - 0.5) * 0.9
      fx += Math.cos(a)
      fy += Math.sin(a)
      const ix = Math.floor(fx)
      const iy = Math.floor(fy)
      if (ix < 0 || iy < 0 || ix > 15 || iy > 15) break
      px.push([ix, iy])
      // a branch now and then, starting a little later
      if (k > 1 && rnd() < 0.16 && paths.length < 22) walk(ix, iy, a + (rnd() < 0.5 ? 1 : -1) * (0.6 + rnd() * 0.6), 2 + Math.floor(rnd() * 5), from + 2 + Math.floor(rnd() * 3))
    }
    paths.push({ px, from })
  }
  const cx = 7 + Math.floor(rnd() * 2)
  const cy = 7 + Math.floor(rnd() * 2)
  const arms = 5
  for (let i = 0; i < arms; i++) walk(cx, cy, (i / arms) * Math.PI * 2 + rnd() * 0.8, 6 + Math.floor(rnd() * 5), i % 2)
  for (let stage = 0; stage < STAGES; stage++) {
    const y0 = stage * 16
    const on = new Uint8Array(256)
    for (const p of paths) {
      // how far along this path has cracked by this stage
      const grown = (stage - p.from + 1) / (STAGES - p.from)
      const n = Math.ceil(Math.max(0, Math.min(1, grown)) * p.px.length)
      for (let k = 0; k < n; k++) on[p.px[k][1] * 16 + p.px[k][0]] = 1
    }
    on[cy * 16 + cx] = 1
    for (let i = 0; i < 256; i++) {
      if (!on[i]) continue
      const x = i & 15
      const y = i >> 4
      // the light edge below / right of the crack (where no crack is)
      g.fillStyle = 'rgba(255,255,255,0.16)'
      if (x < 15 && !on[i + 1]) g.fillRect(x + 1, y0 + y, 1, 1)
      if (y < 15 && !on[i + 16]) g.fillRect(x, y0 + y + 1, 1, 1)
    }
    g.fillStyle = 'rgba(16,13,10,0.72)'
    for (let i = 0; i < 256; i++) if (on[i]) g.fillRect(i & 15, y0 + (i >> 4), 1, 1)
  }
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
        opacity: 0.8,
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
  private pulseAt = -1e9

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

  /** a dig: the cracks swell a little and settle */
  pulse() {
    this.pulseAt = performance.now()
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
    const since = (performance.now() - this.pulseAt) / 1000
    const k = since < PULSE_TIME ? 1 + PULSE * Math.sin((since / PULSE_TIME) * Math.PI) : 1
    const b = this.bounds
    this.crack.scale.set((b[3] - b[0] + 0.004) * k, (b[4] - b[1] + 0.004) * k, (b[5] - b[2] + 0.004) * k)
    this.crack.updateMatrix()
  }
}
