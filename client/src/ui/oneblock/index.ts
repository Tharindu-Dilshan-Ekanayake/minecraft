import { WYRM_STAGE, stageInfo, type IslandView, type IsleNews } from '../../../../server/src/sim/oneblock.ts'
import { ONEBLOCK_PHASES } from '../../../../server/src/sim/content/data/oneblock.ts'
import { BLOCK_DEFS } from '../../../../server/src/sim/blocks.ts'
import { getItem } from '../../items'

const STORE = 'mc-oneblock-panel'
const pretty = (name: string) => name.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase())
/** a block's name and icon on screen (a chest's block is the chest item) */
const blockLook = (id: number) => {
  const name = BLOCK_DEFS[id]?.name ?? ''
  const item = getItem(name)
  return { name: item?.name ?? pretty(name), icon: item?.icon ?? '' }
}
const stageTitle = (s: number) => (s === 0 ? 'Tutorial' : s >= WYRM_STAGE ? 'Boss' : `Phase ${s}`)
/** how long the banner shows (style.css's ob-banner animation runs as long) */
const BANNER_MS = 5000

/**
 * One Block's panel (top left): the island's phase and how far into it, blocks broken, players
 * online, the next phase, the last block that came, fetches back from the void; Home and Repair.
 * A banner across the screen as a phase is finished (its reward chest, the next phase or the Wyrm)
 * and as the Wyrm falls (its reward chest, a new cycle). Folds to its title and bar
 * with a tap on the title (phones start folded); the DOM changes only when the island does.
 */
export default class OneBlockPanel {
  constructor(mobile: boolean) {
    this.el.className = 'ob-panel hidden'
    this.el.innerHTML = `
      <button class="ob-head" type="button" aria-expanded="true">
        <i class="ob-cube"></i>
        <span class="ob-title">One Block</span>
        <span class="ob-cycle"></span>
        <span class="ob-fold">&#9662;</span>
      </button>
      <div class="ob-sub">Personal Island</div>
      <div class="ob-phase"><i class="ob-dot"></i><span class="ob-phase-name"></span></div>
      <div class="ob-bar"><i class="ob-fill"></i><span class="ob-count"></span></div>
      <dl class="ob-stats">
        <dt>Total breaks</dt><dd class="ob-breaks"></dd>
        <dt>Online</dt><dd class="ob-online"></dd>
        <dt>Next phase</dt><dd class="ob-next"></dd>
        <dt>Last result</dt><dd class="ob-last"><i class="ob-last-icon"></i><span class="ob-last-name"></span></dd>
        <dt>Recoveries</dt><dd class="ob-rec"></dd>
      </dl>
      <div class="ob-buttons">
        <button class="ob-btn ob-home" type="button" title="Back onto your island (H)">&#8962; Home</button>
        <button class="ob-btn ob-repair" type="button" title="Put your block back if it is gone">&#10227; Repair</button>
      </div>
      <div class="ob-foot"></div>`
    this.banner.className = 'ob-banner'
    this.banner.innerHTML = '<small></small><b></b><em class="ob-reward"><i></i><span></span></em><span class="ob-line"></span>'
    document.body.append(this.el, this.banner)
    const bq = (s: string) => this.banner.querySelector(s) as HTMLElement
    this.bf = { kicker: bq('small'), title: bq('b'), rewardIcon: bq('.ob-reward i'), reward: bq('.ob-reward span'), line: bq('.ob-line') }
    const q = <T extends HTMLElement>(s: string) => this.el.querySelector(s) as T
    this.f = {
      head: q('.ob-head'),
      cycle: q('.ob-cycle'),
      phase: q('.ob-phase-name'),
      fill: q('.ob-fill'),
      count: q('.ob-count'),
      breaks: q('.ob-breaks'),
      online: q('.ob-online'),
      next: q('.ob-next'),
      last: q('.ob-last'),
      lastIcon: q('.ob-last-icon'),
      lastName: q('.ob-last-name'),
      rec: q('.ob-rec'),
      foot: q('.ob-foot'),
      cube: q('.ob-cube')
    }
    let folded = mobile
    try {
      const s = localStorage.getItem(STORE)
      if (s === 'folded' || s === 'open') folded = s === 'folded'
    } catch {
      // storage blocked: the default
    }
    this.fold(folded)
    this.f.head.addEventListener('click', () => {
      this.fold(!this.el.classList.contains('folded'))
      try {
        localStorage.setItem(STORE, this.el.classList.contains('folded') ? 'folded' : 'open')
      } catch {
        // not kept
      }
    })
    q('.ob-home').addEventListener('click', () => this.onHome?.())
    q('.ob-repair').addEventListener('click', () => this.onRepair?.())
    // the panel's buttons are for the panel (not a swing or a look round)
    for (const ev of ['pointerdown', 'touchstart', 'mousedown'] as const) this.el.addEventListener(ev, e => e.stopPropagation(), { passive: true })
  }

