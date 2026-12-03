import Inventory, { HOTBAR_SIZE, INVENTORY_SIZE } from '../../inventory'
import { renderSlot } from '../hotbar'
import GameWorld from '../../world'
import { getItem } from '../../items'
import { hideTooltip } from '../tooltip'
import { ENCHANT_REGISTRY } from '../../../../server/src/sim/content/index.ts'
import { AZURITE, NAME_LIMIT, altarAccepts, altarOffers, anvilResult, countShelves, enchName, grindResult } from '../../../../server/src/sim/enchant.ts'
import { levelOf } from '../../../../server/src/sim/xp.ts'
import { maxStackOf } from '../../../../server/src/sim/items.ts'

type Get = (x: number, y: number, z: number) => number
type Play = (name: 'enchant' | 'anvil' | 'grind' | 'click') => void
import { smithResult } from '../../../../server/src/sim/inventory.ts'

/** runes shown over each altar offer (decoration: the same for the same offer) */
const RUNES = 'ᚠᚢᚦᚨᚱᚲᚷᚹᚺᚾᛁᛃᛇᛈᛉᛊᛏᛒᛖᛗᛚᛜᛞᛟ'
const runesFor = (seed: number, n: number) => {
  let s = ''
  for (let i = 0; i < n; i++) {
    seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) >>> 0
    s += RUNES[seed % RUNES.length]
  }
  return s
}

/**
 * A workstation screen (content phase 8): its slots are the crafting grid's first two cells (the
 * inventory ops use them), the player's inventory below. The world checks every action (the server
 * in multiplayer: the station within reach). Closing returns what is in the slots.
 */
abstract class StationScreen {
  constructor(inventory: Inventory, world: GameWorld, title: string, cls: string, middle: string) {
    this.inventory = inventory
    this.world = world
    this.root.className = `inv-screen station-screen ${cls} hidden`
    this.root.innerHTML = `
      <div class="inv-title">${title}</div>
      ${middle}
      <div class="st-hint"></div>
      <div class="inv-title">Inventory</div>
      <div class="inv-grid main-grid"></div>
      <div class="inv-grid hotbar-grid"></div>`
    document.body.appendChild(this.root)
    this.hint = this.root.querySelector('.st-hint') as HTMLElement
    const main = this.root.querySelector('.main-grid') as HTMLElement
    const hotbar = this.root.querySelector('.hotbar-grid') as HTMLElement
    for (let i = HOTBAR_SIZE; i < INVENTORY_SIZE; i++) main.appendChild(this.invSlot(i))
    for (let i = 0; i < HOTBAR_SIZE; i++) hotbar.appendChild(this.invSlot(i))
    this.root.querySelectorAll<HTMLElement>('.st-slot').forEach(el => {
      const i = Number(el.dataset.i)
      this.gridEls[i] = el
      el.addEventListener('mousedown', e => {
        e.preventDefault()
        this.clickInput(i, e.button === 2, e.shiftKey)
      })
      el.addEventListener('contextmenu', e => e.preventDefault())
    })
    inventory.onChange(() => this.render())
  }

  inventory: Inventory
  world: GameWorld
  root = document.createElement('div')
  hint: HTMLElement
  gridEls: HTMLElement[] = []
  slotEls: HTMLElement[] = []
  isOpen = false
  /** the station's block */
  at: [number, number, number] | null = null
  onClose: (() => void) | null = null

  private invSlot(index: number) {
    const el = document.createElement('div')
    el.className = 'item'
    el.addEventListener('mousedown', e => {
      e.preventDefault()
      if (e.shiftKey) this.shiftIn(index)
      else this.world.invOp({ op: 'click', space: 'inv', i: index, right: e.button === 2 })
    })
    el.addEventListener('contextmenu', e => e.preventDefault())
    this.slotEls[index] = el
    return el
  }

  /** a click on one of the station's slots */
  protected clickInput(i: number, right: boolean, shift: boolean) {
    if (shift) this.world.invOp({ op: 'shift', space: 'grid', i })
    else this.world.invOp({ op: 'click', space: 'grid', i, right })
  }

