import Inventory, { HOTBAR_SIZE, INVENTORY_SIZE } from '../../inventory'
import type GameWorld from '../../world'
import { renderSlot } from '../hotbar'
import { hideTooltip, tips } from '../tooltip'
import { getItem } from '../../items'
import type { TradeView } from '../../../../server/src/sim/session.ts'
import { jobText } from '../../../../server/src/sim/jobs.ts'

const LEVELS = ['Novice', 'Apprentice', 'Journeyman', 'Expert', 'Master']
type Play = (name: 'trade' | 'deny' | 'click' | 'reward') => void

/**
 * Trading with a townsperson or the peddler (content phase 10): their offers (what they want, what
 * they give, how many are left), locked ones greyed with the level that opens them, their level
 * and experience. A click makes one trade; shift-click as many as the goods allow (single player)
 * or up to eight (multiplayer: the server answers each). The world makes the trade; the offers come
 * back through `update`.
 */
export default class TradeScreen {
  constructor(inventory: Inventory, world: GameWorld, play: Play) {
    this.inventory = inventory
    this.world = world
    this.play = play
    this.root.className = 'inv-screen trade-screen hidden'
    this.root.innerHTML = `
      <div class="inv-title tr-title"></div>
      <div class="tr-xp"><div></div></div>
      <div class="tr-job hidden"><div class="item tr-job-icon"></div><div class="tr-job-text"><b></b><span></span><em></em></div><button class="button tr-job-btn" type="button"></button></div>
      <div class="tr-list"></div>
      <div class="st-hint tr-hint">Pick a trade: pay on the left, get what is on the right (shift: as many as you can)</div>
      <div class="inv-title">Inventory</div>
      <div class="inv-grid main-grid"></div>
      <div class="inv-grid hotbar-grid"></div>`
    document.body.appendChild(this.root)
    this.title = this.root.querySelector('.tr-title') as HTMLElement
    this.xpBar = this.root.querySelector('.tr-xp > div') as HTMLElement
    this.list = this.root.querySelector('.tr-list') as HTMLElement
    this.jobEl = this.root.querySelector('.tr-job') as HTMLElement
    this.jobBtn = this.root.querySelector('.tr-job-btn') as HTMLButtonElement
    this.jobBtn.addEventListener('click', () => this.jobClick())
    const main = this.root.querySelector('.main-grid') as HTMLElement
    const hotbar = this.root.querySelector('.hotbar-grid') as HTMLElement
    for (let i = HOTBAR_SIZE; i < INVENTORY_SIZE; i++) main.appendChild(this.invSlot(i))
    for (let i = 0; i < HOTBAR_SIZE; i++) hotbar.appendChild(this.invSlot(i))
    inventory.onChange(() => this.isOpen && this.render())
  }

  inventory: Inventory
  world: GameWorld
  play: Play
  root = document.createElement('div')
  isOpen = false
  onClose: (() => void) | null = null
  view: TradeView | null = null
  private title: HTMLElement
  private xpBar: HTMLElement
  private list: HTMLElement
  private rows: { el: HTMLElement; buy: HTMLElement; buy2: HTMLElement; sell: HTMLElement; left: HTMLElement }[] = []
  private slotEls: HTMLElement[] = []
  private jobEl: HTMLElement
  private jobBtn: HTMLButtonElement

  /** the job card's button: take the errand, hand it in, or give it up */
  private jobClick() {
    const v = this.view
    const j = v?.job
    if (!v || !j) return
    const op = j.state === 'offer' ? 'take' : j.state === 'ready' ? 'turn_in' : j.state === 'active' ? 'drop' : null
    if (!op) return
    if (!this.world.jobOp(v.mobId, op)) {
      this.play('deny')
      return
    }
    this.play(op === 'turn_in' ? 'reward' : 'click')
  }

  private renderJob(v: TradeView) {
    const j = v.job
    this.jobEl.classList.toggle('hidden', !j)
    if (!j) return
    const name = (id: string) => getItem(id)?.name ?? id
    const have = j.kind === 'bring' ? Math.min(j.need, this.inventory.count(j.item ?? '')) : j.have
    renderSlot(this.jobEl.querySelector('.tr-job-icon') as HTMLElement, { id: j.kind === 'bring' ? (j.item ?? 'jade') : 'iron_sword', count: 1 })
    const title = j.state === 'offer' ? `${v.name} needs a hand` : j.state === 'other' ? `You are on a job for the ${j.by}` : j.state === 'ready' ? 'Job done!' : 'Your job'
    // (the card's own text: the icon has a span too, its count, which came first and got the job's words)
    this.jobEl.querySelector('.tr-job-text b')!.textContent = title
    this.jobEl.querySelector('.tr-job-text span')!.textContent = `${jobText(j, name)} for ${j.reward} jade`
    this.jobEl.querySelector('.tr-job-text em')!.textContent = j.state === 'offer' || j.state === 'other' ? '' : `${have} / ${j.need}`
    this.jobBtn.classList.toggle('hidden', j.state === 'other')
    this.jobBtn.textContent = j.state === 'offer' ? 'Take the job' : j.state === 'ready' ? 'Hand in' : 'Give up'
    this.jobEl.classList.toggle('ready', j.state === 'ready')
  }

