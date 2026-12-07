import { boxity, GAME_SLUG } from '../../bloxity'
import {
  ApiError,
  browseWorlds,
  displayName,
  forgetWorld,
  myWorlds,
  parseWorldCode,
  recentWorlds,
  roomWorlds,
  updateMyWorld,
  worldInfo,
  modeOfWorld,
  difficultyOfListed,
  type MyWorld,
  type WorldInfo
} from '../../network/api'
import type { WorldTarget } from '../../network'
import { modeName, type GameMode } from '../../saves'
import { DIFFICULTY_TEXT } from '../worlds'
import type { Difficulty } from '../../../../server/src/sim/difficulty.ts'

const MAX_NAME = 32
/** online counts refresh this often while the screen is open */
const REFRESH_MS = 10_000

type Panel = 'list' | 'rename' | 'create' | 'code' | 'friends'
/** a world this device played, as a guest sees it in My Worlds */
type GuestWorld = WorldInfo & { at: number; invite?: string }
type FriendRow = { name: string; world: (WorldInfo & { roomId: string }) | null }

const ago = (t: number) => {
  const m = Math.floor((Date.now() - t) / 60000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m} min ago`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h} h ago`
  return `${Math.floor(h / 24)} d ago`
}

/**
 * Multiplayer menu: Continue (last world played), Quick Play (the busiest world with a free public
 * seat, or a new one), My Worlds (pinned first, then last played;
 * Play / private Rename / Pin), Browse Worlds (active worlds, most online first), Create World,
 * Join by Code (world id or invite code) and Join Friend (a friend's current world).
 * Every join goes through onJoin: the matchmaker with the world id, never a room picked by hand.
 */
