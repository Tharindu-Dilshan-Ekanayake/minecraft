import type GameWorld from '../../world'
import { isMobile } from '../../utils'
import { keyName, keybinds } from '../../keybinds'

/** frames between looks for a trader near (60 fps: five times a second) */
const CHECK_FRAMES = 12

/**
 * The Trade button: shown while a trader is near enough to trade with (One Block's Skyfarer, the
 * peddler, a townsperson with work; world.nearestTrader). Touch screens: a pill by the action buttons
 * (inside the touch controls, so it hides with them); a mouse: a hint under the crosshair with the
 * Trade key (R by default; Options > Key Binds). A tap, a click or the key trades with the nearest one,
 * as a right-click on them does. The DOM changes only when it shows, hides or moves.
 */
export default class TradePrompt {
  private world: GameWorld
  private root = document.createElement('button')
  private keyEl: HTMLElement
  private near: string | null = null
  private timer = 0
  private shown = false

  constructor(world: GameWorld) {
    this.world = world
    this.root.type = 'button'
    this.root.className = 'trade-prompt hidden'
    this.root.setAttribute('aria-label', 'Trade')
    this.root.innerHTML = `
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4h10l4 5-9 11L3 9z" /><path d="M3 9h18M12 20L8.5 9 11 4M12 20l3.5-11L13 4" /></svg>
      <span class="tp-label">Trade</span><kbd class="tp-key"></kbd>`
    this.keyEl = this.root.querySelector('.tp-key') as HTMLElement
    // pointerdown: a tap answers at once and never turns the camera (as the touch buttons do)
    this.root.addEventListener('pointerdown', e => {
      e.stopPropagation()
      e.preventDefault()
      this.press()
    })
    this.root.addEventListener('contextmenu', e => e.preventDefault())
    document.body.appendChild(this.root)
  }

  /** the Trade key, a tap or a click: trade with the nearest trader; false: none near */
  press() {
    const id = this.world.nearestTrader()
    this.near = id
    return !!id && this.world.tradeWith(id)
  }

  /** every frame; free: playing, alive, no screen or menu open */
  update(free: boolean) {
    if (!free) {
      // looks again at once when the screen closes
      this.timer = 0
      this.near = null
      if (this.shown) this.show(false)
      return
    }
    if (--this.timer > 0) return
    this.timer = CHECK_FRAMES
    this.near = this.world.nearestTrader()
    if (!!this.near !== this.shown) this.show(!this.shown)
  }

  private show(on: boolean) {
    this.shown = on
    if (on) {
      // phones: by the action buttons (the touch controls are made on the first play, and a touch
      // screen laptop can switch modes); a mouse: under the crosshair
      const pad = isMobile ? document.querySelector('.touch-ui .tc-right') : null
      const parent = pad ?? document.body
      if (this.root.parentElement !== parent) parent.appendChild(this.root)
      this.root.classList.toggle('tc-btn', !!pad)
      const code = isMobile ? '' : keybinds.get('trade')
      this.keyEl.textContent = code ? keyName(code) : ''
      this.keyEl.classList.toggle('hidden', !code)
    }
    this.root.classList.toggle('hidden', !on)
  }
}
