import { boxity } from '../../bloxity'
import { ApiError, difficultyOfListed, displayName, modeOfWorld, myWorlds, parseWorldCode, reserveWorld, type MyWorld } from '../../network/api'
import type { WorldTarget } from '../../network'
import type { GameMode } from '../../saves'
import type { Difficulty } from '../../../../server/src/sim/difficulty.ts'

const MAX_NAME = 32

const esc = (s: string) => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)

/** a difficulty in a few words (the host card is small; Create World has the long text) */
const DIFFICULTY_SHORT: Record<Difficulty, string> = {
  normal: 'Monsters at night and in caves. Cannot be changed later.',
  peaceful: 'No monsters, raids or PvP; hunger stays full. Cannot be changed later.'
}

type Made = { worldId: string; invite: string; publicName: string }

/**
 * Private Server: play with friends only.
 * - Join a Server: the address a friend gave (W12-7KQ: world id + its invite secret). A member may
 *   type just the id.
 * - Host a Private World: Create New World saves a new survival world at once (the server hands out
 *   its address), the address shows, then Copy Code & Start Server copies it and joins. The world is
 *   never in Browse or Quick Play; only its creator, its members and people with the address get in.
 *   In game the address stays in the pause menu; signed in, also under Your Private Servers.
 * Every join goes through onJoin: the matchmaker with the world id, never a room picked by hand.
 */
