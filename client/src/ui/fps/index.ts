import * as THREE from 'three'
import { quality } from '../../bloxity/quality'

/**
 * Display current FPS (and draw calls / triangles in dev builds).
 * Hidden unless Boxity's show_fps setting is on; always feeds the quality
 * store so it can drop a preset on sustained low frame rates.
 */
export default class FPS {
  constructor(renderer?: THREE.WebGLRenderer) {
    this.renderer = renderer ?? null
    this.fps.className = 'fps hidden'
    this.fps.innerHTML = `FPS: 60`

    document.body.appendChild(this.fps)
  }

  renderer: THREE.WebGLRenderer | null
  gap = performance.now()
  fps = document.createElement('div')
  count = 0
  visible = false

  setVisible(v: boolean) {
    this.visible = v
    this.fps.classList.toggle('hidden', !v)
  }

  update = () => {
    this.count++
    const now = performance.now()
    if (now - this.gap > 1000) {
      quality.reportFps(this.count, now)
      if (this.visible) {
        const info = this.renderer?.info.render
        this.fps.innerHTML = info
          ? `FPS: ${this.count} | calls ${info.calls} | tris ${info.triangles} | ${quality.get().name}`
          : `FPS: ${this.count}`
      }
      this.gap = now
      this.count = 0
    }
  }
}
