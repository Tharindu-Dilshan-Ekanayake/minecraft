import { CHEST_RARITY, ISLE_KEEP, TEAM_MAX, WYRM_STAGE, stageInfo, stageStart, type IslandView, type IsleList, type IsleNews } from '../../../../server/src/sim/oneblock.ts'
import { ONEBLOCK_PHASES } from '../../../../server/src/sim/content/data/oneblock.ts'
import { BLOCK_DEFS } from '../../../../server/src/sim/blocks.ts'
import { MOB_DEFS } from '../../../../server/src/sim/mobs.ts'
import { getItem } from '../../items'
import { isMobile } from '../../utils'
import { keyName, keybinds } from '../../keybinds'
import IsleHolo from './holo'

/** how to trade, as the trader's banner says it: the Trade button (touch), the Trade key, else a right-click */
const tradeHow = () => {
  if (isMobile) return 'tap Trade'
  const code = keybinds.get('trade')
  return code ? `press ${keyName(code)}` : 'right-click him'
}

/** a creature as the news says it: "a cow", "an ember gloop"; two: "cows", "sheep", "wolves" */
const creatureName = (name: string, two = false) => {
  const n = name.toLowerCase()
  if (!two) return `${/^[aeiou]/.test(n) ? 'an' : 'a'} ${n}`
  return /(sheep|deer)$/.test(n) ? n : n.endsWith('wolf') ? `${n.slice(0, -1)}ves` : `${n}s`
}
/** what each farm animal is bred with, as the news says it */
const BREED_WORDS: Record<string, string> = { Cow: 'wheat', Sheep: 'wheat', Horse: 'wheat', Pig: 'carrots', Chicken: 'seeds', Deer: 'apples' }

/** the panel's words for a creature that came with the block (type: its MobType; n: 2 for a pair) */
const creatureNews = (type: number | undefined, n: number): { text: string; ms: number; pair?: string; sub?: string } => {
  const def = type === undefined ? undefined : MOB_DEFS[type as keyof typeof MOB_DEFS]
  if (!def) return { text: 'Something came with the block!', ms: 1800 }
  if (n >= 2) {
    const two = creatureName(def.name, true)
    const food = BREED_WORDS[def.name]
    const sub = food ? `Feed them ${food} for young` : 'Yours to keep'
    return { text: `A pair of ${two} came with the block! ${sub}`, ms: 3200, pair: `A pair of ${two}!`, sub }
  }
  const one = creatureName(def.name)
  const said = `${one[0].toUpperCase()}${one.slice(1)} came with the block`
  return { text: def.hostile ? `${said}: fight!` : `${said}!`, ms: 2000 }
}

const STORE = 'mc-oneblock-panel'
const pretty = (name: string) => name.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase())
/** a block's name and icon on screen (a chest's block is the chest item) */
const blockLook = (id: number) => {
  const name = BLOCK_DEFS[id]?.name ?? ''
  const item = getItem(name)
  return { name: item?.name ?? pretty(name), icon: item?.icon ?? '' }
}
/**
 * A block's icon on the panel as a class: its rule (a stylesheet of the panel's own) is added the first
 * time that icon shows. Setting the icon's long data: URL as an inline background with every block made
 * the browser parse it again each time (twice a block); swapping a class costs almost nothing.
 */
