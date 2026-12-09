/**
 * Achievements on screen: the banner when one is reached (gold, a chime), and the list (a full-screen
 * page like the Guide: each feat with its item, reached ones lit, counters with their progress).
 */
import Achievements, { FEATS, type Feat } from '../../achievements'
import { renderSlot } from '../hotbar'

const BANNER_MS = 4200

export default class FeatsUI {
  private feats: Achievements
  private banner = document.createElement('div')
  private bannerIcon: HTMLElement
  private bannerName: HTMLElement
  private bannerText: HTMLElement
  private bannerTimer = 0
  /** quarter seconds waited for the One Block banner (it shows in the same place) */
  private waits = 0
  private page = document.createElement('div')
  private list: HTMLElement
  private countEl: HTMLElement
  /** the page opened or closed (the platform's screen) */
  onToggle: ((open: boolean) => void) | null = null

  constructor(feats: Achievements) {
    this.feats = feats
    this.banner.className = 'feat-banner'
    this.banner.innerHTML = `<small>Achievement</small><div class="feat-row"><div class="item feat-icon"></div><div><b></b><span></span></div></div>`
    this.bannerIcon = this.banner.querySelector('.feat-icon')!
    this.bannerName = this.banner.querySelector('b')!
    this.bannerText = this.banner.querySelector('span')!
    document.body.appendChild(this.banner)

    this.page.className = 'features feats hidden'
    this.page.setAttribute('role', 'dialog')
    this.page.setAttribute('aria-modal', 'true')
    this.page.innerHTML = `<div class="guide-panel"><div class="guide-head"><div class="guide-title">Achievements <small class="feat-count"></small></div><button class="guide-x feat-x" type="button" aria-label="Close">&#10005;</button></div><div class="guide-body feat-list"></div><div class="guide-foot"><button class="button feat-close">Close</button></div></div>`
    this.list = this.page.querySelector('.feat-list')!
    this.countEl = this.page.querySelector('.feat-count')!
    this.page.querySelector('.feat-x')!.addEventListener('click', () => this.close())
    this.page.querySelector('.feat-close')!.addEventListener('click', () => this.close())
    window.addEventListener('keydown', e => {
      if (e.key === 'Escape' && this.isOpen) this.close()
    })
    document.body.appendChild(this.page)
  }

  get isOpen() {
    return !this.page.classList.contains('hidden')
  }

  /**
   * the banner: a feat just reached. A One Block banner (a phase done often reaches a feat too) goes
   * first: the two share the top of the screen and covered each other. A tick later, as the island's
   * news reaches the feat just before its own banner goes up.
   */
  show(feat: Feat) {
    window.setTimeout(() => this.showWhenFree(feat), 0)
  }

  private showWhenFree(feat: Feat) {
    if (document.querySelector('.ob-banner.show') && this.waits < 28) {
      this.waits++
      window.setTimeout(() => this.showWhenFree(feat), 250)
      return
    }
    this.waits = 0
    renderSlot(this.bannerIcon, { id: feat.icon, count: 1 })
    this.bannerName.textContent = feat.name
    this.bannerText.textContent = feat.text
    this.banner.classList.remove('show')
    void this.banner.offsetWidth
    this.banner.classList.add('show')
    clearTimeout(this.bannerTimer)
    this.bannerTimer = window.setTimeout(() => this.banner.classList.remove('show'), BANNER_MS)
  }

  open() {
    this.render()
    this.page.classList.remove('hidden')
    this.list.scrollTop = 0
    this.onToggle?.(true)
  }

  close() {
    if (!this.isOpen) return
    this.page.classList.add('hidden')
    this.onToggle?.(false)
  }

  private render() {
    const f = this.feats
    this.countEl.textContent = `${f.total} / ${FEATS.length}`
    this.list.replaceChildren(
      ...FEATS.map(feat => {
        const done = f.has(feat.id)
        const card = document.createElement('div')
        card.className = `guide-card feat-card${done ? ' done' : ''}`
        const icon = document.createElement('div')
        icon.className = 'item feat-icon'
        renderSlot(icon, { id: feat.icon, count: 1 })
        const text = document.createElement('div')
        text.className = 'feat-text'
        const when = done ? new Date(f.doneAt(feat.id)).toLocaleDateString() : ''
        let progress = ''
        if (feat.count && !done) progress = `<i class="feat-progress"><b style="width:${Math.min(100, (100 * f.count(feat.count[0])) / feat.count[1]).toFixed(1)}%"></b></i><em>${Math.floor(f.count(feat.count[0])).toLocaleString()} / ${feat.count[1].toLocaleString()}</em>`
        text.innerHTML = `<h3>${feat.name}</h3><p>${feat.text}</p>${done ? `<em class="feat-when">Reached ${when}</em>` : progress}`
        card.append(icon, text)
        return card
      })
    )
  }
}
