import Inventory, { HOTBAR_SIZE, INVENTORY_SIZE, type InvOp, type Slots } from '../../inventory'
import { renderSlot } from '../hotbar'
import { hideTooltip } from '../tooltip'
import { ALEMBIC_SLOTS, BREW_SECONDS, CHARGES_PER_POWDER, alembicState, canBrew } from '../../../../server/src/sim/brewing.ts'

/**
 * The alembic (brewing stand, content phase 9): three bottles below, the reagent on top, wisp powder
 * for fuel at the side; bubbles rise while it brews (the world brews: the server in multiplayer).
 * Its slots are an open container's (the world's chest view), clicks go through the world.
 */
export default class AlembicScreen {
  constructor(inventory: Inventory, ops: (op: InvOp) => void, slots: () => Slots | null) {
    this.inventory = inventory
    this.ops = ops
    this.slots = slots
    this.root.className = 'inv-screen alembic-screen hidden'
    this.root.innerHTML = `
      <div class="inv-title">Alembic</div>
      <div class="al-stand">
        <div class="al-fuel"><div class="item al-slot" data-i="4" title="Wisp powder (fuel)"></div><div class="al-charge"><div></div></div></div>
        <div class="al-middle">
          <div class="item al-slot al-reagent" data-i="3" title="Reagent"></div>
          <div class="al-bubbles"><div></div></div>
          <div class="al-bottles">
            <div class="item al-slot al-bottle" data-i="0"></div>
            <div class="item al-slot al-bottle" data-i="1"></div>
            <div class="item al-slot al-bottle" data-i="2"></div>
          </div>
        </div>
      </div>
      <div class="al-hint"></div>
      <div class="inv-title">Inventory</div>
      <div class="inv-grid main-grid"></div>
      <div class="inv-grid hotbar-grid"></div>`
    document.body.appendChild(this.root)
    this.root.querySelectorAll<HTMLElement>('.al-slot').forEach(el => {
      const i = Number(el.dataset.i)
      this.boxEls[i] = el
      el.addEventListener('mousedown', e => {
        e.preventDefault()
        if (e.shiftKey) this.ops({ op: 'shift', space: 'chest', i })
        else this.ops({ op: 'click', space: 'chest', i, right: e.button === 2 })
      })
      el.addEventListener('contextmenu', e => e.preventDefault())
    })
    const main = this.root.querySelector('.main-grid') as HTMLElement
    const hotbar = this.root.querySelector('.hotbar-grid') as HTMLElement
    for (let i = HOTBAR_SIZE; i < INVENTORY_SIZE; i++) main.appendChild(this.invSlot(i))
    for (let i = 0; i < HOTBAR_SIZE; i++) hotbar.appendChild(this.invSlot(i))
    this.bubbles = this.root.querySelector('.al-bubbles > div') as HTMLElement
    this.charge = this.root.querySelector('.al-charge > div') as HTMLElement
    this.hint = this.root.querySelector('.al-hint') as HTMLElement
    inventory.onChange(this.render)
  }

  inventory: Inventory
  ops: (op: InvOp) => void
  slots: () => Slots | null
  root = document.createElement('div')
  isOpen = false
  onClose: (() => void) | null = null
  private boxEls: HTMLElement[] = []
  private invEls: HTMLElement[] = []
  private bubbles: HTMLElement
  private charge: HTMLElement
  private hint: HTMLElement

  private invSlot(i: number) {
    const el = document.createElement('div')
    el.className = 'item'
    el.addEventListener('mousedown', e => {
      e.preventDefault()
      if (e.shiftKey) this.ops({ op: 'shift', space: 'inv', i })
      else this.ops({ op: 'click', space: 'inv', i, right: e.button === 2 })
    })
    el.addEventListener('contextmenu', e => e.preventDefault())
    this.invEls[i] = el
    return el
  }

  show() {
    if (!this.slots()) return false
    this.isOpen = true
    this.root.classList.remove('hidden')
    this.render()
    return true
  }

  close() {
    if (!this.isOpen) return
    this.isOpen = false
    this.ops({ op: 'close' })
    this.root.classList.add('hidden')
    hideTooltip()
    this.onClose?.()
  }

  /** the slots changed (an update from the world arrives as an inventory change too) */
  render = () => {
    if (!this.isOpen) return
    const slots = this.slots()
    if (!slots) {
      this.isOpen = false
      this.root.classList.add('hidden')
      this.onClose?.()
      return
    }
    for (let i = 0; i < ALEMBIC_SLOTS; i++) renderSlot(this.boxEls[i], slots[i] ?? null)
    for (let i = 0; i < INVENTORY_SIZE; i++) renderSlot(this.invEls[i], this.inventory.slots[i])
    const st = alembicState(slots)
    const brewing = st.left > 0
    this.bubbles.style.height = `${brewing ? ((BREW_SECONDS - st.left) / BREW_SECONDS) * 100 : 0}%`
    this.root.classList.toggle('brewing', brewing)
    this.charge.style.width = `${(st.charge / CHARGES_PER_POWDER) * 100}%`
    this.hint.textContent = brewing
      ? 'Brewing...'
      : canBrew(slots)
        ? st.charge > 0 || slots[4]
          ? 'Starting...'
          : 'It needs wisp powder to burn'
        : 'Water bottles below, a reagent on top: firethorn first makes a murky draught, the start of every potion'
  }
}