const iconClasses = new Map<string, string>()
let iconSheet: CSSStyleSheet | null = null
const iconClass = (url: string) => {
  if (!url) return ''
  let c = iconClasses.get(url)
  if (c === undefined) {
    c = `ob-ic${iconClasses.size}`
    try {
      if (!iconSheet) {
        const s = document.createElement('style')
        document.head.appendChild(s)
        iconSheet = s.sheet
      }
      // (i.: over the cube's and the icon's own background shorthand, wherever this sheet sits)
      iconSheet!.insertRule(`i.${c}{background-image:url("${url}")}`, iconSheet!.cssRules.length)
    } catch {
      // (a page that may not add styles: no icon, the panel still works)
      c = ''
    }
    iconClasses.set(url, c)
  }
  return c
}
const iconOn = new WeakMap<HTMLElement, string>()
const setIcon = (e: HTMLElement, c: string) => {
  const was = iconOn.get(e) ?? ''
  if (was === c) return
  if (was) e.classList.remove(was)
  if (c) e.classList.add(c)
  iconOn.set(e, c)
}
const stageTitle = (s: number) => (s === 0 ? 'Tutorial' : s >= WYRM_STAGE ? 'Boss' : `Phase ${s}`)
/** how long the banner shows (style.css's ob-banner animation runs as long) */
const BANNER_MS = 5000
/** how long an invite card stays (the room's invite runs out at 60 s) */
const INVITE_MS = 55_000
/** a chest's rarity colours (common, rare, epic) */
const RARITY_COLOR = ['#ffd84a', '#5ab4ff', '#c86bff']
/** each phase's most common blocks (the Phases page's icons), worked out once */
const PHASE_TOP = ONEBLOCK_PHASES.map(p => [...p.blocks].sort((a, b) => b[1] - a[1]).slice(0, 7).map(([name]) => name))
type Ask = 'isle_list' | 'isle_invite' | 'isle_join' | 'isle_decline' | 'isle_leave' | 'isle_kick' | 'isle_visit'

/**
 * A text or a style written only when it changed: the panel is brought up to date with every block (a
 * few a second while mining), and each write, the same text too, has the browser style and lay the panel
 * out again (text measured anew) - on a slow phone that was most of a frame each block.
 */
const setText = (e: HTMLElement, text: string) => {
  if (e.textContent !== text) e.textContent = text
}
const styled = new WeakMap<HTMLElement, Record<string, string>>()
const setStyle = (e: HTMLElement, prop: string, value: string) => {
  let s = styled.get(e)
  if (!s) styled.set(e, (s = {}))
  if (s[prop] === value) return
  s[prop] = value
  e.style.setProperty(prop, value)
}

/** an element with a class and (safe) text */
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text = '') => {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text) e.textContent = text
  return e
}