export default class MultiplayerScreen {
  constructor() {
    this.root.className = 'worlds-screen mp-screen hidden'
    this.root.innerHTML = `
      <div class="worlds-title">Multiplayer</div>
      <div class="worlds-sub mp-sub"></div>
      <div class="worlds-buttons mp-top">
        <button class="button mp-continue">Continue</button>
        <button class="button mp-quick">Quick Play</button>
      </div>
      <div class="mp-tabs">
        <button class="mp-tab selected" data-tab="browse">Browse Worlds</button>
        <button class="mp-tab" data-tab="mine">My Worlds</button>
      </div>
      <div class="worlds-box">
        <div class="mp-list"></div>
        <div class="mp-panel mp-rename hidden">
          <div class="worlds-title small">Rename for Yourself</div>
          <label>Name<input class="mp-rename-name" maxlength="${MAX_NAME}" /></label>
          <div class="worlds-mode">Only you see this name. Leave it empty to use the world's own name.</div>
        </div>
        <div class="mp-panel mp-create hidden">
          <div class="worlds-title small">Create World</div>
          <label>World Name<input class="mp-create-name" maxlength="${MAX_NAME}" /></label>
          <div class="worlds-mode mp-create-mode">Game Mode: Survival. Everyone sees this name; you get an invite code to share.</div>
          <div class="worlds-diff mp-diff">
            <div class="worlds-mode-label">Difficulty <small>(only you choose it; it cannot be changed later)</small></div>
            <div class="worlds-diff-pick">
              <button class="button w-diff normal" type="button">Normal</button>
              <button class="button w-diff peaceful" type="button">Peaceful</button>
            </div>
            <div class="worlds-diff-text"></div>
          </div>
        </div>
        <div class="mp-panel mp-code hidden">
          <div class="worlds-title small">Join by Code</div>
          <label>World ID or Invite Code<input class="mp-code-text" maxlength="16" placeholder="W01 or W01-7KQ" autocapitalize="characters" /></label>
          <div class="worlds-mode">A world ID (shown under every world's name) joins that world. An invite code from the world's creator also invites you.</div>
        </div>
        <div class="mp-panel mp-friends hidden">
          <div class="worlds-title small">Join Friend</div>
          <div class="mp-friend-list"></div>
        </div>
      </div>
      <div class="mp-status"></div>
      <div class="worlds-buttons main">
        <button class="button mp-open-create">Create World</button>
        <button class="button mp-open-code">Join by Code</button>
        <button class="button mp-open-friends">Join Friend</button>
        <button class="button mp-back">Back</button>
      </div>
      <div class="worlds-buttons panel hidden">
        <button class="button mp-ok">OK</button>
        <button class="button mp-panel-back">Back</button>
      </div>`
    document.body.appendChild(this.root)
    const q = <T extends HTMLElement>(s: string) => this.root.querySelector(s) as T
    this.list = q('.mp-list')
    this.sub = q('.mp-sub')
    this.status = q('.mp-status')
    this.continueBtn = q('.mp-continue')
    this.quickBtn = q('.mp-quick')
    this.okBtn = q('.mp-ok')
    this.renameInput = q('.mp-rename-name')
    this.createInput = q('.mp-create-name')
    this.codeInput = q('.mp-code-text')
    this.friendList = q('.mp-friend-list')

    this.continueBtn.addEventListener('click', () => this.continueTarget && void this.join(this.continueTarget, this.continueText))
    this.quickBtn.addEventListener('click', () => void this.quickPlay())
    const tabs = this.root.querySelectorAll<HTMLElement>('.mp-tab')
    tabs.forEach(tab => {
      tab.addEventListener('click', () => {
        this.tab = tab.dataset.tab === 'browse' ? 'browse' : 'mine'
        tabs.forEach(t => t.classList.toggle('selected', t === tab))
        this.renderList()
        void this.refresh()
      })
    })
    q('.mp-open-create').addEventListener('click', () => this.showPanel('create'))
    q('.mp-diff .w-diff.normal').addEventListener('click', () => this.pickDifficulty('normal'))
    q('.mp-diff .w-diff.peaceful').addEventListener('click', () => this.pickDifficulty('peaceful'))
    q('.mp-open-code').addEventListener('click', () => this.showPanel('code'))
    q('.mp-open-friends').addEventListener('click', () => this.showPanel('friends'))
    q('.mp-back').addEventListener('click', () => {
      this.close()
      this.onBack?.()
    })
    q('.mp-panel-back').addEventListener('click', () => this.showPanel('list'))
    this.okBtn.addEventListener('click', () => void this.confirmPanel())
    for (const input of [this.renameInput, this.createInput, this.codeInput]) {
      input.addEventListener('keydown', e => e.key === 'Enter' && void this.confirmPanel())
    }
  }

  root = document.createElement('div')
  private list: HTMLElement
  private sub: HTMLElement
  private status: HTMLElement
  private continueBtn: HTMLButtonElement
  private quickBtn: HTMLButtonElement
  private okBtn: HTMLButtonElement
  private renameInput: HTMLInputElement
  private createInput: HTMLInputElement
  private codeInput: HTMLInputElement
  private friendList: HTMLElement

  isOpen = false
  private tab: 'mine' | 'browse' = 'browse'
  private panel: Panel = 'list'
  private mine: MyWorld[] = []
  private browse: WorldInfo[] = []
  /** a guest's worlds: the ones this device played (no account to keep them on) */
  private guestWorlds: GuestWorld[] = []
  private maxOnline = 25
  private publicSeats = 20
  /** null = not signed in (no list kept for them) */
  private signedIn = false
  private loaded = false
  private renaming: MyWorld | null = null
  /** Create World: the new Survival world's difficulty (the maker's choice, for good) */
  private newDifficulty: Difficulty = 'normal'
  private continueTarget: WorldTarget | null = null
  private continueText = ''
  private timer: ReturnType<typeof setInterval> | null = null
  private joining = false
  /** bumped on close: answers that arrive later are dropped */
  private generation = 0

  /** join a world (the UI runs the matchmaker join, a full world starts the queue) */
  onJoin: ((target: WorldTarget, label: string) => Promise<unknown>) | null = null
  /** Quick Play (the UI picks the world with the server and joins it) */
  onQuickPlay: (() => Promise<unknown>) | null = null
  onBack: (() => void) | null = null
  /** the game mode chosen on the title: the lists show its worlds, Create makes one of it */
  gameMode: () => GameMode = () => 'survival'
  /** the lists, only the worlds of the chosen mode */
  private ofMode<T extends { mode?: string }>(list: T[]) {
    const m = this.gameMode()
    return list.filter(w => modeOfWorld(w) === m)
  }

