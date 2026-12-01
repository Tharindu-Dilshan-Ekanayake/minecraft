/**
 * Player inventory: 36 slots (0-8 = hotbar), a cursor stack while the
 * inventory screen is open, and a crafting grid. Pure data; the UI listens
 * for changes.
 */
import { getItem, type ItemStack } from '../items'

export const HOTBAR_SIZE = 9
export const INVENTORY_SIZE = 36

export type Slots = (ItemStack | null)[]

export default class Inventory {
  slots: Slots = new Array(INVENTORY_SIZE).fill(null)
  /** selected hotbar index */
  selected = 0
  /** stack picked up with the mouse in the inventory screen */
  cursor: ItemStack | null = null
  /** crafting grid (4 or 9 cells) */
  grid: Slots = new Array(9).fill(null)

  private listeners = new Set<() => void>()

  onChange(cb: () => void) {
    this.listeners.add(cb)
    return () => {
      this.listeners.delete(cb)
    }
  }
  changed() {
    for (const cb of this.listeners) cb()
  }

  get held(): ItemStack | null {
    return this.slots[this.selected]
  }

  select(index: number) {
    this.selected = ((index % HOTBAR_SIZE) + HOTBAR_SIZE) % HOTBAR_SIZE
    this.changed()
  }

  /** Add items; returns how many did not fit. */
  add(id: string, count: number): number {
    const def = getItem(id)
    if (!def || count <= 0) return count
    let left = count
    // top up existing stacks (hotbar first)
    for (let i = 0; i < INVENTORY_SIZE && left > 0; i++) {
      const s = this.slots[i]
      if (s && s.id === id && s.count < def.maxStack && def.maxStack > 1) {
        const n = Math.min(def.maxStack - s.count, left)
        s.count += n
        left -= n
      }
    }
    // then empty slots
    for (let i = 0; i < INVENTORY_SIZE && left > 0; i++) {
      if (!this.slots[i]) {
        const n = Math.min(def.maxStack, left)
        this.slots[i] = { id, count: n }
        left -= n
      }
    }
    if (left !== count) this.changed()
    return left
  }

  /** Remove `count` from a slot (default: the held slot). */
  take(count = 1, index = this.selected) {
    const s = this.slots[index]
    if (!s) return false
    s.count -= count
    if (s.count <= 0) this.slots[index] = null
    this.changed()
    return true
  }

  /** Count of an item across the inventory. */
  count(id: string) {
    let n = 0
    for (const s of this.slots) if (s && s.id === id) n += s.count
    return n
  }

  /** Use one durability point of the held tool; breaks it at 0. */
  damageHeld(points = 1) {
    const s = this.held
    const def = getItem(s?.id)
    if (!s || !def?.tool) return
    s.damage = (s.damage ?? 0) + points
    if (s.damage >= def.tool.durability) this.slots[this.selected] = null
    this.changed()
  }

  /** Move everything from the crafting grid back into the inventory. */
  returnGrid() {
    for (let i = 0; i < this.grid.length; i++) {
      const s = this.grid[i]
      if (!s) continue
      this.add(s.id, s.count)
      this.grid[i] = null
    }
    this.changed()
  }

  /** Drop the cursor stack back into the inventory (closing the screen). */
  returnCursor() {
    if (this.cursor) {
      this.add(this.cursor.id, this.cursor.count)
      this.cursor = null
      this.changed()
    }
  }

  clear() {
    this.slots.fill(null)
    this.grid.fill(null)
    this.cursor = null
    this.changed()
  }

  toJSON() {
    return { slots: this.slots, selected: this.selected }
  }

  load(data: unknown) {
    const d = data as { slots?: Slots; selected?: number } | null
    if (!d || !Array.isArray(d.slots)) return
    this.slots = new Array(INVENTORY_SIZE).fill(null)
    d.slots.slice(0, INVENTORY_SIZE).forEach((s, i) => {
      if (s && getItem(s.id) && s.count > 0) this.slots[i] = { id: s.id, count: s.count, damage: s.damage }
    })
    this.selected = Math.min(HOTBAR_SIZE - 1, Math.max(0, d.selected ?? 0))
    this.changed()
  }
}

/**
 * Slot interaction used by the inventory screen (Java rules):
 * left = pick up / put down whole stack (or swap, or merge);
 * right = put down one / pick up half.
 */
export const clickSlot = (inv: Inventory, slots: Slots, index: number, right: boolean) => {
  const slot = slots[index]
  const cur = inv.cursor
  if (!cur) {
    if (!slot) return
    if (right) {
      const half = Math.ceil(slot.count / 2)
      inv.cursor = { id: slot.id, count: half, damage: slot.damage }
      slot.count -= half
      if (slot.count <= 0) slots[index] = null
    } else {
      inv.cursor = slot
      slots[index] = null
    }
  } else {
    const max = getItem(cur.id)?.maxStack ?? 64
    if (!slot) {
      if (right) {
        slots[index] = { id: cur.id, count: 1, damage: cur.damage }
        cur.count--
      } else {
        slots[index] = cur
        inv.cursor = null
      }
    } else if (slot.id === cur.id && max > 1) {
      const n = Math.min(right ? 1 : cur.count, max - slot.count)
      slot.count += n
      cur.count -= n
    } else if (!right) {
      slots[index] = cur
      inv.cursor = slot
    }
    if (inv.cursor && inv.cursor.count <= 0) inv.cursor = null
  }
  inv.changed()
}
