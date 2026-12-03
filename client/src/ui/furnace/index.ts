import Inventory, { HOTBAR_SIZE, INVENTORY_SIZE } from '../../inventory'
import { renderSlot } from '../hotbar'
import GameWorld from '../../world'
import { smeltSeconds, type FurnaceSlot } from '../../../../server/src/sim/furnace.ts'
import { furnaceKindOf } from '../../../../server/src/sim/blocks.ts'

const TITLES = { furnace: 'Furnace', smoker: 'Smoker', blast: 'Blast Furnace', campfire: 'Campfire' }

/**
 * Furnace screen. Furnace slots live in the session (the server in
 * multiplayer): furnace clicks are requests applied to our cursor /
 * inventory there; inventory slots behave exactly like the inventory screen.
 */
export default class FurnaceScreen {
  constructor(inventory: Inventory, world: GameWorld) {
    this.inventory = inventory
    this.world = world
    this.root.className = 'inv-screen furnace-screen hidden'
    this.root.innerHTML = `
      <div class="inv-title furnace-title">Furnace</div>
      <div class="furnace-row">
        <div class="furnace-col">
          <div class="item" data-slot="input"></div>
          <div class="flame"><div class="flame-fill"></div></div>
          <div class="item" data-slot="fuel"></div>
        </div>
        <div class="furnace-arrow"><div class="furnace-arrow-fill"></div></div>
        <div class="item result" data-slot="output"></div>
      </div>
      <div class="inv-title">Inventory</div>
      <div class="inv-grid main-grid"></div>
      <div class="inv-grid hotbar-grid"></div>`
    document.body.appendChild(this.root)
    this.cursorEl.className = 'item cursor-stack hidden'
    document.body.appendChild(this.cursorEl)

    for (const slot of ['input', 'fuel', 'output'] as FurnaceSlot[]) {
      const el = this.root.querySelector(`[data-slot="${slot}"]`) as HTMLElement
      this.furnaceEls[slot] = el
      el.addEventListener('mousedown', e => {
        e.preventDefault()
        void this.clickFurnace(slot, e.button === 2, e.shiftKey)
      })
    }
    const main = this.root.querySelector('.main-grid') as HTMLElement
    const hotbar = this.root.querySelector('.hotbar-grid') as HTMLElement
    for (let i = HOTBAR_SIZE; i < INVENTORY_SIZE; i++) main.appendChild(this.slotEl(i))
    for (let i = 0; i < HOTBAR_SIZE; i++) hotbar.appendChild(this.slotEl(i))
    this.flame = this.root.querySelector('.flame-fill') as HTMLElement
    this.arrow = this.root.querySelector('.furnace-arrow-fill') as HTMLElement

    document.addEventListener('mousemove', e => {
      if (!this.isOpen) return
      this.cursorEl.style.left = `${e.clientX}px`
      this.cursorEl.style.top = `${e.clientY}px`
    })
    inventory.onChange(() => this.render())
  }

  inventory: Inventory
  world: GameWorld
  root = document.createElement('div')
  cursorEl = document.createElement('div')
  furnaceEls: Partial<Record<FurnaceSlot, HTMLElement>> = {}
  slotEls: HTMLElement[] = []
  flame: HTMLElement
  arrow: HTMLElement
  key = ''
  isOpen = false
  /** a furnace request is in flight: the cursor stack is with the server */
  pending = false
  onClose: (() => void) | null = null

  private slotEl(index: number) {
    const el = document.createElement('div')
    el.className = 'item'
    el.addEventListener('mousedown', e => {
      e.preventDefault()
      if (this.pending) return
      if (e.shiftKey) void this.request('insert', null, index)
      else this.world.invOp({ op: 'click', space: 'inv', i: index, right: e.button === 2 })
    })
    this.slotEls[index] = el
    return el
  }

  private clickFurnace(slot: FurnaceSlot, right: boolean, shift: boolean) {
    return this.request(shift ? 'take' : right ? 'right' : 'click', slot, -1)
  }

  /** one furnace action at a time (multiplayer: waits for the server) */
  private async request(op: 'click' | 'right' | 'insert' | 'take', slot: FurnaceSlot | null, invIndex: number) {
    if (this.pending) return
    this.pending = true
    await this.world.furnace(this.key, op, slot, invIndex)
    this.pending = false
    this.render()
  }

  open(x: number, y: number, z: number) {
    this.key = `${x},${y},${z}`
    // a smoker or blast furnace works the same, just on fewer things, faster
    const title = this.root.querySelector('.furnace-title')
    if (title) title.textContent = TITLES[furnaceKindOf(this.world.terrain.getBlock(x, y, z)) ?? 'furnace']
    this.isOpen = true
    this.root.classList.remove('hidden')
    this.render()
  }

  close() {
    if (!this.isOpen) return
    this.isOpen = false
    // the cursor stack goes back into the inventory
    this.world.invOp({ op: 'close' })
    this.root.classList.add('hidden')
    this.cursorEl.classList.add('hidden')
    this.onClose?.()
  }

  /** called every frame while open (progress bars move) */
  update() {
    if (this.isOpen) this.render()
  }

  render() {
    if (!this.isOpen) return
    const f = this.world.getFurnace(this.key)
    renderSlot(this.furnaceEls.input!, f?.input ?? null)
    renderSlot(this.furnaceEls.fuel!, f?.fuel ?? null)
    renderSlot(this.furnaceEls.output!, f?.output ?? null)
    const burn = f && f.burnMax > 0 ? Math.max(0, Math.min(1, f.burn / f.burnMax)) : 0
    const cook = f && f.input ? Math.max(0, Math.min(1, f.cook / smeltSeconds(f.input.id))) : 0
    this.flame.style.height = `${burn * 100}%`
    this.arrow.style.width = `${cook * 100}%`
    for (let i = 0; i < INVENTORY_SIZE; i++) renderSlot(this.slotEls[i], this.inventory.slots[i])
    renderSlot(this.cursorEl, this.inventory.cursor)
    this.cursorEl.classList.toggle('hidden', !this.inventory.cursor)
  }
}