  el = document.createElement('div')
  banner = document.createElement('div')
  private bf: Record<'kicker' | 'title' | 'rewardIcon' | 'reward' | 'line', HTMLElement>
  private f: Record<'head' | 'cycle' | 'phase' | 'fill' | 'count' | 'breaks' | 'online' | 'next' | 'last' | 'lastIcon' | 'lastName' | 'rec' | 'foot' | 'cube', HTMLElement>
  onHome?: () => void
  onRepair?: () => void
  /** a short line for the player (the game's toast) */
  say?: (text: string, ms?: number) => void
  /** players in the world now */
  online: () => number = () => 1
  private view: IslandView | null = null
  /** the Online line looked at again every 2 s while the panel shows (players come and go) */
  private onlineTimer: ReturnType<typeof setInterval> | null = null
  private bannerTimer: ReturnType<typeof setTimeout> | null = null
  private flashTimer: ReturnType<typeof setTimeout> | null = null

  private fold(on: boolean) {
    this.el.classList.toggle('folded', on)
    this.f.head.setAttribute('aria-expanded', String(!on))
  }

  /** the island now, and what just happened (null view: no island, the panel goes) */
  show(view: IslandView | null, news: IsleNews) {
    this.view = view
    this.el.classList.toggle('hidden', !view)
    if (!view) {
      this.banner.classList.remove('show')
      this.el.classList.remove('dim')
      if (this.onlineTimer) clearInterval(this.onlineTimer)
      this.onlineTimer = null
      return
    }
    this.onlineTimer ??= setInterval(() => this.refreshOnline(), 2000)
    const info = stageInfo(view.s)
    this.el.style.setProperty('--ob-c', info.color)
    this.f.cycle.textContent = view.c > 1 ? `Cycle ${view.c}` : ''
    this.f.phase.textContent = `${stageTitle(view.s)}: ${info.name}`
    if (info.length > 0) {
      this.f.fill.style.width = `${Math.min(100, (view.i / info.length) * 100).toFixed(1)}%`
      this.f.count.textContent = `${view.i} / ${info.length}`
      this.el.classList.remove('boss')
    } else {
      this.f.fill.style.width = '100%'
      this.f.count.textContent = 'Defeat the Void Wyrm'
      this.el.classList.add('boss')
    }
    this.f.breaks.textContent = view.b.toLocaleString()
    this.refreshOnline()
    const next = view.s + 1
    this.f.next.textContent =
      view.s >= WYRM_STAGE ? 'A new cycle' : next >= WYRM_STAGE ? 'The Wyrm Wakes' : ONEBLOCK_PHASES[next].name
    const look = blockLook(view.l)
    this.f.lastName.textContent = look.name
    this.f.lastIcon.style.backgroundImage = look.icon ? `url(${look.icon})` : ''
    this.f.cube.style.backgroundImage = look.icon ? `url(${look.icon})` : ''
    this.f.rec.textContent = String(view.r)
    this.f.foot.textContent = `One Block · ${view.x}, ${view.y}, ${view.z}`
    this.news(view, news, look.name)
  }

