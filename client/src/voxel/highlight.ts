/**
 * Block selection outline + mining crack overlay (2 draw calls at most).
 * The crack stages are drawn procedurally (the pack has no destroy textures).
 */
import * as THREE from 'three'

const STAGES = 10

const crackCanvas = () => {
  const c = document.createElement('canvas')
  c.width = 16
  c.height = 16 * STAGES
  const g = c.getContext('2d')!
  // deterministic crack lines that grow with each stage
  let s = 1234567
  const rnd = () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff
    return s / 0x7fffffff
  }
  const lines: [number, number, number, number][] = []
  for (let i = 0; i < 40; i++) {
    const x = Math.floor(rnd() * 16)
    const y = Math.floor(rnd() * 16)
    lines.push([x, y, Math.max(0, Math.min(15, x + Math.floor(rnd() * 5) - 2)), Math.max(0, Math.min(15, y + Math.floor(rnd() * 5) - 2))])
  }
  for (let stage = 0; stage < STAGES; stage++) {
    const n = Math.floor(((stage + 1) / STAGES) * lines.length)
    g.fillStyle = 'rgba(20,20,20,0.85)'
    for (let i = 0; i < n; i++) {
      const [x0, y0, x1, y1] = lines[i]
      const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1)
      for (let k = 0; k <= steps; k++) {
        const x = Math.round(x0 + ((x1 - x0) * k) / steps)
        const y = Math.round(y0 + ((y1 - y0) * k) / steps)
        g.fillRect(x, stage * 16 + y, 1, 1)
      }
    }
  }
  return c
}

export default class BlockHighlight {
  constructor(scene: THREE.Scene) {
    const box = new THREE.BoxGeometry(1.004, 1.004, 1.004)
    this.outline = new THREE.LineSegments(
      new THREE.EdgesGeometry(box),
      new THREE.LineBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.5 })
    )
    this.outline.visible = false
    scene.add(this.outline)

    const tex = new THREE.CanvasTexture(crackCanvas())
    tex.magFilter = THREE.NearestFilter
    tex.minFilter = THREE.NearestFilter
    tex.generateMipmaps = false
    tex.flipY = false
    tex.repeat.set(1, 1 / STAGES)
    this.crackTexture = tex
    this.crack = new THREE.Mesh(
      new THREE.BoxGeometry(1.006, 1.006, 1.006),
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
    scene.add(this.crack)
  }

  outline: THREE.LineSegments
  crack: THREE.Mesh
  crackTexture: THREE.CanvasTexture

  /** show the outline around block (x, y, z), or hide it */
  set(x: number, y: number, z: number, visible: boolean) {
    this.outline.visible = visible
    if (!visible) {
      this.crack.visible = false
      return
    }
    this.outline.position.set(x + 0.5, y + 0.5, z + 0.5)
    this.crack.position.copy(this.outline.position)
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
