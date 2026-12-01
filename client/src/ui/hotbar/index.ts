import Inventory, { HOTBAR_SIZE } from '../../inventory'
import { getItem } from '../../items'
import { isMobile } from '../../utils'

/** Renders one inventory slot into a `.item` element (shared with the inventory screen). */
export const renderSlot = (el: HTMLElement, stack: { id: string; count: number; damage?: number } | null) => {
  const def = getItem(stack?.id)
  let img = el.querySelector('img') as HTMLImageElement | null
  let count = el.querySelector('.count') as HTMLElement | null
  let bar = el.querySelector('.durability') as HTMLElement | null
  if (!def || !stack) {
    img && (img.style.display = 'none')
    count && (count.textContent = '')
    bar && (bar.style.display = 'none')
    el.title = ''
    return
  }
  if (!img) {
    img = document.createElement('img')
    img.className = 'icon'
    img.alt = ''
    el.appendChild(img)
  }
  if (!count) {
    count = document.createElement('span')
    count.className = 'count'
    el.appendChild(count)
  }
  if (!bar) {
    bar = document.createElement('div')
    bar.className = 'durability'
    bar.appendChild(document.createElement('div'))
    el.appendChild(bar)
  }
  img.style.display = 'block'
  if (img.src !== def.icon) img.src = def.icon
  count.textContent = stack.count > 1 ? String(stack.count) : ''
  el.title = def.name
  if (def.tool && stack.damage) {
    const left = 1 - stack.damage / def.tool.durability
    bar.style.display = 'block'
    const fill = bar.firstElementChild as HTMLElement
    fill.style.width = `${Math.max(0, left) * 100}%`
    fill.style.background = left > 0.5 ? '#3fe03f' : left > 0.25 ? '#e0c03f' : '#e04040'
  } else {
    bar.style.display = 'none'
  }
}

/** The 9-slot hotbar at the bottom of the screen (Java layout). */
export default class Hotbar {
  constructor(inventory: Inventory) {
    this.inventory = inventory
    this.bag.className = 'bag'
    for (let i = 0; i < HOTBAR_SIZE; i++) {
      const item = document.createElement('div')
      item.className = 'item'
      item.addEventListener('pointerdown', () => inventory.select(i))
      this.items.push(item)
      this.bag.appendChild(item)
    }
    document.body.appendChild(this.bag)

    inventory.onChange(this.render)
    this.render()

    document.body.addEventListener('keydown', (e: KeyboardEvent) => {
      if (!this.active()) return
      const n = parseInt(e.key)
      if (isNaN(n) || n < 1 || n > HOTBAR_SIZE) return
      inventory.select(n - 1)
    })

    document.body.addEventListener('wheel', (e: WheelEvent) => {
      if (!this.active() || this.wheelGap) return
      this.wheelGap = true
      setTimeout(() => (this.wheelGap = false), 100)
      if (e.deltaY > 0) inventory.select(inventory.selected + 1)
      else if (e.deltaY < 0) inventory.select(inventory.selected - 1)
    })
  }

  inventory: Inventory
  bag = document.createElement('div')
  items: HTMLDivElement[] = []
  wheelGap = false

  /** keys and wheel only act while playing (pointer locked, or mobile) */
  active = () => isMobile || !!document.pointerLockElement

  render = () => {
    for (let i = 0; i < HOTBAR_SIZE; i++) {
      renderSlot(this.items[i], this.inventory.slots[i])
      this.items[i].classList.toggle('selected', i === this.inventory.selected)
    }
  }

  setVisible(v: boolean) {
    this.bag.classList.toggle('hidden', !v)
  }
}