  /** the Online line (the room's player count changes without the island changing) */
  refreshOnline() {
    const n = String(this.online())
    if (this.view && this.f.online.textContent !== n) this.f.online.textContent = n
  }

  private news(view: IslandView, news: IsleNews, lastName: string) {
    if (!news) return
    if (news !== 'recover' && news !== 'repair' && news !== 'fine') {
      // the cube hops with each new block
      this.f.cube.classList.remove('hop')
      void this.f.cube.offsetWidth
      this.f.cube.classList.add('hop')
    }
    if (news === 'lucky') this.flash('lucky', `Lucky! ${lastName}`)
    else if (news === 'chest') this.flash('chest', 'A chest!')
    else if (news === 'mob') this.say?.('Something came with the block!', 1800)
    else if (news === 'phase' || news === 'wyrm') this.phaseBanner(view)
    else if (news === 'wyrm_back') this.say?.('The Void Wyrm returns!', 2400)
    else if (news === 'victory')
      this.showBanner('#ffd84a', 'Victory', 'The Void Wyrm has fallen', `Cycle ${view.c} begins — the phases come again, the waves bigger`, view.w)
    else if (news === 'recover') this.say?.('Fetched back from the void', 2200)
    else if (news === 'repair') this.say?.('Your block is back', 1600)
    else if (news === 'fine') this.say?.('Your block is fine — nothing to repair', 1800)
    else if (news === 'trader') this.showBanner('#6aa8e8', 'A visitor!', 'The Skyfarer has landed', 'Swap dirt, stone and logs for ice, lava, seeds and more — he flies on in 5 minutes')
  }

  /** the Last result line glows (a rare block, a chest) */
  private flash(kind: 'lucky' | 'chest', text: string) {
    this.f.last.classList.remove('lucky', 'chest')
    void this.f.last.offsetWidth
    this.f.last.classList.add(kind)
    this.flashTimer && clearTimeout(this.flashTimer)
    this.flashTimer = setTimeout(() => this.f.last.classList.remove('lucky', 'chest'), 2400)
    if (kind === 'lucky') this.say?.(text, 1800)
  }

  /** a phase finished: which, the one beginning (or the Wyrm), its reward, and what is coming */
  private phaseBanner(view: IslandView) {
    const info = stageInfo(view.s)
    const done = `${stageTitle(view.s - 1)} complete!`
    if (view.s >= WYRM_STAGE) {
      this.showBanner(info.color, done, 'The Wyrm Wakes', 'The Void Wyrm circles your island — bring a bow!', view.w)
      return
    }
    const waves = (ONEBLOCK_PHASES[view.s]?.wave?.length ?? 0) > 0
    this.showBanner(info.color, done, info.name, `${stageTitle(view.s)} begins — ${waves ? 'monsters are coming, get to shelter!' : 'new blocks, creatures and chests'}`, view.w)
  }

  /** reward: the gold strip under the title (1: a chest beside the block, 2: its loot dropped on the block) */
  private showBanner(color: string, kicker: string, title: string, line: string, reward?: 1 | 2) {
    const b = this.banner
    b.style.setProperty('--ob-c', color)
    this.bf.kicker.textContent = kicker
    this.bf.title.textContent = title
    this.bf.line.textContent = line
    b.classList.toggle('reward', !!reward)
    if (reward) {
      const icon = getItem('chest')?.icon
      this.bf.rewardIcon.style.backgroundImage = icon ? `url(${icon})` : ''
      this.bf.reward.textContent = reward === 1 ? 'Reward chest beside your block!' : 'Your reward dropped on the block'
    }
    b.classList.remove('show')
    void b.offsetWidth
    b.classList.add('show')
    // (a phone: the panel fades under it while it shows)
    this.el.classList.add('dim')
    this.bannerTimer && clearTimeout(this.bannerTimer)
    this.bannerTimer = setTimeout(() => {
      b.classList.remove('show')
      this.el.classList.remove('dim')
    }, BANNER_MS)
  }
}