  open() {
    this.isOpen = true
    this.root.classList.remove('hidden')
    const mode = this.gameMode()
    this.root.classList.toggle('creative', mode === 'creative')
    this.root.classList.toggle('oneblock', mode === 'oneblock')
    ;(this.root.querySelector('.worlds-title') as HTMLElement).textContent = mode === 'survival' ? 'Multiplayer' : `Multiplayer: ${modeName(mode)}`
    this.setStatus('')
    // Continue works once the server said which world was played last
    if (!this.continueTarget) {
      this.continueBtn.textContent = 'Loading...'
      this.continueBtn.disabled = true
    }
    // always opens on Browse Worlds (whatever tab was open last time)
    this.tab = 'browse'
    this.root.querySelectorAll<HTMLElement>('.mp-tab').forEach(t => t.classList.toggle('selected', t.dataset.tab === 'browse'))
    this.showPanel('list')
    void this.refresh()
    if (!this.timer) this.timer = setInterval(() => this.panel === 'list' && !this.joining && void this.refresh(), REFRESH_MS)
  }

  close() {
    this.isOpen = false
    this.generation++
    this.root.classList.add('hidden')
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  /** a line under the list: what is happening, or what went wrong */
  setStatus(text: string, error = false) {
    this.status.textContent = text
    this.status.classList.toggle('error', error)
  }

  /** load the lists again (opened, refreshed, signed in / out) */
  async refresh() {
    if (!this.isOpen) return
    const gen = this.generation
    const user = boxity.getUser()
    const token = boxity.getToken()
    this.sub.textContent = user
      ? `Signed in as ${user.displayName || user.username}: your worlds follow your account`
      : token
        ? `Playing as ${boxity.guestName()}: sign in to Bloxity to keep your worlds on every device`
        : `Playing as ${boxity.guestName()}: your worlds are kept on this device. Sign in to Bloxity to keep them everywhere and see friends`
    const [mine, browse, guest] = await Promise.allSettled([myWorlds(), browseWorlds(), this.loadGuestWorlds()])
    if (gen !== this.generation) return
    this.guestWorlds = guest.status === 'fulfilled' ? guest.value : []
    if (mine.status === 'fulfilled') {
      this.mine = mine.value.worlds
      this.maxOnline = mine.value.maxOnline
      this.publicSeats = mine.value.publicSeats ?? this.publicSeats
      this.signedIn = true
    } else {
      this.mine = []
      this.signedIn = !(mine.reason instanceof ApiError && mine.reason.kind === 'signin')
    }
    if (browse.status === 'fulfilled') {
      this.browse = browse.value.worlds
      this.maxOnline = browse.value.maxOnline
      this.publicSeats = browse.value.publicSeats ?? this.publicSeats
    }
    const offline = browse.status === 'rejected' && browse.reason instanceof ApiError && browse.reason.kind === 'offline'
    if (offline && !this.joining) this.setStatus('Could not reach the server. Retrying...', true)
    else if (this.status.classList.contains('error') && /reach the server/.test(this.status.textContent || '')) this.setStatus('')
    this.loaded = true
    await this.updateContinue(gen)
    if (this.panel === 'list') this.renderList()
  }

  /** the worlds this device played, with their names and who is online (unknown ids are left out) */
  private async loadGuestWorlds(): Promise<GuestWorld[]> {
    const recent = recentWorlds()
    if (!recent.length) return []
    const info = new Map((await worldInfo(recent.map(w => w.worldId))).worlds.map(w => [w.worldId, w]))
    return recent.filter(r => info.has(r.worldId)).map(r => ({ ...info.get(r.worldId)!, at: r.at, ...(r.invite ? { invite: r.invite } : {}) }))
  }

  /**
   * Continue: ?world= (dev), else the world played last (visits do not count), else the last one on
   * this device. A player who never played gets Quick Play only.
   */
  private async updateContinue(gen: number) {
    const fromUrl = new URLSearchParams(location.search).get('world')
    const last = this.mine.filter(w => w.lastPlayed > 0).sort((a, b) => b.lastPlayed - a.lastPlayed)[0]
    let deviceLast = ''
    try {
      deviceLast = localStorage.getItem('mc-last-world') ?? ''
    } catch {
      /* no storage */
    }
    const id = fromUrl && /^W\d{2,6}$/.test(fromUrl) ? fromUrl : last?.worldId ?? (/^W\d{2,6}$/.test(deviceLast) ? deviceLast : '')
    this.continueBtn.classList.toggle('hidden', !id)
    this.quickBtn.classList.toggle('wide', !id)
    if (!id) {
      this.continueTarget = null
      return
    }
    let info: WorldInfo | MyWorld | undefined = this.mine.find(w => w.worldId === id) ?? this.browse.find(w => w.worldId === id)
    if (!info) {
      try {
        info = (await worldInfo([id])).worlds[0]
      } catch {
        /* shown with its id */
      }
      if (gen !== this.generation) return
    }
    const mineInfo = this.mine.find(w => w.worldId === id)
    const name = displayName({ worldId: id, publicName: info?.publicName, nickname: mineInfo?.nickname })
    // a private server a guest played: its code lets them back in
    const code = this.signedIn ? undefined : recentWorlds().find(w => w.worldId === id)?.invite
    this.continueTarget = code ? { worldId: id, invite: code } : { worldId: id }
    this.continueText = name
    this.continueBtn.textContent = `Continue: ${name} (${info?.online ?? 0}/${this.maxOnline})`
    this.continueBtn.disabled = this.joining
  }

  private showPanel(p: Panel) {
    this.panel = p
    for (const name of ['rename', 'create', 'code', 'friends'] as const) this.root.querySelector(`.mp-${name}`)!.classList.toggle('hidden', p !== name)
    this.list.classList.toggle('hidden', p !== 'list')
    this.root.querySelector('.mp-tabs')!.classList.toggle('hidden', p !== 'list')
    this.root.querySelector('.mp-top')!.classList.toggle('hidden', p !== 'list')
    this.root.querySelector('.worlds-buttons.main')!.classList.toggle('hidden', p !== 'list')
    this.root.querySelector('.worlds-buttons.panel')!.classList.toggle('hidden', p === 'list')
    this.okBtn.textContent = p === 'rename' ? 'Save' : p === 'create' ? 'Create' : p === 'code' ? 'Join' : 'Refresh'
    this.setStatus('')
    if (p === 'create') {
      this.createInput.value = 'New World'
      ;(this.root.querySelector('.mp-create-mode') as HTMLElement).textContent =
        this.gameMode() === 'creative'
          ? 'Game Mode: Creative (every block, nothing runs out, no damage). Everyone sees this name; you get an invite code to share.'
          : this.gameMode() === 'oneblock'
            ? 'Game Mode: One Block (everyone gets an island of their own, far apart in the void). Everyone sees this name; you get an invite code to share.'
            : 'Game Mode: Survival. Everyone sees this name; you get an invite code to share.'
      // only Survival has a difficulty; it is picked here, by the world's maker, once
      this.root.querySelector('.mp-diff')!.classList.toggle('hidden', this.gameMode() !== 'survival')
      this.pickDifficulty('normal')
      this.focus(this.createInput)
    } else if (p === 'code') {
      this.codeInput.value = ''
      this.focus(this.codeInput)
    } else if (p === 'rename' && this.renaming) {
      this.renameInput.value = this.renaming.nickname
      this.renameInput.placeholder = this.renaming.publicName
      this.focus(this.renameInput)
    } else if (p === 'friends') void this.loadFriends()
    else if (p === 'list') this.renderList()
  }

  /** a new Survival world's difficulty: its button lit, what it means */
  private pickDifficulty(d: Difficulty) {
    this.newDifficulty = d
    this.root.querySelectorAll('.mp-diff .w-diff').forEach(b => b.classList.toggle('selected', b.classList.contains(d)))
    ;(this.root.querySelector('.mp-diff .worlds-diff-text') as HTMLElement).textContent = DIFFICULTY_TEXT[d]
  }

  private focus(input: HTMLInputElement) {
    input.focus()
    input.select()
  }

  private async confirmPanel() {
    if (this.panel === 'rename' && this.renaming) {
      const w = this.renaming
      try {
        const r = await updateMyWorld(w.worldId, { nickname: this.renameInput.value })
        w.nickname = r.entry.nickname
        this.showPanel('list')
        void this.refresh()
      } catch (e) {
        this.setStatus(this.why(e), true)
      }
    } else if (this.panel === 'create') {
      const name = this.createInput.value.replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, MAX_NAME) || 'New World'
      const mode = this.gameMode()
      void this.join({ create: true, publicName: name, mode, difficulty: mode === 'survival' ? this.newDifficulty : 'normal' }, name)
    } else if (this.panel === 'code') {
      const code = parseWorldCode(this.codeInput.value)
      if (!code) {
        this.setStatus('Type a world ID like W01 or an invite code like W01-7KQ', true)
        return
      }
      void this.join(code, code.worldId)
    } else if (this.panel === 'friends') void this.loadFriends()
  }