/**
 * One Block's panel (top right, where the minimap is in other worlds: the void has nothing to map): the
 * island's phase and how far into it, blocks broken, players online, the next phase, the last block that
 * came, fetches back from the void, a red warning while a monster waits in the next block; Home,
 * Repair, Phases and (multiplayer) Islands. A banner across the screen as a phase is finished (its reward
 * chest, the next phase or the Wyrm), as the Wyrm falls (its reward chest, a new cycle) and for an epic
 * chest. Folds to its title and bar with a tap on the title (phones start folded); the DOM changes only
 * when the island does.
 *
 * Its pages: Phases (every phase in order: where each begins, what it brings, done / here / locked;
 * Go takes the island back to one reached this cycle) and Islands (multiplayer: the island's team,
 * everyone here with Invite and Visit, the top islands). An invite to another island's team shows as a
 * card (Join / No thanks). The words over the block (holo.ts) are said from here.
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
      <div class="ob-warn hidden"></div>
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
        <button class="ob-btn ob-phases-btn" type="button" title="Every phase; go back to one you have reached (J)">&#9776; Phases</button>
        <button class="ob-btn ob-isles-btn" type="button" title="Your island team, visits, the top islands (K)">&#9873; Islands</button>
      </div>
      <div class="ob-foot"></div>`
    this.banner.className = 'ob-banner'
    this.banner.innerHTML = '<small></small><b></b><em class="ob-reward"><i></i><span></span></em><span class="ob-line"></span>'
    this.page.className = 'ob-page hidden'
    this.page.innerHTML = `
      <div class="ob-page-card" role="dialog" aria-modal="true">
        <div class="ob-page-head"><b class="ob-page-title"></b><span class="ob-page-sub"></span><button class="ob-page-x" type="button" aria-label="Close">&#10005;</button></div>
        <div class="ob-page-body"></div>
        <div class="ob-page-foot"></div>
      </div>`
    this.inviteEl.className = 'ob-invite hidden'
    this.inviteEl.innerHTML = `
      <i class="ob-invite-cube"></i>
      <div class="ob-invite-text"><b></b><span>invites you to their island team</span></div>
      <div class="ob-invite-buttons"><button class="ob-btn ob-join" type="button">Join</button><button class="ob-btn ob-no" type="button">No thanks</button></div>`
    document.body.append(this.el, this.banner, this.page, this.inviteEl)
    const bq = (s: string) => this.banner.querySelector(s) as HTMLElement
    this.bf = { kicker: bq('small'), title: bq('b'), rewardIcon: bq('.ob-reward i'), reward: bq('.ob-reward span'), line: bq('.ob-line') }
    const q = <T extends HTMLElement>(s: string) => this.el.querySelector(s) as T
    this.f = {
      head: q('.ob-head'),
      cycle: q('.ob-cycle'),
      phase: q('.ob-phase-name'),
      fill: q('.ob-fill'),
      count: q('.ob-count'),
      warn: q('.ob-warn'),
      breaks: q('.ob-breaks'),
      online: q('.ob-online'),
      next: q('.ob-next'),
      last: q('.ob-last'),
      lastIcon: q('.ob-last-icon'),
      lastName: q('.ob-last-name'),
      rec: q('.ob-rec'),
      foot: q('.ob-foot'),
      cube: q('.ob-cube'),
      sub: q('.ob-sub'),
      isles: q('.ob-isles-btn')
    }
    const pq = (s: string) => this.page.querySelector(s) as HTMLElement
    this.pf = { title: pq('.ob-page-title'), sub: pq('.ob-page-sub'), body: pq('.ob-page-body'), foot: pq('.ob-page-foot') }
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
    q('.ob-phases-btn').addEventListener('click', () => this.openPhases())
    this.f.isles.addEventListener('click', () => this.openIslands())
    pq('.ob-page-x').addEventListener('click', () => this.closePages())
    // a tap on the dark round the card closes it
    this.page.addEventListener('click', e => e.target === this.page && this.closePages())
    ;(this.inviteEl.querySelector('.ob-join') as HTMLElement).addEventListener('click', () => this.answerInvite(true))
    ;(this.inviteEl.querySelector('.ob-no') as HTMLElement).addEventListener('click', () => this.answerInvite(false))
    // the panel's buttons are for the panel (not a swing or a look round)
    for (const target of [this.el, this.page, this.inviteEl])
      for (const ev of ['pointerdown', 'touchstart', 'mousedown'] as const) target.addEventListener(ev, e => e.stopPropagation(), { passive: true })
  }

  el = document.createElement('div')
  banner = document.createElement('div')
  /** the Phases / Islands page (one card, its body rebuilt) */
  page = document.createElement('div')
  inviteEl = document.createElement('div')
  /** the words over the block (main.ts moves them each frame) */
  readonly holo = new IsleHolo()
  private bf: Record<'kicker' | 'title' | 'rewardIcon' | 'reward' | 'line', HTMLElement>
  private f: Record<
    'head' | 'cycle' | 'phase' | 'fill' | 'count' | 'warn' | 'breaks' | 'online' | 'next' | 'last' | 'lastIcon' | 'lastName' | 'rec' | 'foot' | 'cube' | 'sub' | 'isles',
    HTMLElement
  >
  private pf: Record<'title' | 'sub' | 'body' | 'foot', HTMLElement>
  onHome?: () => void
  onRepair?: () => void
  /** the phases list's Go (false: not allowed now; multiplayer: the room answers) */
  onTravel?: (stage: number) => boolean
  /** multiplayer: ask the room (the Islands list, invites, the team, visits) */
  onAsk?: (type: Ask, msg?: object) => void
  /** a page opened / closed (the game lets go of / takes back the mouse) */
  onPage?: (open: boolean) => void
  /** what happened on the island (achievements) */
  onNews?: (news: IsleNews, view: IslandView) => void
  /** a short line for the player (the game's toast) */
  say?: (text: string, ms?: number) => void
  /** players in the world now */
  online: () => number = () => 1
  private view: IslandView | null = null
  /** which page shows ('' none) */
  private pageKind: '' | 'phases' | 'islands' = ''
  /** the invite showing: who sent it (their session) */
  private inviteFrom = ''
  private inviteTimer: ReturnType<typeof setTimeout> | null = null
  /** the Online line looked at again every 2 s while the panel shows (players come and go) */
  private onlineTimer: ReturnType<typeof setInterval> | null = null
  private bannerTimer: ReturnType<typeof setTimeout> | null = null
  /** the big banner is up: the words over the block wait until it goes (they would say the same, under it) */
  bannerUp = false
  private flashTimer: ReturnType<typeof setTimeout> | null = null
  /** the cube's hop: which of its two classes is next */
  private hopB = false

  /** a page of the panel is open (the game's screens count it) */
  get pageOpen() {
    return this.pageKind !== ''
  }

  private fold(on: boolean) {
    this.el.classList.toggle('folded', on)
    this.f.head.setAttribute('aria-expanded', String(!on))
  }

  /** the island now, and what just happened (null view: no island, the panel goes) */
  show(view: IslandView | null, news: IsleNews) {
    const before = this.view
    this.view = view
    this.el.classList.toggle('hidden', !view)
    this.holo.place(view)
    if (!view) {
      this.banner.classList.remove('show')
      this.bannerUp = false
      this.el.classList.remove('dim')
      if (this.onlineTimer) clearInterval(this.onlineTimer)
      this.onlineTimer = null
      this.closePages()
      this.hideInvite()
      return
    }
    this.onlineTimer ??= setInterval(() => this.refreshOnline(), 2000)
    const info = stageInfo(view.s)
    // (only what changed is written: see setText)
    setStyle(this.el, '--ob-c', info.color)
    setText(this.f.cycle, view.c > 1 ? `Cycle ${view.c}` : '')
    setText(this.f.phase, `${stageTitle(view.s)}: ${info.name}`)
    // the bar: its fill slides in from the left (a transform: the compositor moves it, no layout or paint
    // a frame as a width did through its quarter second after each block)
    if (info.length > 0) {
      setStyle(this.f.fill, 'transform', `translateX(${(Math.min(100, (view.i / info.length) * 100) - 100).toFixed(1)}%)`)
      setText(this.f.count, `${view.i} / ${info.length}`)
      this.el.classList.remove('boss')
    } else {
      setStyle(this.f.fill, 'transform', 'none')
      setText(this.f.count, 'Defeat the Void Wyrm')
      this.el.classList.add('boss')
    }
    // a monster waits in the next block
    const warnName = view.wm >= 0 ? (MOB_DEFS[view.wm as keyof typeof MOB_DEFS]?.name ?? 'monster') : ''
    this.f.warn.classList.toggle('hidden', !warnName)
    if (warnName) setText(this.f.warn, `⚠ A ${warnName} comes with the next block!`)
    this.holo.warn(warnName)
    setText(this.f.breaks, view.b.toLocaleString())
    this.refreshOnline()
    const next = view.s + 1
    setText(this.f.next, view.s >= WYRM_STAGE ? 'A new cycle' : next >= WYRM_STAGE ? 'The Wyrm Wakes' : ONEBLOCK_PHASES[next].name)
    const look = blockLook(view.l)
    setText(this.f.lastName, look.name)
    const icon = iconClass(look.icon)
    setIcon(this.f.lastIcon, icon)
    setIcon(this.f.cube, icon)
    setText(this.f.rec, String(view.r))
    setText(this.f.foot, `One Block · ${view.x}, ${view.y}, ${view.z}`)
    // multiplayer: whose island, the Islands button
    const mp = !!view.n
    this.f.isles.classList.toggle('hidden', !mp)
    const names = view.n ?? []
    setText(this.f.sub, !mp || names.length < 2 ? 'Personal Island' : view.me === 0 ? `Your island · team of ${names.length}` : `${names[0]}'s island · team of ${names.length}`)
    this.news(view, news, look.name, before)
    if (this.pageKind === 'phases') this.renderPhases()
  }

  /** the Online line (the room's player count changes without the island changing) */
  refreshOnline() {
    const n = String(this.online())
    if (this.view && this.f.online.textContent !== n) this.f.online.textContent = n
  }

  private news(view: IslandView, news: IsleNews, lastName: string, before: IslandView | null) {
    const info = stageInfo(view.s)
    // the words over the block: a new island waits for its first break; a few blocks before a phase ends, what comes
    if (!news && view.b === 0) this.holo.say('Break the block!', 'Everything begins here', info.color, 600_000)
    else if (!news && view.i === 0 && view.b > 0 && (!before || before.s !== view.s)) this.holo.say(info.name, info.tagline, info.color, 7000)
    if (news === 'block' && info.length > 0 && info.length - view.i === 10) {
      const next = view.s + 1 >= WYRM_STAGE ? 'The Wyrm Wakes' : ONEBLOCK_PHASES[view.s + 1].name
      this.holo.say('10 blocks to go', `Next: ${next}`, stageInfo(view.s + 1).color, 3500)
    } else if ((news === 'block' || news === 'mob') && before && before.b === 0) this.holo.say(info.name, 'Break it again: a new block every time!', info.color, 4000)
    if (!news) return
    this.onNews?.(news, view)
    if (news !== 'recover' && news !== 'repair' && news !== 'fine' && news !== 'team') {
      // the cube hops with each new block: two classes by turns (the same hop, two names), so each block
      // starts it again without making the browser lay the page out at once (reading offsetWidth after
      // the writes above cost a slow phone ~13 ms a block, a hitch with every block mined)
      this.hopB = !this.hopB
      this.f.cube.classList.toggle('hop', !this.hopB)
      this.f.cube.classList.toggle('hop2', this.hopB)
    }
    if (news === 'lucky') {
      this.flash('lucky', `Lucky! ${lastName}`)
      this.holo.say('Lucky!', lastName, '#7fffd4', 2500)
    } else if (news === 'chest') this.flash('chest', 'A chest!')
    else if (news === 'chest_rare') {
      this.flash('chest', '')
      this.holo.say('Rare chest!', 'Twice the loot, and a little extra', RARITY_COLOR[1], 3500)
      this.say?.('A rare chest!', 2000)
    } else if (news === 'chest_epic') {
      this.flash('chest', '')
      this.holo.say('EPIC CHEST!', 'Three times the loot, and treasure', RARITY_COLOR[2], BANNER_MS + 3000)
      this.showBanner(RARITY_COLOR[2], `${CHEST_RARITY[2]} find`, 'An epic chest!', 'Open it: three rolls of loot and a treasure on top')
    } else if (news === 'mob') {
      const c = creatureNews(view.m, view.mn ?? 1)
      this.say?.(c.text, c.ms)
      if (c.pair) this.holo.say(c.pair, c.sub ?? '', '#9be37a', 3500)
    } else if (news === 'crowded') this.say?.('An animal came, but your island has no room for it: build it bigger!', 3200)
    else if (news === 'full') this.say?.(`Your island is full: ${ISLE_KEEP} animals is the most it keeps, so no young for now`, 3200)
    else if (news === 'phase' || news === 'wyrm') {
      this.phaseBanner(view)
      // (over the block once the banner goes)
      this.holo.say(info.name, info.tagline, info.color, BANNER_MS + 5000)
    } else if (news === 'wyrm_back') this.say?.('The Void Wyrm returns!', 2400)
    else if (news === 'victory') {
      this.showBanner('#ffd84a', 'Victory', 'The Void Wyrm has fallen', `Cycle ${view.c} begins — the phases come again, the waves bigger`, view.w)
      this.holo.say('Victory!', `Cycle ${view.c} begins`, '#ffd84a', BANNER_MS + 4000)
    } else if (news === 'recover') this.say?.('Fetched back from the void', 2200)
    else if (news === 'repair') this.say?.('Your block is back', 1600)
    else if (news === 'fine') this.say?.('Your block is fine — nothing to repair', 1800)
    else if (news === 'trader') this.showBanner('#6aa8e8', 'A visitor!', 'The Trader has landed', `Walk up to him and ${tradeHow()} to swap your blocks — he flies on in 5 minutes`)
    else if (news === 'travel') {
      this.say?.(`Your island is in ${stageTitle(view.s)}: ${info.name}`, 2600)
      this.holo.say(info.name, info.tagline, info.color, 6000)
    } else if (news === 'team') {
      const names = view.n ?? []
      this.say?.(names.length > 1 ? `Island team: ${names.join(', ')}` : 'Your island has no team now', 3000)
      if (this.pageKind === 'islands') this.onAsk?.('isle_list')
    }
  }

  /** the Last result line glows (a rare block, a chest) */
  private flash(kind: 'lucky' | 'chest', text: string) {
    // (still glowing from one just before: started again, the page laid out at once only then)
    if (this.f.last.classList.contains('lucky') || this.f.last.classList.contains('chest')) {
      this.f.last.classList.remove('lucky', 'chest')
      void this.f.last.offsetWidth
    }
    this.f.last.classList.add(kind)
    this.flashTimer && clearTimeout(this.flashTimer)
    this.flashTimer = setTimeout(() => this.f.last.classList.remove('lucky', 'chest'), 2400)
    if (kind === 'lucky' && text) this.say?.(text, 1800)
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
    // (one showing still: started again, the page laid out at once only then)
    if (b.classList.contains('show')) {
      b.classList.remove('show')
      void b.offsetWidth
    }
    b.classList.add('show')
    this.bannerUp = true
    // (a phone: the panel fades under it while it shows)
    this.el.classList.add('dim')
    this.bannerTimer && clearTimeout(this.bannerTimer)
    this.bannerTimer = setTimeout(() => {
      b.classList.remove('show')
      this.bannerUp = false
      this.el.classList.remove('dim')
    }, BANNER_MS)
  }

  // ------------------------------------------------------------ pages

  private openPage(kind: 'phases' | 'islands') {
    const was = this.pageKind
    this.pageKind = kind
    this.page.classList.remove('hidden')
    this.page.dataset.kind = kind
    if (!was) this.onPage?.(true)
  }

  /** the open page closes (Esc, the cross, a tap outside, the island gone) */
  closePages() {
    if (!this.pageKind) return
    this.pageKind = ''
    this.page.classList.add('hidden')
    this.onPage?.(false)
  }

  /** the Phases page (J): every phase in order */
  openPhases() {
    if (!this.view) return
    if (this.pageKind === 'phases') return this.closePages()
    this.openPage('phases')
    this.renderPhases()
  }

  private renderPhases() {
    const v = this.view
    if (!v) return
    this.pf.title.textContent = 'Phases'
    this.pf.sub.textContent = `${v.c > 1 ? `Cycle ${v.c} · ` : ''}${stageTitle(v.s)} of ${WYRM_STAGE - 1}`
    const body = this.pf.body
    body.replaceChildren()
    const boss = v.s >= WYRM_STAGE
    for (let s = 0; s <= WYRM_STAGE; s++) {
      const info = stageInfo(s)
      const reached = s <= v.t
      const here = s === v.s
      const row = el('div', `ob-ph${here ? ' here' : reached ? ' done' : ' locked'}`)
      row.style.setProperty('--ph-c', info.color)
      const left = el('div', 'ob-ph-main')
      const head = el('div', 'ob-ph-head')
      head.append(el('i', 'ob-ph-dot'), el('small', '', stageTitle(s)), el('b', '', reached ? info.name : '???'))
      left.append(head)
      if (s < WYRM_STAGE) {
        const start = stageStart(s)
        left.append(el('span', 'ob-ph-line', reached ? `${info.tagline} · blocks ${start.toLocaleString()}–${(start + info.length).toLocaleString()}` : `Reached after ${start.toLocaleString()} blocks`))
        if (reached) {
          // what it brings: its most common blocks
          const icons = el('div', 'ob-ph-icons')
          for (const name of PHASE_TOP[s]) {
            const it = getItem(name)
            if (!it?.icon) continue
            const i = el('i', '')
            i.style.backgroundImage = `url(${it.icon})`
            i.title = it.name
            icons.append(i)
          }
          left.append(icons)
        }
      } else left.append(el('span', 'ob-ph-line', reached ? info.tagline : 'After the last phase: the Void Wyrm'))
      row.append(left)
      const side = el('div', 'ob-ph-side')
      if (here) {
        side.append(el('em', 'ob-ph-tag', 'You are here'))
        if (info.length > 0) side.append(el('span', 'ob-ph-prog', `${v.i} / ${info.length}`))
      } else if (reached && s < WYRM_STAGE && !boss) {
        const go = el('button', 'ob-btn ob-ph-go', s < v.s ? 'Go back' : 'Go')
        go.type = 'button'
        go.addEventListener('click', () => this.travel(s))
        side.append(go)
        if (s === v.t) side.append(el('span', 'ob-ph-prog', 'your progress kept'))
      } else if (reached) side.append(el('em', 'ob-ph-tag', s < v.s || boss ? 'Done' : ''))
      else side.append(el('em', 'ob-ph-tag lock', '\u{1F512} Locked'))
      row.append(side)
      body.append(row)
    }
    this.pf.foot.textContent = boss
      ? 'The Void Wyrm circles your island: bring it down before going back to an earlier phase.'
      : 'Go back to any phase you have reached this cycle to gather its blocks again. Your furthest phase keeps its progress; each reward chest comes once a cycle.'
    // the row of the phase now in view
    const now = body.querySelector('.here') as HTMLElement | null
    now?.scrollIntoView?.({ block: 'nearest' })
  }

  private travel(stage: number) {
    if (this.onTravel && !this.onTravel(stage)) this.say?.('Your island cannot go to that phase now', 2200)
    this.closePages()
  }

  /** the Islands page (K; multiplayer): the island's team, everyone here, the top islands (the room sends the list) */
  openIslands() {
    if (!this.view?.n) return
    if (this.pageKind === 'islands') return this.closePages()
    this.openPage('islands')
    this.pf.title.textContent = 'Islands'
    this.pf.sub.textContent = ''
    this.pf.body.replaceChildren(el('div', 'ob-empty', 'Looking round the islands…'))
    this.pf.foot.textContent = ''
    this.onAsk?.('isle_list')
  }

  /** the room's Islands list (shown if its page is open) */
  showList(list: IsleList) {
    const v = this.view
    if (this.pageKind !== 'islands' || !v) return
    const names = v.n ?? []
    const mine = v.me === 0
    this.pf.sub.textContent = mine ? 'Your island' : `${names[0] ?? 'A friend'}'s island`
    const body = this.pf.body
    body.replaceChildren()
    // the team
    body.append(el('h4', '', `Island team (${names.length} / ${TEAM_MAX + 1})`))
    names.forEach((n, i) => {
      const row = el('div', 'ob-row')
      row.append(el('span', 'ob-row-name', `${i === 0 ? '★ ' : ''}${n}${i === v.me ? ' (you)' : ''}`), el('small', '', i === 0 ? 'owner' : 'team'))
      if (mine && i > 0) {
        const kick = el('button', 'ob-btn ob-kick', 'Send home')
        kick.type = 'button'
        kick.addEventListener('click', () => this.onAsk?.('isle_kick', { i }))
        row.append(kick)
      }
      body.append(row)
    })
    if (!mine) {
      const leave = el('button', 'ob-btn ob-leave', 'Leave this team (back to your own island)')
      leave.type = 'button'
      leave.addEventListener('click', () => {
        this.onAsk?.('isle_leave')
        this.closePages()
      })
      body.append(leave)
    }
    // everyone here
    body.append(el('h4', '', 'Players here'))
    if (!list.here.length) body.append(el('div', 'ob-empty', 'Nobody else is here right now'))
    for (const p of list.here) {
      const row = el('div', 'ob-row')
      row.append(el('span', 'ob-row-name', p.name), el('small', '', p.team ? 'on your island' : ''))
      if (list.owner && !list.full && !p.team) {
        const inv = el('button', 'ob-btn ob-invite-btn', 'Invite')
        inv.type = 'button'
        inv.addEventListener('click', () => {
          this.onAsk?.('isle_invite', { to: p.sid })
          inv.disabled = true
          inv.textContent = 'Sent'
        })
        row.append(inv)
      }
      if (!p.team) {
        const visit = el('button', 'ob-btn ob-visit', 'Visit')
        visit.type = 'button'
        visit.addEventListener('click', () => this.visit(p.slot, p.name))
        row.append(visit)
      }
      body.append(row)
    }
    // the top islands
    body.append(el('h4', '', 'Top islands'))
    list.top.forEach((t, k) => {
      const row = el('div', `ob-row ob-top${t.mine ? ' mine' : ''}`)
      const who = t.names.length > 1 ? `${t.names[0]} +${t.names.length - 1}` : (t.names[0] ?? 'Player')
      row.append(
        el('span', 'ob-rank', `${k + 1}`),
        el('span', 'ob-row-name', who),
        el('small', '', `${t.c > 1 ? `Cycle ${t.c} · ` : ''}${stageTitle(t.s)} · ${t.b.toLocaleString()} block${t.b === 1 ? '' : 's'}`)
      )
      if (!t.mine) {
        const visit = el('button', 'ob-btn ob-visit', 'Visit')
        visit.type = 'button'
        visit.addEventListener('click', () => this.visit(t.slot, who))
        row.append(visit)
      }
      body.append(row)
    })
    this.pf.foot.textContent = list.owner
      ? `Invite up to ${TEAM_MAX} friends to play your island together. Visitors can look round but not build, break or open anything.`
      : 'On a team you build, break and open things on this island. Visitors only look.'
  }

  private visit(slot: number, name: string) {
    this.onAsk?.('isle_visit', { slot })
    this.say?.(`Visiting ${name}'s island — press H to come home`, 3200)
    this.closePages()
  }

  /** an island's owner invites the player onto its team: the card (Join / No thanks) */
  invite(from: string, name: string) {
    this.inviteFrom = from
    ;(this.inviteEl.querySelector('.ob-invite-text b') as HTMLElement).textContent = name
    const icon = getItem('grass_block')?.icon
    ;(this.inviteEl.querySelector('.ob-invite-cube') as HTMLElement).style.backgroundImage = icon ? `url(${icon})` : ''
    this.inviteEl.classList.remove('hidden')
    this.inviteTimer && clearTimeout(this.inviteTimer)
    this.inviteTimer = setTimeout(() => this.hideInvite(), INVITE_MS)
  }

  private answerInvite(yes: boolean) {
    if (!this.inviteFrom) return
    this.onAsk?.(yes ? 'isle_join' : 'isle_decline', { from: this.inviteFrom })
    this.hideInvite()
  }

  private hideInvite() {
    this.inviteFrom = ''
    this.inviteEl.classList.add('hidden')
    this.inviteTimer && clearTimeout(this.inviteTimer)
    this.inviteTimer = null
  }
}