  private invSlot(i: number) {
    const el = document.createElement('div')
    el.className = 'item'
    el.addEventListener('mousedown', e => {
      e.preventDefault()
      this.world.invOp({ op: 'click', space: 'inv', i, right: e.button === 2 })
    })
    el.addEventListener('contextmenu', e => e.preventDefault())
    this.slotEls[i] = el
    return el
  }

  private row(index: number) {
    const el = document.createElement('button')
    el.className = 'tr-offer'
    el.innerHTML = `<div class="item tr-buy"></div><div class="item tr-buy2"></div><span class="tr-arrow">&#9654;</span><div class="item tr-sell"></div><span class="tr-left"></span>`
    el.addEventListener('click', e => this.pick(index, e.shiftKey))
    const r = { el, buy: el.querySelector('.tr-buy') as HTMLElement, buy2: el.querySelector('.tr-buy2') as HTMLElement, sell: el.querySelector('.tr-sell') as HTMLElement, left: el.querySelector('.tr-left') as HTMLElement }
    this.list.appendChild(el)
    this.rows[index] = r
    return r
  }

  private affordable(i: number) {
    const o = this.view?.offers[i]
    if (!o || o.locked || o.left <= 0) return false
    return this.inventory.count(o.buy[0]) >= o.buy[1] && (!o.buy2 || this.inventory.count(o.buy2[0]) >= o.buy2[1])
  }

  private pick(i: number, many: boolean) {
    const v = this.view
    if (!v) return
    if (!this.affordable(i)) {
      this.play('deny')
      return
    }
    let n = 0
    const max = many ? (this.world.online ? 8 : 64) : 1
    // multiplayer: the server answers each one; this side only checks it can pay for them
    let pay = this.inventory.count(v.offers[i].buy[0])
    let left = v.offers[i].left
    while (n < max && left > 0 && pay >= v.offers[i].buy[1]) {
      if (!this.world.trade(v.mobId, i)) break
      n++
      left--
      pay -= v.offers[i].buy[1]
      if (!this.world.online && !this.affordable(i)) break
    }
    if (n) this.play('trade')
  }

  show(view: TradeView) {
    this.view = view
    this.isOpen = true
    this.root.classList.remove('hidden')
    this.render()
  }

  /** new offers after a trade (only for the townsperson on screen) */
  update(view: TradeView) {
    if (!this.isOpen || this.view?.mobId !== view.mobId) return
    const levelled = this.view && view.level > this.view.level
    this.view = view
    if (levelled) this.play('click')
    this.render()
  }

  close() {
    if (!this.isOpen) return
    this.isOpen = false
    this.view = null
    this.world.invOp({ op: 'close' })
    this.root.classList.add('hidden')
    hideTooltip()
    this.onClose?.()
  }

  render() {
    const v = this.view
    if (!v) return
    this.title.textContent = v.peddler ? v.name : `${v.name} - ${LEVELS[v.level - 1] ?? ''}`
    this.xpBar.parentElement!.classList.toggle('hidden', v.peddler)
    this.xpBar.style.width = `${v.next ? Math.min(100, (v.xp / v.next) * 100) : 100}%`
    this.renderJob(v)
    v.offers.forEach((o, i) => {
      const r = this.rows[i] ?? this.row(i)
      r.el.classList.remove('hidden')
      renderSlot(r.buy, { id: o.buy[0], count: o.buy[1] })
      r.buy2.classList.toggle('hidden', !o.buy2)
      if (o.buy2) renderSlot(r.buy2, { id: o.buy2[0], count: o.buy2[1] })
      renderSlot(r.sell, { id: o.sell[0], count: o.sell[1] })
      if (o.ench) tips.set(r.sell, [{ text: getItem(o.sell[0])?.name ?? o.sell[0], kind: 'name' }, { text: 'Enchanted', kind: 'ench' }])
      r.left.textContent = o.locked ? LEVELS[Math.min(4, Math.floor(i / 2))] : o.left > 0 ? `${o.left} left` : 'Sold out'
      r.el.classList.toggle('locked', o.locked)
      r.el.classList.toggle('out', !o.locked && o.left <= 0)
      r.el.classList.toggle('poor', !o.locked && o.left > 0 && !this.affordable(i))
    })
    for (let i = v.offers.length; i < this.rows.length; i++) this.rows[i].el.classList.add('hidden')
    for (let i = 0; i < INVENTORY_SIZE; i++) renderSlot(this.slotEls[i], this.inventory.slots[i])
  }
}
