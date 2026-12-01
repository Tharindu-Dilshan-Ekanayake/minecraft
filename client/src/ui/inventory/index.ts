import Inventory, { HOTBAR_SIZE, INVENTORY_SIZE, clickSlot, type Slots } from '../../inventory'
import { consumeGrid, matchRecipe } from '../../crafting'
import { getItem } from '../../items'
import { renderSlot } from '../hotbar'

/**
 * Inventory screen (E) with a 2x2 crafting grid, or the crafting table
 * screen with 3x3. Java mouse rules: left = whole stack, right = one / half,
 * shift-click = quick move, click the result to craft (shift = craft all).
 */
export default class InventoryScreen {
  constructor(inventory: Inventory) {
    this.inventory = inventory
    this.root.className = 'inv-screen hidden'
    this.root.innerHTML = `
      <div class="inv-title" id="inv-title">Crafting</div>
      <div class="inv-craft">
        <div class="inv-grid craft-grid" id="craft-grid"></div>
        <div class="inv-arrow">➡</div>
        <div class="item result" id="craft-result"></div>
      </div>
      <div class="inv-title">Inventory</div>
      <div class="inv-grid main-grid" id="main-grid"></div>
      <div class="inv-grid hotbar-grid" id="hotbar-grid"></div>`
    document.body.appendChild(this.root)
    this.cursorEl.className = 'item cursor-stack hidden'
    document.body.appendChild(this.cursorEl)

    this.craftGrid = this.root.querySelector('#craft-grid') as HTMLElement
    this.mainGrid = this.root.querySelector('#main-grid') as HTMLElement
    this.hotbarGrid = this.root.querySelector('#hotbar-grid') as HTMLElement
    this.result = this.root.querySelector('#craft-result') as HTMLElement
    this.title = this.root.querySelector('#inv-title') as HTMLElement

    for (let i = HOTBAR_SIZE; i < INVENTORY_SIZE; i++) this.mainGrid.appendChild(this.slotEl(inventory.slots, i))
    for (let i = 0; i < HOTBAR_SIZE; i++) this.hotbarGrid.appendChild(this.slotEl(inventory.slots, i))

    this.result.addEventListener('mousedown', e => {
      e.preventDefault()
      this.craft(e.shiftKey)
    })

    document.addEventListener('mousemove', e => {
      if (!this.isOpen) return
      this.cursorEl.style.left = `${e.clientX}px`
      this.cursorEl.style.top = `${e.clientY}px`
    })

    inventory.onChange(this.render)
  }

  inventory: Inventory
  root = document.createElement('div')
  cursorEl = document.createElement('div')
  craftGrid: HTMLElement
  mainGrid: HTMLElement
  hotbarGrid: HTMLElement
  result: HTMLElement
  title: HTMLElement
  size: 2 | 3 = 2
  isOpen = false
  private slotEls: HTMLElement[] = []
  private craftEls: HTMLElement[] = []
  onClose: (() => void) | null = null

  private slotEl(slots: Slots, index: number) {
    const el = document.createElement('div')
    el.className = 'item'
    el.addEventListener('mousedown', e => {
      e.preventDefault()
      if (e.shiftKey && slots === this.inventory.slots) this.quickMove(index)
      else if (e.shiftKey) this.quickMoveFromGrid(index)
      else clickSlot(this.inventory, slots, index, e.button === 2)
    })
    if (slots === this.inventory.slots) this.slotEls[index] = el
    return el
  }

  /** shift-click: hotbar <-> main inventory */
  private quickMove(index: number) {
    const inv = this.inventory
    const s = inv.slots[index]
    if (!s) return
    const def = getItem(s.id)
    if (!def) return
    const [from, to] = index < HOTBAR_SIZE ? [HOTBAR_SIZE, INVENTORY_SIZE] : [0, HOTBAR_SIZE]
    for (let i = from; i < to && s.count > 0; i++) {
      const t = inv.slots[i]
      if (t && t.id === s.id && t.count < def.maxStack) {
        const n = Math.min(def.maxStack - t.count, s.count)
        t.count += n
        s.count -= n
      }
    }
    for (let i = from; i < to && s.count > 0; i++) {
      if (!inv.slots[i]) {
        inv.slots[i] = { ...s }
        s.count = 0
      }
    }
    if (s.count <= 0) inv.slots[index] = null
    inv.changed()
  }

  private quickMoveFromGrid(index: number) {
    const s = this.inventory.grid[index]
    if (!s) return
    const left = this.inventory.add(s.id, s.count)
    s.count = left
    if (left <= 0) this.inventory.grid[index] = null
    this.inventory.changed()
  }

  private craft(all: boolean) {
    const inv = this.inventory
    let made = 0
    for (;;) {
      const res = matchRecipe(inv.grid, this.size)
      if (!res) break
      const def = getItem(res.id)
      if (!def) break
      if (all) {
        if (inv.add(res.id, res.count) > 0) break
      } else {
        if (inv.cursor && (inv.cursor.id !== res.id || inv.cursor.count + res.count > def.maxStack)) break
        if (inv.cursor) inv.cursor.count += res.count
        else inv.cursor = { id: res.id, count: res.count }
      }
      consumeGrid(inv.grid)
      made++
      if (!all || made > 64) break
    }
    if (made) inv.changed()
  }

  open(size: 2 | 3) {
    this.size = size
    this.title.textContent = size === 3 ? 'Crafting Table' : 'Crafting'
    this.craftGrid.innerHTML = ''
    this.craftEls = []
    this.craftGrid.classList.toggle('three', size === 3)
    // the grid is always stored 3x3 row-major; the 2x2 uses its top-left cells
    for (let r = 0; r < size; r++)
      for (let c = 0; c < size; c++) {
        const i = r * 3 + c
        const el = this.slotEl(this.inventory.grid, i)
        this.craftEls[i] = el
        this.craftGrid.appendChild(el)
      }
    this.isOpen = true
    this.root.classList.remove('hidden')
    this.render()
  }

  close() {
    if (!this.isOpen) return
    this.isOpen = false
    this.inventory.returnGrid()
    this.inventory.returnCursor()
    this.root.classList.add('hidden')
    this.cursorEl.classList.add('hidden')
    this.onClose?.()
  }

  render = () => {
    if (!this.isOpen) return
    const inv = this.inventory
    for (let i = 0; i < INVENTORY_SIZE; i++) renderSlot(this.slotEls[i], inv.slots[i])
    for (let i = 0; i < 9; i++) if (this.craftEls[i]) renderSlot(this.craftEls[i], inv.grid[i])
    const res = matchRecipe(inv.grid, this.size)
    renderSlot(this.result, res ? { id: res.id, count: res.count } : null)
    renderSlot(this.cursorEl, inv.cursor)
    this.cursorEl.classList.toggle('hidden', !inv.cursor)
  }
}