  /** shift-click in the inventory: into the first station slot that takes it */
  protected shiftIn(index: number) {
    const s = this.inventory.slots[index]
    if (!s || this.inventory.cursor) return
    const at = this.slotFor(s.id)
    if (at < 0) return
    this.world.invOp({ op: 'click', space: 'inv', i: index, right: false })
    this.world.invOp({ op: 'click', space: 'grid', i: at, right: false })
    // whatever did not go in goes back
    if (this.inventory.cursor) this.world.invOp({ op: 'click', space: 'inv', i: index, right: false })
  }

  /** which station slot an item goes in on shift-click (-1: none) */
  protected slotFor(_id: string): number {
    return this.inventory.grid[0] ? (this.inventory.grid[1] ? -1 : 1) : 0
  }

  open(x: number, y: number, z: number) {
    this.at = [x, y, z]
    this.isOpen = true
    this.root.classList.remove('hidden')
    this.render()
  }

  close() {
    if (!this.isOpen) return
    this.isOpen = false
    this.world.invOp({ op: 'close' })
    this.root.classList.add('hidden')
    hideTooltip()
    this.onClose?.()
  }

  render() {
    if (!this.isOpen) return
    for (let i = 0; i < INVENTORY_SIZE; i++) renderSlot(this.slotEls[i], this.inventory.slots[i])
    for (const [i, el] of this.gridEls.entries()) if (el) renderSlot(el, this.inventory.grid[i])
    this.renderStation()
  }

  protected abstract renderStation(): void
}

/** Enchanting altar: an item and azurite in, three offers out (levels from the bookshelves around). */
export class EnchantScreen extends StationScreen {
  constructor(inventory: Inventory, world: GameWorld, get: Get, play: Play) {
    super(
      inventory,
      world,
      'Enchanting Altar',
      'enchant-screen',
      `<div class="st-row">
        <div class="st-inputs">
          <div class="item st-slot" data-i="0" title="Item"></div>
          <div class="item st-slot st-azurite" data-i="1" title="Azurite"></div>
        </div>
        <div class="st-offers">
          ${[0, 1, 2].map(i => `<button class="st-offer" data-c="${i}"><span class="st-runes"></span><span class="st-what"></span><span class="st-cost"></span></button>`).join('')}
        </div>
      </div>
      <div class="st-level"></div>`
    )
    this.get = get
    this.play = play
    this.offerEls = Array.from(this.root.querySelectorAll<HTMLButtonElement>('.st-offer'))
    this.levelEl = this.root.querySelector('.st-level') as HTMLElement
    this.offerEls.forEach((b, i) =>
      b.addEventListener('click', () => {
        if (b.disabled || !this.at) return
        const before = this.inventory.grid[0]
        this.world.invOp({ op: 'enchant', choice: i, at: this.at })
        if (this.inventory.grid[0] !== before) this.play('enchant')
      })
    )
  }

  get: Get
  play: Play
  offerEls: HTMLButtonElement[]
  levelEl: HTMLElement
  shelves = 0

  open(x: number, y: number, z: number) {
    this.shelves = countShelves(this.get, x, y, z)
    super.open(x, y, z)
  }

  /** the altar takes one item: a stack is put in one at a time */
  protected clickInput(i: number, right: boolean, shift: boolean) {
    const c = this.inventory.cursor
    super.clickInput(i, right || (i === 0 && !!c && c.count > 1 && !this.inventory.grid[0]), shift)
  }

  protected slotFor(id: string) {
    if (id === AZURITE) return 1
    return this.inventory.grid[0] ? -1 : 0
  }

