/**
 * The daily reward card: shown once the player stands in a world on a day with a gift to take. Seven
 * day slots (the days of the streak already taken lit, today's gift large and glowing, the rest to
 * come), a Claim button, and a line on the streak. Esc / the X puts it off until the next visit.
 */
import { DAILY_REWARDS, type DailyState } from '../../../../server/src/sim/daily.ts'
import { renderSlot } from '../hotbar'
import { getItem } from '../../items'

export default class DailyUI {
  private root = document.createElement('div')
  private days: HTMLElement[] = []
  private title: HTMLElement
  private line: HTMLElement
  private claimBtn: HTMLButtonElement
  private onClaim: (() => void) | null = null
  /** opened or closed (the platform's screen) */
  onToggle: ((open: boolean) => void) | null = null

  constructor() {
    this.root.className = 'daily hidden'
    this.root.setAttribute('role', 'dialog')
    this.root.innerHTML = `<div class="daily-panel"><button class="guide-x daily-x" type="button" aria-label="Close">&#10005;</button><small>Daily Reward</small><h2 class="daily-title"></h2><div class="daily-days"></div><p class="daily-line"></p><button class="button daily-claim">Claim</button></div>`
    this.title = this.root.querySelector('.daily-title')!
    this.line = this.root.querySelector('.daily-line')!
    this.claimBtn = this.root.querySelector('.daily-claim')!
    const row = this.root.querySelector('.daily-days')!
    for (let d = 1; d <= 7; d++) {
      const cell = document.createElement('div')
      cell.className = 'daily-day'
      cell.innerHTML = `<b>Day ${d}</b><div class="item daily-icon"></div><em></em>`
      row.appendChild(cell)
      this.days.push(cell)
    }
    this.root.querySelector('.daily-x')!.addEventListener('click', () => this.close())
    this.claimBtn.addEventListener('click', () => {
      const claim = this.onClaim
      this.onClaim = null
      this.claimBtn.disabled = true
      claim?.()
      setTimeout(() => this.close(), 350)
    })
    window.addEventListener('keydown', e => {
      if (e.key === 'Escape' && this.isOpen) this.close()
    })
    document.body.appendChild(this.root)
  }

  get isOpen() {
    return !this.root.classList.contains('hidden')
  }

  /** a gift to take: `day` 1..7 of the streak */
  show(state: DailyState, onClaim: () => void) {
    this.onClaim = onClaim
    this.claimBtn.disabled = false
    this.title.textContent = `Day ${state.day} of 7`
    this.line.textContent =
      state.streak > 1 ? `${state.streak} days in a row! Come back tomorrow for the next gift.` : 'Come back every day: the gifts get better all week.'
    this.days.forEach((cell, i) => {
      const d = i + 1
      const gift = DAILY_REWARDS[i]
      const icon = cell.querySelector('.daily-icon') as HTMLElement
      renderSlot(icon, { id: gift[0].id, count: gift[0].count })
      const names = gift.map(s => `${s.count} ${getItem(s.id)?.name ?? s.id}`).join(' + ')
      cell.querySelector('em')!.textContent = names
      cell.title = names
      cell.classList.toggle('taken', d < state.day)
      cell.classList.toggle('today', d === state.day)
    })
    this.root.classList.remove('hidden')
    this.onToggle?.(true)
  }

  close() {
    if (!this.isOpen) return
    this.onClaim = null
    this.root.classList.add('hidden')
    this.onToggle?.(false)
  }
}