  private why(e: unknown) {
    if (e instanceof ApiError) return e.kind === 'signin' ? 'Sign in to Bloxity to do this' : e.kind === 'offline' ? 'Could not reach the server' : e.message
    return 'Something went wrong'
  }

  private async join(target: WorldTarget, label: string) {
    if (this.joining || !this.onJoin) return
    this.joining = true
    this.setBusy(true)
    this.setStatus(`Connecting to ${label}...`)
    try {
      await this.onJoin(target, label)
    } finally {
      this.joining = false
      this.setBusy(false)
    }
  }

  private async quickPlay() {
    if (this.joining || !this.onQuickPlay) return
    this.joining = true
    this.setBusy(true)
    this.setStatus('Finding a world...')
    try {
      await this.onQuickPlay()
    } finally {
      this.joining = false
      this.setBusy(false)
    }
  }

  /** Browse Worlds, with a line on top (Visit Another World while waiting) */
  showBrowse(status: string) {
    if (!this.isOpen) this.open()
    this.showPanel('list')
    this.tab = 'browse'
    this.root.querySelectorAll<HTMLElement>('.mp-tab').forEach(t => t.classList.toggle('selected', t.dataset.tab === 'browse'))
    this.renderList()
    this.setStatus(status)
  }

  private setBusy(on: boolean) {
    this.root.querySelectorAll<HTMLButtonElement>('button').forEach(b => (b.disabled = on))
  }