export default class PrivateServerScreen {
  constructor() {
    this.root.className = 'worlds-screen ps-screen hidden'
    this.root.innerHTML = `
      <div class="worlds-title">Private Server</div>
      <div class="worlds-sub">Play with friends only: a private world is never listed, and only people with its address can join.</div>
      <div class="ps-cards">
        <div class="ps-card">
          <div class="worlds-title small">Join a Server</div>
          <div class="worlds-mode">Type the server address your friend gave you.</div>
          <label>Server Address<input class="ps-code" maxlength="16" placeholder="W12-7KQ" autocapitalize="characters" autocomplete="off" spellcheck="false" /></label>
          <button class="button ps-join">Join Server</button>
        </div>
        <div class="ps-or">or</div>
        <div class="ps-card">
          <div class="worlds-title small">Host a Private World</div>
          <div class="worlds-mode ps-host-mode">A new survival world, saved under its address. Share the address like a server address.</div>
          <label class="ps-name-row">World Name<input class="ps-name" maxlength="${MAX_NAME}" autocomplete="off" /></label>
          <div class="worlds-diff ps-diff">
            <div class="worlds-diff-pick">
              <button class="button w-diff normal" type="button">Normal</button>
              <button class="button w-diff peaceful" type="button">Peaceful</button>
            </div>
            <div class="worlds-diff-text"></div>
          </div>
          <button class="button ps-host">Create New World</button>
          <div class="ps-new hidden">
            <div class="ps-new-label">New server address</div>
            <div class="ps-new-code" title="Click to copy"></div>
            <button class="button ps-start">Copy Code &amp; Start Server</button>
          </div>
        </div>
      </div>
      <div class="ps-mine-head">Your Private Servers</div>
      <div class="worlds-box ps-mine"></div>
      <div class="mp-status ps-status"></div>
      <div class="worlds-buttons">
        <button class="button wide ps-back">Back</button>
      </div>`
    document.body.appendChild(this.root)
    const q = <T extends HTMLElement>(s: string) => this.root.querySelector(s) as T
    this.codeInput = q('.ps-code')
    this.nameInput = q('.ps-name')
    this.nameRow = q('.ps-name-row')
    this.diffBox = q('.ps-diff')
    q('.ps-diff .w-diff.normal').addEventListener('click', () => this.pickDifficulty('normal'))
    q('.ps-diff .w-diff.peaceful').addEventListener('click', () => this.pickDifficulty('peaceful'))
    this.mine = q('.ps-mine')
    this.status = q('.ps-status')
    this.joinBtn = q('.ps-join')
    this.hostBtn = q('.ps-host')
    this.startBtn = q('.ps-start')
    this.newBox = q('.ps-new')
    this.newCode = q('.ps-new-code')
    this.joinBtn.addEventListener('click', () => this.joinCode())
    this.hostBtn.addEventListener('click', () => void this.host())
    this.startBtn.addEventListener('click', () => void this.start())
    this.newCode.addEventListener('click', () => this.made && void this.copy(this.made.invite))
    this.codeInput.addEventListener('keydown', e => e.key === 'Enter' && this.joinCode())
    this.nameInput.addEventListener('keydown', e => e.key === 'Enter' && void this.host())
    // addresses are capitals and digits: show them as typed would be read
    this.codeInput.addEventListener('input', () => {
      const v = this.codeInput.value.toUpperCase().replace(/[^A-Z0-9-]/g, '')
      if (v !== this.codeInput.value) this.codeInput.value = v
    })
    this.mine.addEventListener('click', e => {
      const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-act]')
      if (!btn) return
      const w = this.worlds.find(x => x.worldId === btn.dataset.id)
      if (!w) return
      if (btn.dataset.act === 'copy' && w.invite) void this.copy(w.invite)
      else if (btn.dataset.act === 'play') void this.join({ worldId: w.worldId, ...(w.invite ? { invite: w.invite.split('-')[1] } : {}) }, displayName(w))
    })
    q('.ps-back').addEventListener('click', () => {
      this.close()
      this.onBack?.()
    })
  }

  root = document.createElement('div')
  isOpen = false
  private codeInput: HTMLInputElement
  private nameInput: HTMLInputElement
  private nameRow: HTMLElement
  private diffBox: HTMLElement
  /** the new Survival server's difficulty (its maker's choice, for good) */
  private newDifficulty: Difficulty = 'normal'
  private mine: HTMLElement
  private status: HTMLElement
  private joinBtn: HTMLButtonElement
  private hostBtn: HTMLButtonElement
  private startBtn: HTMLButtonElement
  private newBox: HTMLElement
  private newCode: HTMLElement
  /** the private server just made here (its address shows until it is started) */
  private made: Made | null = null
  private worlds: MyWorld[] = []
  private joining = false
  private creating = false
  /** bumped on close: answers that arrive later are dropped */
  private generation = 0

  /** join a world (the UI runs the matchmaker join) */
  onJoin: ((target: WorldTarget, label: string) => Promise<unknown>) | null = null
  onBack: (() => void) | null = null
  /** the game mode chosen on the title: new servers are made in it, the list shows its servers */
  gameMode: () => GameMode = () => 'survival'

  open() {
    this.isOpen = true
    const mode = this.gameMode()
    ;(this.root.querySelector('.ps-host-mode') as HTMLElement).textContent =
      mode === 'creative'
        ? 'A new creative world (every block, nothing runs out), saved under its address. Share the address like a server address.'
        : mode === 'oneblock'
          ? 'A new One Block world (an island each, in the void), saved under its address. Share the address like a server address.'
          : 'A new survival world, saved under its address. Share the address like a server address.'
    this.root.classList.remove('hidden')
    this.setStatus('')
    this.codeInput.value = ''
    const who = boxity.getUser()?.username ?? boxity.getGuest()?.username ?? ''
    this.nameInput.value = (who ? `${who}'s Server` : 'My Server').slice(0, MAX_NAME)
    this.pickDifficulty('normal')
    this.showMade(null)
    void this.refresh()
  }

  /** Normal / Peaceful for a new Survival server: its button lit, a line on what it means */
  private pickDifficulty(d: Difficulty) {
    this.newDifficulty = d
    this.diffBox.querySelectorAll('.w-diff').forEach(b => b.classList.toggle('selected', b.classList.contains(d)))
    ;(this.diffBox.querySelector('.worlds-diff-text') as HTMLElement).textContent = DIFFICULTY_SHORT[d]
  }

  close() {
    this.isOpen = false
    this.generation++
    this.root.classList.add('hidden')
  }

  setStatus(text: string, error = false) {
    this.status.textContent = text
    this.status.classList.toggle('error', error)
  }

  /** the player's private servers (signed in): the ones they made (with the address) and joined */
  async refresh() {
    const gen = this.generation
    if (!boxity.getToken()) {
      this.worlds = []
      this.mine.innerHTML = `<div class="worlds-empty">Sign in to Bloxity to keep a list of your servers here. As a guest, note your server's address when you create it.</div>`
      return
    }
    if (!this.worlds.length) this.mine.innerHTML = `<div class="worlds-empty">Loading...</div>`
    try {
      const list = await myWorlds()
      if (gen !== this.generation) return
      this.worlds = list.worlds.filter(w => w.private && modeOfWorld(w) === this.gameMode())
      this.render()
    } catch (e) {
      if (gen !== this.generation) return
      this.mine.innerHTML = `<div class="worlds-empty">${e instanceof ApiError && e.kind === 'offline' ? 'Could not reach the server' : 'Your servers could not be loaded'}</div>`
    }
  }

  private render() {
    if (!this.worlds.length) {
      this.mine.innerHTML = `<div class="worlds-empty">No private servers yet. Host one, or join a friend's with its address.</div>`
      return
    }
    this.mine.innerHTML = this.worlds
      .map(w => {
        const online = w.online ? `<span class="mp-online">${w.online} online</span>` : '<span>nobody online</span>'
        const level =
          modeOfWorld(w) !== 'survival'
            ? ''
            : difficultyOfListed(w) === 'peaceful'
              ? '<span class="mp-sep">  ·  </span><span class="mp-tag mp-peaceful">Peaceful</span>'
              : '<span class="mp-sep">  ·  </span><span class="mp-tag mp-normal">Normal</span>'
        const address = w.invite
          ? `<span class="ps-address">${esc(w.invite)}</span> <button class="mp-copy" data-act="copy" data-id="${esc(w.worldId)}">Copy</button>`
          : `<span class="mp-id">${esc(w.worldId)}</span> <span>(member)</span>`
        return `<div class="mp-row">
          <div class="worlds-text">
            <div class="worlds-name-line">${esc(displayName(w))}</div>
            <div class="mp-meta">${address}${level}<span class="mp-sep">  ·  </span>${online}</div>
          </div>
          <div class="mp-actions"><button class="button mp-btn" data-act="play" data-id="${esc(w.worldId)}">Play</button></div>
        </div>`
      })
      .join('')
  }

  private joinCode() {
    const code = parseWorldCode(this.codeInput.value)
    if (!code) {
      this.setStatus('Type a server address like W12-7KQ', true)
      this.codeInput.focus()
      return
    }
    void this.join(code, code.invite ? `${code.worldId}-${code.invite}` : code.worldId)
  }

  /** Create New World: the server saves it now and hands out its address */
  private async host() {
    if (this.joining || this.creating) return
    const name = this.nameInput.value.replace(/[<>]/g, '').trim().slice(0, MAX_NAME) || 'My Server'
    this.creating = true
    this.hostBtn.disabled = true
    this.setStatus('Creating your server...')
    const gen = this.generation
    try {
      const mode = this.gameMode()
      const made = await reserveWorld(name, mode, mode === 'survival' ? this.newDifficulty : 'normal')
      if (gen !== this.generation) return
      this.showMade(made)
      this.setStatus('Your server is ready: share its address, then start it.')
    } catch (e) {
      if (gen !== this.generation) return
      this.setStatus(e instanceof ApiError && e.kind === 'offline' ? 'Could not reach the server' : e instanceof Error ? e.message : 'Something went wrong', true)
    } finally {
      this.creating = false
      this.hostBtn.disabled = false
    }
  }

  private showMade(made: Made | null) {
    this.made = made
    this.newBox.classList.toggle('hidden', !made)
    this.hostBtn.classList.toggle('hidden', !!made)
    this.nameRow.classList.toggle('hidden', !!made)
    // only Survival has a difficulty, and only until the server is made
    this.diffBox.classList.toggle('hidden', !!made || this.gameMode() !== 'survival')
    this.newCode.textContent = made?.invite ?? ''
  }

  /** Copy Code & Start Server */
  private async start() {
    const m = this.made
    if (!m) return
    await this.copy(m.invite)
    void this.join({ worldId: m.worldId, invite: m.invite.split('-')[1] }, `${m.publicName} (${m.invite})`)
  }

  private async copy(address: string) {
    try {
      await navigator.clipboard.writeText(address)
      this.setStatus(`Address ${address} copied. Friends type it under Join a Server.`)
    } catch {
      this.setStatus(`Server address: ${address}`)
    }
  }

  private async join(target: WorldTarget, label: string) {
    if (this.joining || !this.onJoin) return
    this.joining = true
    this.joinBtn.disabled = this.hostBtn.disabled = this.startBtn.disabled = true
    this.setStatus(`Connecting to ${label}...`)
    try {
      await this.onJoin(target, label)
    } finally {
      this.joining = false
      this.joinBtn.disabled = this.hostBtn.disabled = this.startBtn.disabled = false
    }
  }
}
