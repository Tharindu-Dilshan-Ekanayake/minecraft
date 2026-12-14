/**
 * The screen between choosing a world and playing in it. Before it, the player stood in an empty sky
 * while the land came in round them chunk by chunk; now this covers the wait until the land round the
 * player is drawn (VoxelTerrain.landAround: made, meshed and in its region's meshes), then fades out.
 *
 * The boot screen's look (index.html): the evening sky, the turning block, the green bar, with the
 * world's name over it and a tip at the bottom. It also covers a long jump (a respawn far away, an
 * Ember Gate, another island) when the land there is not drawn yet. Meanwhile the player waits on
 * their block (Control.held) and region uploads are not held back (VoxelTerrain.loading).
 */
import type Control from '../control'
import type VoxelTerrain from '../voxel'

/** the chunks drawn round the player before the screen goes: out to this many (or the view distance) */
const NEAR = 3
/**
 * a long jump brings the screen up only when the land right round where it lands (out to this many
 * chunks) is not drawn: a jump within the land in view never flashes it (its edge comes in as on a walk)
 */
const JUMP_NEAR = 1.5
/** frames drawn with that land in before the screen fades (its buffers go up on the first) */
const SETTLE_FRAMES = 2
/** at most this long (ms) once the world is in: land that never comes still lets the player in (the pause menu works) */
const MAX_MS = 15000
/** up this long (ms) and the world never came (a failed start): away */
const NEVER_MS = 30000
/** the fade out (ms; style.css .enter-screen) */
const FADE_MS = 350

const TIPS = [
  'Tip: torches keep monsters from spawning near you',
  'Tip: sneak at an edge and you will not fall off',
  'Tip: sleep in a bed to skip the night and set your respawn point',
  'Tip: an Ember Gate leads to the Cinderlands',
  'Tip: jade buys almost anything in a village',
  'Tip: a townsperson takes the work of a workstation near them',
  'Tip: a thunderstorm is dark enough for monsters, even by day',
  "Tip: beware the banner on a marauder's back",
  'Tip: a gilded apple and a splash of Frailty can cure a hollow townsperson',
  'Tip: Thirsty Moss drinks up water you poured, but never the sea',
  'Tip: come back each day: the daily gift grows with your streak',
  'Tip: a Sky Gate (obsidian, feathers, a diamond) leads to the Skylands',
  'Tip: a full set of skymond armour lets you glide and fall softly',
  'Tip: a full set of cinderinum armour shrugs off fire and lava',
  'Tip: bare dirt in the sun turns green, faster beside grass'
]

export default class EnterScreen {
  constructor(terrain: VoxelTerrain, control: Control) {
    this.terrain = terrain
    this.control = control
    const el = document.createElement('div')
    el.className = 'enter-screen hidden'
    el.setAttribute('aria-live', 'polite')
    el.innerHTML =
      '<div class="es-stars"></div><div class="es-hills"></div>' +
      '<div class="es-scene"><div class="es-cube"><i class="t"></i><i class="s f"></i><i class="s b"></i><i class="s l"></i><i class="s r"></i></div></div>' +
      '<div class="es-title"></div>' +
      '<div class="es-bar"><div></div></div>' +
      '<div class="es-info"><span class="es-step"></span><span class="es-pct"></span></div>' +
      '<div class="es-tip"></div>'
    document.body.appendChild(el)
    this.el = el
    this.titleEl = el.querySelector('.es-title') as HTMLElement
    this.barEl = el.querySelector('.es-bar > div') as HTMLElement
    this.stepEl = el.querySelector('.es-step') as HTMLElement
    this.pctEl = el.querySelector('.es-pct') as HTMLElement
    this.tipEl = el.querySelector('.es-tip') as HTMLElement
  }

  private terrain: VoxelTerrain
  private control: Control
  private el: HTMLElement
  private titleEl: HTMLElement
  private barEl: HTMLElement
  private stepEl: HTMLElement
  private pctEl: HTMLElement
  private tipEl: HTMLElement
  /** up (fading out included) */
  open = false
  private fading = false
  /** the world is in and the player placed (until then nothing round them counts: start) */
  private started = false
  private shownAt = 0
  private openAt = 0
  /** the bar's shown part (0..1): eases to the real one, never back */
  private shown = 0
  private pctShown = -1
  private stepShown = ''
  private readyFrames = 0
  private goneTimer: ReturnType<typeof setTimeout> | 0 = 0
  /** called as it starts to fade (the player can move) */
  onDone: (() => void) | null = null