  private async togglePin(w: MyWorld) {
    try {
      const r = await updateMyWorld(w.worldId, { pinned: !w.pinned })
      w.pinned = r.entry.pinned
      this.mine.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.lastPlayed - a.lastPlayed)
      this.renderList()
    } catch (e) {
      this.setStatus(this.why(e), true)
    }
  }

  private async copyInvite(code: string) {
    try {
      await navigator.clipboard.writeText(code)
      this.setStatus(`Invite code ${code} copied. Friends use Join by Code.`)
    } catch {
      this.setStatus(`Invite code: ${code} (friends use Join by Code)`)
    }
  }

  // ------------------------------------------------------------ rows

  private renderList() {
    this.list.textContent = ''
    if (!this.loaded) {
      this.empty('Loading...')
      return
    }
    if (this.tab === 'mine') {
      if (!this.signedIn) {
        const guest = this.ofMode(this.guestWorlds)
        if (!guest.length) return this.empty(`No ${this.modeWord()}worlds on this device yet. Quick Play, Browse Worlds, create one, or join by code: the worlds you play show up here.`)
        for (const w of guest) this.list.appendChild(this.guestRow(w))
        return
      }
      const mine = this.ofMode(this.mine)
      if (!mine.length) return this.empty(`No ${this.modeWord()}worlds yet. Browse Worlds, create one, or join a friend.`)
      for (const w of mine) this.list.appendChild(this.myRow(w))
    } else {
      const browse = this.ofMode(this.browse)
      if (!browse.length) return this.empty(`No active ${this.modeWord()}worlds right now. Create one!`)
      for (const w of browse) this.list.appendChild(this.browseRow(w))
    }
  }

  /** 'Creative ' in creative (for the empty-list lines) */
  private modeWord() {
    const m = this.gameMode()
    return m === 'survival' ? '' : `${modeName(m)} `
  }

  private empty(text: string) {
    const el = document.createElement('div')
    el.className = 'worlds-empty'
    el.textContent = text
    this.list.appendChild(el)
  }

  private row(name: string, meta: (string | HTMLElement)[], actions: HTMLButtonElement[], pinned = false) {
    const row = document.createElement('div')
    row.className = 'mp-row'
    const text = document.createElement('div')
    text.className = 'worlds-text'
    const nameEl = document.createElement('div')
    nameEl.className = 'worlds-name-line'
    if (pinned) {
      const star = document.createElement('span')
      star.className = 'mp-star'
      star.textContent = '★ '
      nameEl.appendChild(star)
    }
    nameEl.appendChild(document.createTextNode(name))
    const metaEl = document.createElement('div')
    metaEl.className = 'mp-meta'
    // each part its own element: a flex row drops spaces at the edges of bare text
    meta.forEach((m, i) => {
      if (i) {
        const sep = document.createElement('span')
        sep.className = 'mp-sep'
        sep.textContent = ' · '
        metaEl.appendChild(sep)
      }
      if (typeof m === 'string') {
        const part = document.createElement('span')
        part.textContent = m
        metaEl.appendChild(part)
      } else metaEl.appendChild(m)
    })
    text.append(nameEl, metaEl)
    const act = document.createElement('div')
    act.className = 'mp-actions'
    act.append(...actions)
    row.append(text, act)
    return row
  }

  private button(label: string, onClick: () => void, cls = '') {
    const b = document.createElement('button')
    b.className = `button mp-btn ${cls}`.trim()
    b.textContent = label
    b.disabled = this.joining
    b.addEventListener('click', onClick)
    return b
  }

  private online(w: WorldInfo) {
    const full = w.online >= this.maxOnline
    // public seats taken: the rest are kept for the world's members
    const membersOnly = !full && w.online >= this.publicSeats
    const el = document.createElement('span')
    el.className = full || membersOnly ? 'mp-full' : w.online > 0 ? 'mp-online' : ''
    el.textContent = `${w.online}/${this.maxOnline}${full ? ' full' : membersOnly ? ' members only' : ' online'}`
    return el
  }

  private tag(text: string, cls: string) {
    const el = document.createElement('span')
    el.className = `mp-tag ${cls}`
    el.textContent = text
    return el
  }

  /** a Survival world's difficulty, on every row (Creative / One Block have none) */
  private diffTags(w: WorldInfo): HTMLElement[] {
    if (modeOfWorld(w) !== 'survival') return []
    return difficultyOfListed(w) === 'peaceful' ? [this.tag('Peaceful', 'mp-peaceful')] : [this.tag('Normal', 'mp-normal')]
  }

  private idTag(id: string) {
    const el = document.createElement('span')
    el.className = 'mp-id'
    el.textContent = id
    return el
  }

  private myRow(w: MyWorld) {
    const name = displayName(w)
    const meta: (string | HTMLElement)[] = [this.idTag(w.worldId), ...this.diffTags(w), this.online(w)]
    if (w.member) meta.push(this.tag('member', 'mp-member'))
    if (w.inactive) meta.push(this.tag('inactive', 'mp-inactive'))
    if (w.nickname) meta.push(`"${w.publicName}"`)
    meta.push(w.lastPlayed > 0 ? `played ${ago(w.lastPlayed)}` : `visited ${ago(w.lastVisited)}`)
    if (w.invite) {
      const code = w.invite
      const copy = document.createElement('button')
      copy.className = 'mp-copy'
      copy.textContent = `Invite ${code}`
      copy.title = 'Copy the invite code'
      copy.addEventListener('click', () => void this.copyInvite(code))
      meta.push(copy)
    }
    return this.row(
      name,
      meta,
      [
        this.button('Play', () => void this.join({ worldId: w.worldId }, name), 'mp-play'),
        this.button('Rename', () => {
          this.renaming = w
          this.showPanel('rename')
        }, 'mp-rename-btn'),
        this.button(w.pinned ? 'Unpin' : 'Pin', () => void this.togglePin(w), 'mp-pin')
      ],
      w.pinned
    )
  }

  /** a world a guest played on this device: Play, or take it off the list */
  private guestRow(w: GuestWorld) {
    const name = displayName(w)
    const target: WorldTarget = w.invite ? { worldId: w.worldId, invite: w.invite } : { worldId: w.worldId }
    return this.row(
      name,
      [this.idTag(w.worldId), ...this.diffTags(w), this.online(w), `played ${ago(w.at)}`],
      [
        this.button('Play', () => void this.join(target, name), 'mp-play'),
        this.button('Remove', () => {
          forgetWorld(w.worldId)
          this.guestWorlds = this.guestWorlds.filter(g => g.worldId !== w.worldId)
          this.renderList()
        }, 'mp-pin')
      ]
    )
  }

  private browseRow(w: WorldInfo) {
    const mine = this.mine.find(m => m.worldId === w.worldId)
    const name = displayName({ ...w, nickname: mine?.nickname })
    return this.row(name, [this.idTag(w.worldId), ...this.diffTags(w), this.online(w)], [this.button('Play', () => void this.join({ worldId: w.worldId }, name), 'mp-play')], !!mine?.pinned)
  }

  // ------------------------------------------------------------ Join Friend

  private async loadFriends() {
    const gen = this.generation
    this.friendList.textContent = ''
    const say = (text: string) => {
      const el = document.createElement('div')
      el.className = 'worlds-empty'
      el.textContent = text
      this.friendList.appendChild(el)
    }
    if (!boxity.getUser()) return say('Sign in with Bloxity to see your friends.')
    say('Looking for friends...')
    const friends = await boxity.getFriends()
    // friends in this game; Boxity's presence carries the room they are in
    const here = friends.filter(f => {
      const p = f.presence
      return p && p.status !== 'offline' && (p.gameSlug === GAME_SLUG || p.currentGame === GAME_SLUG)
    })
    const rooms = here.map(f => f.presence?.currentRoom).filter((r): r is string => !!r)
    let map = new Map<string, WorldInfo & { roomId: string }>()
    if (rooms.length) {
      try {
        const r = await roomWorlds(rooms)
        map = new Map(r.rooms.map(x => [x.roomId, x]))
        this.maxOnline = r.maxOnline
      } catch (e) {
        if (gen !== this.generation) return
        this.friendList.textContent = ''
        return say(this.why(e))
      }
    }
    if (gen !== this.generation || this.panel !== 'friends') return
    this.friendList.textContent = ''
    const rows: FriendRow[] = here.map(f => ({ name: f.displayName || f.username, world: f.presence?.currentRoom ? map.get(f.presence.currentRoom) ?? null : null }))
    if (!rows.length) return say('None of your friends are playing right now.')
    // friends in a world first
    rows.sort((a, b) => Number(!!b.world) - Number(!!a.world) || a.name.localeCompare(b.name))
    for (const f of rows) {
      if (!f.world) {
        this.friendList.appendChild(this.row(f.name, ['playing, not in a multiplayer world'], []))
        continue
      }
      const w = f.world
      const mine = this.mine.find(m => m.worldId === w.worldId)
      const worldName = displayName({ ...w, nickname: mine?.nickname })
      this.friendList.appendChild(
        this.row(f.name, [`in ${worldName}`, this.idTag(w.worldId), ...this.diffTags(w), this.online(w)], [this.button('Join', () => void this.join({ worldId: w.worldId }, worldName), 'mp-join-friend')])
      )
    }
  }
}
