import * as THREE from 'three'

/** beyond this many blocks the words over the block are not shown (they fade from FADE_FROM) */
const SHOW_WITHIN = 40
const FADE_FROM = 28

/**
 * One Block: words floating over the island's block (the phase's name and what it brings as it begins,
 * a chest's rarity, how near the next phase is; while a monster waits in the next block, a red warning
 * that stays until it comes). One DOM element moved over the block each frame it shows (no allocation:
 * one vector reused); nothing runs while it is hidden.
 */
export default class IsleHolo {
  readonly el = document.createElement('div')
  private readonly title: HTMLElement
  private readonly line: HTMLElement
  private readonly v = new THREE.Vector3()
  /** the block's cell (null: no island) */
  private at: { x: number; y: number; z: number } | null = null
  /** the words show until (performance.now(); 0: not shown) */
  private until = 0
  /** the warning: the monster's name ('' none) */
  private warnName = ''
  private shown = false
  private lastX = -1
  private lastY = -1
  private lastS = -1
  private lastO = -1
  /** the viewport size, read on resize only (as the waypoint labels do): read each frame after the HUD's
   *  writes, it made the browser lay the page out again every frame the words showed */
  private w = window.innerWidth
  private h = window.innerHeight

  constructor() {
    this.el.className = 'ob-holo'
    this.el.innerHTML = '<b></b><span></span>'
    this.title = this.el.firstElementChild as HTMLElement
    this.line = this.el.lastElementChild as HTMLElement
    this.el.style.display = 'none'
    document.body.appendChild(this.el)
    window.addEventListener('resize', () => {
      this.w = window.innerWidth
      this.h = window.innerHeight
    })
  }

  /** the island's block (null: no island: nothing shows) */
  place(at: { x: number; y: number; z: number } | null) {
    this.at = at
    if (!at) {
      this.until = 0
      this.warnName = ''
    }
  }

  /** words over the block for `ms` (a warning shows over them until it is gone) */
  say(title: string, line: string, color: string, ms: number) {
    this.until = performance.now() + ms
    if (!this.warnName) this.fill(title, line, color, false)
    this.saved = [title, line, color]
  }
  private saved: [string, string, string] | null = null

  /** a monster in the next block (its name), or none ('') */
  warn(name: string) {
    if (name === this.warnName) return
    this.warnName = name
    if (name) this.fill('⚠ Monster inside!', `A ${name} comes with the next block`, '#ff5a4a', true)
    else if (this.saved && performance.now() < this.until) this.fill(...this.saved, false)
  }

  private fill(title: string, line: string, color: string, warn: boolean) {
    this.title.textContent = title
    this.line.textContent = line
    this.el.style.setProperty('--holo-c', color)
    this.el.classList.toggle('warn', warn)
  }

  /**
   * each frame: over the block, smaller and fainter further off; hidden behind the eye, far away or when
   * nothing is to be said. quiet: the big banner is up (it says the same): only a warning shows
   */
  update(camera: THREE.Camera, now: number, active: boolean, quiet = false) {
    const at = this.at
    const live = active && !!at && (this.warnName !== '' || (!quiet && now < this.until))
    if (!live || !at) return this.hide()
    const dx = at.x + 0.5 - camera.position.x
    const dz = at.z + 0.5 - camera.position.z
    const dist = Math.sqrt(dx * dx + dz * dz + (at.y + 2 - camera.position.y) ** 2)
    if (dist > SHOW_WITHIN) return this.hide()
    // the block itself in view (else nothing shows)
    const c = this.v.set(at.x + 0.5, at.y + 0.5, at.z + 0.5).project(camera)
    if (c.z > 1 || c.z < -1 || Math.abs(c.x) > 1.15 || Math.abs(c.y) > 1.15) return this.hide()
    // the words just over it; close by, looking down at the block, that may be above the view: they stay in sight
    const v = this.v.set(at.x + 0.5, at.y + 1.45, at.z + 0.5).project(camera)
    const s = Math.round(100 * Math.max(0.55, Math.min(1, 7 / Math.max(1, dist)) ** 0.5)) / 100
    const x = Math.round((v.x * 0.5 + 0.5) * this.w)
    const y = Math.round(Math.max(v.z > 1 ? 0 : (-v.y * 0.5 + 0.5) * this.h, 56 * s + 10))
    const o = Math.round(100 * (dist < FADE_FROM ? 1 : Math.max(0, 1 - (dist - FADE_FROM) / (SHOW_WITHIN - FADE_FROM)))) / 100
    if (!this.shown) {
      this.el.style.display = ''
      this.shown = true
    }
    if (x !== this.lastX || y !== this.lastY || s !== this.lastS) {
      this.el.style.transform = `translate(${x}px, ${y}px) translate(-50%, -100%) scale(${s})`
      this.lastX = x
      this.lastY = y
      this.lastS = s
    }
    if (o !== this.lastO) {
      this.el.style.opacity = String(o)
      this.lastO = o
    }
  }

  private hide() {
    if (!this.shown) return
    this.el.style.display = 'none'
    this.shown = false
    this.lastX = this.lastY = this.lastS = this.lastO = -1
  }
}
