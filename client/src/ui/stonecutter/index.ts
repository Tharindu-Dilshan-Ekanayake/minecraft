import Inventory, { HOTBAR_SIZE, INVENTORY_SIZE } from '../../inventory'
import { renderSlot } from '../hotbar'
import GameWorld from '../../world'
import { STONECUTTING_RECIPES, resolveIngredient } from '../../../../server/src/sim/content/index.ts'
import { getItem } from '../../items'

/**
 * Stonecutter screen: the cuttable materials the player carries on the left; pick one and every
 * shape it can become (stairs, slabs, walls, bricks, polished...) shows on the right. Click a result
 * to cut one input, shift-click to cut every one of that material. The world checks it (the server
 * in multiplayer: a stonecutter within reach, the input in the inventory).
 */
export default class StonecutterScreen {
  constructor(inventory: Inventory, world: GameWorld) {
    this.inventory = inventory
    this.world = world
    this.root.className = 'inv-screen stonecutter-screen hidden'
    this.root.innerHTML = `
      <div class="inv-title">Stonecutter</div>
      <div class="sc-row">
        <div class="sc-inputs"></div>
        <div class="sc-arrow">&#9654;</div>
        <div class="sc-outputs"></div>
      </div>
      <div class="sc-hint"></div>
      <div class="inv-title">Inventory</div>
      <div class="inv-grid main-grid"></div>
      <div class="inv-grid hotbar-grid"></div>`
    document.body.appendChild(this.root)
    this.inputsEl = this.root.querySelector('.sc-inputs') as HTMLElement
    this.outputsEl = this.root.querySelector('.sc-outputs') as HTMLElement
    this.hint = this.root.querySelector('.sc-hint') as HTMLElement
    const main = this.root.querySelector('.main-grid') as HTMLElement
    const hotbar = this.root.querySelector('.hotbar-grid') as HTMLElement
    for (let i = HOTBAR_SIZE; i < INVENTORY_SIZE; i++) main.appendChild(this.slotEl(i))
    for (let i = 0; i < HOTBAR_SIZE; i++) hotbar.appendChild(this.slotEl(i))
    inventory.onChange(() => this.render())
  }

  inventory: Inventory
  world: GameWorld
  root = document.createElement('div')
  inputsEl: HTMLElement
  outputsEl: HTMLElement
  hint: HTMLElement
  slotEls: HTMLElement[] = []
  isOpen = false
  /** the material picked on the left */
  selected = ''
  onClose: (() => void) | null = null

  private slotEl(index: number) {
    const el = document.createElement('div')
    el.className = 'item'
    el.addEventListener('mousedown', e => {
      e.preventDefault()
      this.world.invOp(e.shiftKey ? { op: 'shift', space: 'inv', i: index } : { op: 'click', space: 'inv', i: index, right: e.button === 2 })
    })
    this.slotEls[index] = el
    return el
  }

  open() {
    this.isOpen = true
    this.root.classList.remove('hidden')
    this.render()
  }

  close() {
    if (!this.isOpen) return
    this.isOpen = false
    this.world.invOp({ op: 'close' })
    this.root.classList.add('hidden')
    this.onClose?.()
  }

  /** materials in the inventory that the stonecutter can cut, with how many the player has */
  private materials() {
    const have = new Map<string, number>()
    for (const s of this.inventory.slots) if (s) have.set(s.id, (have.get(s.id) ?? 0) + s.count)
    const out: { id: string; count: number }[] = []
    const seen = new Set<string>()
    for (const r of STONECUTTING_RECIPES)
      for (const id of resolveIngredient(r.input)) {
        if (seen.has(id) || !have.has(id)) continue
        seen.add(id)
        out.push({ id, count: have.get(id)! })
      }
    return out
  }

  render() {
    if (!this.isOpen) return
    const mats = this.materials()
    if (!mats.some(m => m.id === this.selected)) this.selected = mats[0]?.id ?? ''
    this.inputsEl.textContent = ''
    for (const m of mats) {
      const el = document.createElement('div')
      el.className = `item sc-input${m.id === this.selected ? ' selected' : ''}`
      el.title = getItem(m.id)?.name ?? m.id
      renderSlot(el, { id: m.id, count: m.count })
      el.addEventListener('mousedown', e => {
        e.preventDefault()
        this.selected = m.id
        this.render()
      })
      this.inputsEl.appendChild(el)
    }
    this.outputsEl.textContent = ''
    const recipes = STONECUTTING_RECIPES.filter(r => resolveIngredient(r.input).includes(this.selected))
    for (const r of recipes) {
      const el = document.createElement('div')
      el.className = 'item sc-output'
      const name = getItem(r.result.item)?.name ?? r.result.item
      el.title = `${name}${(r.result.count ?? 1) > 1 ? ` x${r.result.count}` : ''} (shift: cut all)`
      renderSlot(el, { id: r.result.item, count: r.result.count ?? 1 })
      el.addEventListener('mousedown', e => {
        e.preventDefault()
        this.world.invOp({ op: 'cut', recipe: r.id, all: e.shiftKey })
      })
      this.outputsEl.appendChild(el)
    }
    this.hint.textContent = mats.length
      ? `${getItem(this.selected)?.name ?? ''}: click a shape to cut one, shift-click to cut them all`
      : 'Carry stone, bricks, sandstone or copper to cut them into stairs, slabs and walls'
    for (let i = 0; i < INVENTORY_SIZE; i++) renderSlot(this.slotEls[i], this.inventory.slots[i])
  }
}
