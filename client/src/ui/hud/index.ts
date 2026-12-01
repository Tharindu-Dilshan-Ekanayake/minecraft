import Survival from '../../survival'
import { boxity } from '../../bloxity'
import foodIcon from '../../static/textures/item/cooked_porkchop.png'

/**
 * Survival HUD: hearts and hunger above the hotbar, a red hurt flash, and
 * the death screen (centre of the screen; Boxity's banners sit at the edges).
 */
export default class Hud {
  constructor(survival: Survival) {
    this.survival = survival

    this.root.className = 'hud hidden'
    this.hearts.className = 'hearts'
    this.hunger.className = 'hunger'
    this.air.className = 'air hidden'
    for (let i = 0; i < 10; i++) {
      const b = document.createElement('span')
      b.className = 'bubble'
      this.air.appendChild(b)
    }
    for (let i = 0; i < 10; i++) {
      const h = document.createElement('span')
      h.className = 'heart'
      h.textContent = '♥'
      this.hearts.appendChild(h)
      const f = document.createElement('img')
      f.className = 'food'
      f.src = foodIcon
      f.alt = ''
      this.hunger.appendChild(f)
    }
    const right = document.createElement('div')
    right.className = 'hud-right'
    right.append(this.air, this.hunger)
    this.root.append(this.hearts, right)
    document.body.appendChild(this.root)

    this.flash.className = 'hurt-flash'
    document.body.appendChild(this.flash)

    this.death.className = 'death hidden'
    this.death.innerHTML = `
      <h2>You died!</h2>
      <button id="respawn" class="button" disabled>Respawn</button>
      <button id="death-menu" class="button">Title Screen</button>`
    document.body.appendChild(this.death)
    this.respawnButton = this.death.querySelector('#respawn') as HTMLButtonElement
    this.death.querySelector('#death-menu')?.addEventListener('click', () => {
      this.hideDeath()
      this.onTitle?.()
    })
    this.respawnButton.addEventListener('click', () => this.tryRespawn())

    survival.onChange(this.render)
    survival.onHurt = () => {
      this.flash.classList.add('show')
      setTimeout(() => this.flash.classList.remove('show'), 250)
    }
    this.render()
  }

  survival: Survival
  root = document.createElement('div')
  hearts = document.createElement('div')
  hunger = document.createElement('div')
  air = document.createElement('div')
  private airShown = -1
  flash = document.createElement('div')
  death = document.createElement('div')
  respawnButton: HTMLButtonElement
  onRespawn: (() => void) | null = null
  onTitle: (() => void) | null = null
  private deathHandle: ReturnType<LegionSDK['deathScreen']['show']> | null = null
  private unsubCountdown: (() => void) | null = null

  setVisible(v: boolean) {
    this.root.classList.toggle('hidden', !v)
  }

  /** breath bubbles (0..1), shown only while not full; drawn right to left like Java */
  setAir(fraction: number) {
    const n = Math.max(0, Math.min(10, Math.ceil(fraction * 10)))
    const shown = fraction >= 1 ? -1 : n
    if (shown === this.airShown) return
    this.airShown = shown
    this.air.classList.toggle('hidden', shown < 0)
    const bubbles = this.air.children
    for (let i = 0; i < 10; i++) bubbles[i].classList.toggle('popped', 9 - i >= n)
  }

  render = () => {
    const h = this.survival.health
    const hearts = this.hearts.children
    for (let i = 0; i < 10; i++) {
      const v = h - i * 2
      hearts[i].className = `heart ${v >= 2 ? 'full' : v >= 1 ? 'half' : 'empty'}`
    }
    const food = this.survival.hunger
    const foods = this.hunger.children
    for (let i = 0; i < 10; i++) {
      // drawn right to left like Java
      const v = food - (9 - i) * 2
      foods[i].className = `food ${v >= 2 ? 'full' : v >= 1 ? 'half' : 'empty'}`
    }
    this.hearts.classList.toggle('low', h <= 4 && h > 0)
  }

  /**
   * Local player died. Boxity may show ads around the game and the Respawn
   * button waits for its countdown; outside Boxity the countdown is 0.
   */
  showDeath() {
    this.death.classList.remove('hidden')
    this.respawnButton.disabled = true
    this.respawnButton.textContent = 'Respawn'
    this.unsubCountdown?.()
    const sdk = boxity.sdk
    if (sdk) {
      this.deathHandle = sdk.deathScreen.show()
      this.unsubCountdown = this.deathHandle.onCountdown(n => {
        this.respawnButton.disabled = n > 0
        this.respawnButton.textContent = n > 0 ? `Respawn in ${n}` : 'Respawn'
      })
    } else {
      this.deathHandle = null
      this.respawnButton.disabled = false
    }
  }

  private tryRespawn() {
    if (this.deathHandle) {
      if (!this.deathHandle.respawn()) return
    }
    this.death.classList.add('hidden')
    this.unsubCountdown?.()
    this.unsubCountdown = null
    this.deathHandle = null
    this.onRespawn?.()
  }

  /** Leaving to a menu while dead: hide instead of respawning. */
  hideDeath() {
    this.death.classList.add('hidden')
    this.unsubCountdown?.()
    this.unsubCountdown = null
    if (this.deathHandle) {
      boxity.sdk?.deathScreen.hide()
      this.deathHandle = null
    }
  }

  get deathOpen() {
    return !this.death.classList.contains('hidden')
  }
}
