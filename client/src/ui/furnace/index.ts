import Inventory, { HOTBAR_SIZE, INVENTORY_SIZE, clickSlot } from '../../inventory'
import { renderSlot } from '../hotbar'
import GameWorld from '../../world'
import { COOK_TIME, type FurnaceSlot } from '../../../../server/src/sim/furnace.ts'

/**
 * Furnace screen. Furnace slots live in the session (server in multiplayer),
 * so every furnace click is a request that returns the new cursor stack;
 * inventory slots behave exactly like the inventory screen.
 */
export default class FurnaceScreen {
  constructor(inventory: Inventory, world: GameWorld) {
    this.inventory = inventory
    this.world = world
    this.root.className = 'inv-screen furnace-screen hidden'
    this.root.innerHTML = `
      <div class="inv-title">Furnace</div>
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
      if (e.shiftKey) void this.insertFromInventory(index)
      else clickSlot(this.inventory, this.inventory.slots, index, e.button === 2)
    })
    this.slotEls[index] = el
    return el
  }

  private async clickFurnace(slot: FurnaceSlot, right: boolean, shift: boolean) {
    if (this.pending) return
    const inv = this.inventory
    this.pending = true
    if (shift) {
      const got = await this.world.furnace(this.key, 'take', slot, null)
      if (got) {
        const left = inv.add(got.id, got.count)
        if (left > 0) inv.cursor = { id: got.id, count: left }
      }
    } else {
      const sent = inv.cursor
      inv.cursor = null
      inv.changed()
      inv.cursor = await this.world.furnace(this.key, right ? 'right' : 'click', slot, sent ? { id: sent.id, count: sent.count } : null)
    }
    this.pending = false
    inv.changed()
  }

  private async insertFromInventory(index: number) {
    const inv = this.inventory
    const s = inv.slots[index]
    if (!s) return
    this.pending = true
    inv.slots[index] = null
    inv.changed()
    const left = await this.world.furnace(this.key, 'insert', null, { id: s.id, count: s.count })
    if (left) {
      if (!inv.slots[index]) inv.slots[index] = { id: left.id, count: left.count, damage: s.damage }
      else inv.add(left.id, left.count)
    }
    this.pending = false
    inv.changed()
  }

  open(x: number, y: number, z: number) {
    this.key = `${x},${y},${z}`
    this.isOpen = true
    this.root.classList.remove('hidden')
    this.render()
  }

  close() {
    if (!this.isOpen) return
    this.isOpen = false
    this.inventory.returnCursor()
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
    const cook = f ? Math.max(0, Math.min(1, f.cook / COOK_TIME)) : 0
    this.flame.style.height = `${burn * 100}%`
    this.arrow.style.width = `${cook * 100}%`
    for (let i = 0; i < INVENTORY_SIZE; i++) renderSlot(this.slotEls[i], this.inventory.slots[i])
    renderSlot(this.cursorEl, this.inventory.cursor)
    this.cursorEl.classList.toggle('hidden', !this.inventory.cursor)
  }
}