  protected renderStation() {
    const inv = this.inventory
    const item = inv.grid[0]
    const lapis = inv.grid[1]
    const level = levelOf(inv.xp)
    const offers = altarOffers(inv.enchSeed, item, this.shelves)
    const azurite = lapis?.id === AZURITE ? lapis.count : 0
    this.offerEls.forEach((b, i) => {
      const o = offers?.[i]
      const runes = b.querySelector('.st-runes') as HTMLElement
      const what = b.querySelector('.st-what') as HTMLElement
      const cost = b.querySelector('.st-cost') as HTMLElement
      if (!o || !Object.keys(o.ench).length) {
        b.disabled = true
        b.classList.add('empty')
        runes.textContent = ''
        what.textContent = ''
        cost.textContent = ''
        return
      }
      b.classList.remove('empty')
      const [first, ...more] = Object.entries(o.ench)
      runes.textContent = runesFor(inv.enchSeed + i * 7919 + o.cost, 6 + (i % 3))
      // the first enchantment is shown; more may come with it
      what.textContent = `${enchName(first[0], first[1])}${more.length ? ' . . . ?' : ''}`
      cost.textContent = `Level ${o.cost} · ${i + 1} azurite`
      const ok = level >= o.cost && azurite >= i + 1
      b.disabled = !ok
      b.title = ENCHANT_REGISTRY.get(first[0])?.text ?? ''
      b.classList.toggle('too-low', level < o.cost)
    })
    this.levelEl.textContent = `Your level: ${level} · bookshelves: ${this.shelves} / 15`
    this.hint.textContent = !item
      ? 'Put in a tool, weapon, armour piece or book, and azurite to pay with'
      : !altarAccepts(item)
        ? 'This cannot be enchanted here (one item at a time, not already enchanted)'
        : azurite === 0
          ? 'Azurite pays for an enchantment: 1, 2 or 3 pieces'
          : 'Bookshelves around the altar (one block of air between) give stronger offers'
  }
}

/** Anvil: repair, combine, apply books, rename. */
export class AnvilScreen extends StationScreen {
  constructor(inventory: Inventory, world: GameWorld, play: Play) {
    super(
      inventory,
      world,
      'Anvil',
      'anvil-screen',
      `<input class="st-name" maxlength="${NAME_LIMIT}" placeholder="Name (single items)" spellcheck="false" />
      <div class="st-row">
        <div class="item st-slot" data-i="0"></div>
        <div class="st-plus">+</div>
        <div class="item st-slot" data-i="1"></div>
        <div class="st-arrow">&#9654;</div>
        <div class="item st-out"></div>
      </div>
      <div class="st-cost-line"></div>`
    )
    this.play = play
    this.nameEl = this.root.querySelector('.st-name') as HTMLInputElement
    this.outEl = this.root.querySelector('.st-out') as HTMLElement
    this.costEl = this.root.querySelector('.st-cost-line') as HTMLElement
    // typing never reaches the game's keys
    this.nameEl.addEventListener('keydown', e => e.stopPropagation())
    this.nameEl.addEventListener('keyup', e => e.stopPropagation())
    this.nameEl.addEventListener('input', () => {
      this.edited = true
      this.render()
    })
    this.outEl.addEventListener('mousedown', e => {
      e.preventDefault()
      const res = this.result()
      if (!res || res.tooCostly || !this.at || levelOf(this.inventory.xp) < res.cost || this.inventory.cursor) return
      this.world.invOp({ op: 'anvil', name: this.nameArg(), at: this.at })
      this.play('anvil')
      this.edited = false
      this.nameEl.value = ''
    })
  }

  play: Play
  nameEl: HTMLInputElement
  outEl: HTMLElement
  costEl: HTMLElement
  /** the player typed a name (else the name box follows the item) */
  private edited = false
  private shownFor: unknown = null

  open(x: number, y: number, z: number) {
    this.edited = false
    this.nameEl.value = ''
    super.open(x, y, z)
  }

  private nameArg() {
    const left = this.inventory.grid[0]
    return this.edited && left && maxStackOf(left.id) === 1 ? this.nameEl.value : undefined
  }

  private result() {
    return anvilResult(this.inventory.grid[0], this.inventory.grid[1], this.nameArg())
  }