  private near() {
    return Math.min(NEAR, this.terrain.radius)
  }

  /**
   * Up at once, the bar empty (title: the world's name): as a world is chosen, before the heavy part of
   * starting it (so the screen shows at the tap, not after it). Already up: the same tip stays.
   */
  show(title: string) {
    if (this.goneTimer) clearTimeout(this.goneTimer)
    this.goneTimer = 0
    const again = this.open && !this.fading
    this.open = true
    this.fading = false
    this.started = false
    this.shownAt = performance.now()
    this.shown = 0
    this.pctShown = -1
    this.stepShown = ''
    this.readyFrames = 0
    this.titleEl.textContent = title
    this.titleEl.classList.toggle('hidden', !title)
    if (!again) this.tipEl.textContent = TIPS[Math.floor(Math.random() * TIPS.length)]
    this.paint(0, 'Shaping the land')
    this.el.classList.remove('hidden', 'gone')
    this.control.held = true
    this.terrain.loading = true
  }

  /** a step of its own on the bar's line while the world is not started yet (its copy got from the account) */
  step(text: string) {
    if (this.open && !this.started && !this.fading) this.paint(this.shown, text)
  }

  /** the world is in and the player placed: from now the land round them counts */
  start() {
    if (!this.open || this.fading) return
    this.started = true
    this.openAt = performance.now()
    this.readyFrames = 0
  }

  /** a long jump to (x, z): up only if the land right there is not drawn yet */
  showIfNeeded(x: number, z: number) {
    if (this.open) return
    const s = this.terrain.landAround(x, z, Math.min(JUMP_NEAR, this.near()))
    if (s.near >= s.nearAll) return
    this.show('')
    this.start()
  }

  /** each frame, after the render: the bar, and away once the land round the player is drawn */
  update() {
    if (!this.open || this.fading) return
    if (!this.started) {
      if (performance.now() - this.shownAt > NEVER_MS) this.hide()
      return
    }
    const b = this.control.body
    const s = this.terrain.landAround(b.x, b.z, this.near())
    // drawing is most of the wait (made: the chunks the near ones are meshed from)
    const real = s.nearAll ? 0.35 * (s.made / s.madeAll) + 0.65 * (s.near / s.nearAll) : 1
    this.shown = Math.max(this.shown, this.shown + (real - this.shown) * 0.3)
    // in, and the player on their block (a paused single player world settles when it goes on)
    const ready = s.near >= s.nearAll && (!this.control.landWait || this.control.paused)
    this.readyFrames = ready ? this.readyFrames + 1 : 0
    if (this.readyFrames > SETTLE_FRAMES || performance.now() - this.openAt > MAX_MS) {
      this.finish()
      return
    }
    this.paint(this.shown, s.near ? 'Building around you' : 'Shaping the land')
  }

  /** the bar, percent and step (the page only when they change) */
  private paint(part: number, step: string) {
    const pct = Math.floor(part * 100)
    if (pct !== this.pctShown) {
      this.pctShown = pct
      this.barEl.style.width = `${pct}%`
      this.pctEl.textContent = `${pct}%`
    }
    if (step !== this.stepShown) {
      this.stepShown = step
      this.stepEl.textContent = step
    }
  }

  /** the land is in: full bar, the player goes free, the screen fades */
  private finish() {
    this.fading = true
    this.paint(1, 'Ready!')
    performance.clearMarks('mb:shown')
    performance.mark('mb:shown')
    this.control.held = false
    this.terrain.loading = false
    this.el.classList.add('gone')
    this.goneTimer = setTimeout(() => {
      this.goneTimer = 0
      this.open = this.fading = false
      this.el.classList.add('hidden')
    }, FADE_MS)
    this.onDone?.()
  }

  /** away at once (back to the title) */
  hide() {
    if (this.goneTimer) clearTimeout(this.goneTimer)
    this.goneTimer = 0
    if (this.open) {
      this.control.held = false
      this.terrain.loading = false
    }
    this.open = this.fading = false
    this.el.classList.add('hidden', 'gone')
  }
}