  protected renderStation() {
    const left = this.inventory.grid[0]
    // the name box shows the item's name until the player types
    if (left !== this.shownFor) {
      this.shownFor = left
      if (!this.edited) this.nameEl.value = left ? left.name ?? getItem(left.id)?.name ?? '' : ''
    }
    this.nameEl.disabled = !left || maxStackOf(left.id) !== 1
    const res = this.result()
    const level = levelOf(this.inventory.xp)
    renderSlot(this.outEl, res ? res.out : null)
    this.outEl.classList.toggle('blocked', !!res && (res.tooCostly || level < res.cost))
    if (!res) this.costEl.textContent = ''
    else if (res.tooCostly) this.costEl.textContent = 'Too costly!'
    else this.costEl.textContent = `Cost: ${res.cost} level${res.cost === 1 ? '' : 's'}${level < res.cost ? ` (you have ${level})` : ''}`
    this.costEl.className = `st-cost-line${res && (res.tooCostly || level < res.cost) ? ' bad' : ''}`
    this.hint.textContent = left
      ? 'Repair with its material or a second one, add an enchanted book, or type a new name; take the result on the right'
      : 'Put in a tool, weapon or armour piece (left) and its material, a second one or an enchanted book (right)'
  }
}

/** Grindstone: takes enchantments off (curses stay), gives experience back; two of one item mend. */
export class GrindstoneScreen extends StationScreen {
  constructor(inventory: Inventory, world: GameWorld, play: Play) {
    super(
      inventory,
      world,
      'Grindstone',
      'grind-screen',
      `<div class="st-row">
        <div class="st-inputs">
          <div class="item st-slot" data-i="0"></div>
          <div class="item st-slot" data-i="1"></div>
        </div>
        <div class="st-arrow">&#9654;</div>
        <div class="item st-out"></div>
      </div>`
    )
    this.play = play
    this.outEl = this.root.querySelector('.st-out') as HTMLElement
    this.outEl.addEventListener('mousedown', e => {
      e.preventDefault()
      if (!grindResult(this.inventory.grid[0], this.inventory.grid[1]) || !this.at || this.inventory.cursor) return
      this.world.invOp({ op: 'grind', at: this.at })
      this.play('grind')
    })
  }

  play: Play
  outEl: HTMLElement

  protected renderStation() {
    const res = grindResult(this.inventory.grid[0], this.inventory.grid[1])
    renderSlot(this.outEl, res ? res.out : null)
    this.hint.textContent = res
      ? res.xp > 0
        ? 'Take it on the right: its enchantments come off and turn into experience (curses stay)'
        : 'Take it on the right: the two become one, a little mended'
      : 'Put in an enchanted item to take its enchantments off, or two of the same worn item to join them'
  }
}


/** content phase 12: the smithing table: a trim template, a piece of armour and a material give the armour that trim */
export class SmithingScreen extends StationScreen {
  constructor(inventory: Inventory, world: GameWorld, play: Play) {
    super(
      inventory,
      world,
      'Smithing Table',
      'smith-screen',
      `<div class="st-row">
        <div class="item st-slot" data-i="0" title="Trim template"></div>
        <div class="st-plus">+</div>
        <div class="item st-slot" data-i="1" title="Armour"></div>
        <div class="st-plus">+</div>
        <div class="item st-slot" data-i="2" title="Material"></div>
        <div class="st-arrow">&#9654;</div>
        <div class="item st-out"></div>
      </div>`
    )
    this.play = play
    this.outEl = this.root.querySelector('.st-out') as HTMLElement
    this.outEl.addEventListener('mousedown', e => {
      e.preventDefault()
      if (!smithResult(this.inventory.grid[0], this.inventory.grid[1], this.inventory.grid[2]) || !this.at || this.inventory.cursor) return
      this.world.invOp({ op: 'smith', at: this.at })
      this.play('anvil')
    })
  }

  play: Play
  outEl: HTMLElement

  protected slotFor(id: string) {
    if (id.startsWith('trim_')) return this.inventory.grid[0] ? -1 : 0
    return this.inventory.grid[1] ? (this.inventory.grid[2] ? -1 : 2) : 1
  }

  protected renderStation() {
    const out = smithResult(this.inventory.grid[0], this.inventory.grid[1], this.inventory.grid[2])
    renderSlot(this.outEl, out)
    this.outEl.classList.toggle('blocked', !out)
    this.hint.textContent = out ? 'Take the trimmed piece on the right' : 'A trim template, a piece of armour and a material (an ingot or a gem) trim the armour'
  }
}
