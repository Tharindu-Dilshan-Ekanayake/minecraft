import type Saves from '../../saves'
import { cleanWorldName, type WorldMeta } from '../../saves'

const MAX_NAME = 32

const playTime = (s: number) => {
  const m = Math.floor(s / 60)
  if (m < 60) return `${m} minute${m === 1 ? '' : 's'}`
  const h = Math.floor(m / 60)
  return `${h} hour${h === 1 ? '' : 's'} ${m % 60} min`
}

/**
 * Select World (single player): the player's own worlds on this device (per
 * Bloxity account; guests have their own) with picture, last played date and
 * play time; play, create (name + optional seed), rename or delete (asks first).
 */
export default class WorldsScreen {
  /** scope: whose worlds ("user:<id>" / "guest"); who: a name for the subtitle (null = guest) */
  constructor(saves: Saves, scope: () => string, who: () => string | null) {
    this.saves = saves
    this.scope = scope
    this.who = who
    this.root.className = 'worlds-screen hidden'
    this.root.innerHTML = `
      <div class="worlds-title">Select World</div>
      <div class="worlds-sub">Your worlds are saved on this device</div>
      <div class="worlds-box">
        <div class="worlds-list"></div>
        <div class="worlds-create hidden">
          <div class="worlds-title small">Create New World</div>
          <label>World Name<input class="worlds-name" maxlength="${MAX_NAME}" /></label>
          <label>Seed (optional)<input class="worlds-seed" maxlength="40" placeholder="Leave empty for a random world" /></label>
          <div class="worlds-mode">Game Mode: Survival</div>
        </div>
        <div class="worlds-confirm hidden">
          <div class="worlds-title small">Delete this world?</div>
          <div class="worlds-confirm-text"></div>
        </div>
        <div class="worlds-rename hidden">
          <div class="worlds-title small">Rename World</div>
          <label>World Name<input class="worlds-rename-name" maxlength="${MAX_NAME}" /></label>
        </div>
      </div>
      <div class="worlds-hint">Select a world and click Play Selected World</div>
      <div class="worlds-buttons main">
        <button class="button w-play">Play Selected World</button>
        <button class="button w-new">Create New World</button>
        <button class="button w-rename">Rename</button>
        <button class="button w-delete">Delete</button>
        <button class="button w-cancel wide">Cancel</button>
      </div>
      <div class="worlds-buttons rename hidden">
        <button class="button w-rename-ok">Rename</button>
        <button class="button w-rename-back">Back</button>
      </div>
      <div class="worlds-buttons create hidden">
        <button class="button w-create">Create</button>
        <button class="button w-back">Back</button>
      </div>
      <div class="worlds-buttons confirm hidden">
        <button class="button w-really">Delete</button>
        <button class="button w-keep">Cancel</button>
      </div>`
    document.body.appendChild(this.root)
    const q = <T extends HTMLElement>(s: string) => this.root.querySelector(s) as T
    this.list = q('.worlds-list')
    this.nameInput = q('.worlds-name')
    this.seedInput = q('.worlds-seed')
    this.playBtn = q('.w-play')
    this.deleteBtn = q('.w-delete')
    this.renameBtn = q('.w-rename')
    this.renameInput = q('.worlds-rename-name')
    this.subEl = q('.worlds-sub')

    q('.w-play').addEventListener('click', () => this.playSelected())
    q('.w-new').addEventListener('click', () => this.showCreate())
    q('.w-delete').addEventListener('click', () => this.showConfirm())
    q('.w-cancel').addEventListener('click', () => {
      this.close()
      this.onCancel?.()
    })
    q('.w-create').addEventListener('click', () => this.create())
    q('.w-back').addEventListener('click', () => this.showList())
    q('.w-really').addEventListener('click', () => void this.deleteSelected())
    q('.w-keep').addEventListener('click', () => this.showList())
    q('.w-rename').addEventListener('click', () => this.showRename())
    q('.w-rename-ok').addEventListener('click', () => void this.renameSelected())
    q('.w-rename-back').addEventListener('click', () => this.showList())
    this.renameInput.addEventListener('keydown', e => e.key === 'Enter' && void this.renameSelected())
    for (const input of [this.nameInput, this.seedInput]) input.addEventListener('keydown', e => e.key === 'Enter' && this.create())
  }

  saves: Saves
  scope: () => string
  who: () => string | null
  renameBtn: HTMLButtonElement
  renameInput: HTMLInputElement
  subEl: HTMLElement
  root = document.createElement('div')
  list: HTMLElement
  nameInput: HTMLInputElement
  seedInput: HTMLInputElement
  playBtn: HTMLButtonElement
  deleteBtn: HTMLButtonElement
  isOpen = false
  worlds: WorldMeta[] = []
  selected = ''
  onPlay: ((meta: WorldMeta) => void) | null = null
  onCreate: ((name: string, seed: string) => void) | null = null
  onCancel: (() => void) | null = null

  async open() {
    this.isOpen = true
    this.root.classList.remove('hidden')
    this.showList()
    await this.refresh()
  }

  /** load this account's worlds again (opened, or the player signed in / out meanwhile) */
  async refresh() {
    if (!this.isOpen) return
    const scope = this.scope()
    const who = this.who()
    this.subEl.textContent = who ? `${who}'s worlds, saved on this device` : 'Guest worlds, saved on this device (sign in to Bloxity to keep your own)'
    this.list.textContent = 'Loading...'
    const worlds = await this.saves.list(scope)
    // the account may have changed while loading: only the latest answer counts
    if (scope !== this.scope()) return
    this.worlds = worlds
    if (!this.worlds.some(w => w.id === this.selected)) this.selected = this.worlds[0]?.id ?? ''
    this.renderList()
  }

  close() {
    this.isOpen = false
    this.root.classList.add('hidden')
  }

  private mode(m: 'main' | 'create' | 'confirm' | 'rename') {
    this.root.querySelector('.worlds-list')!.classList.toggle('hidden', m !== 'main')
    this.root.querySelector('.worlds-create')!.classList.toggle('hidden', m !== 'create')
    this.root.querySelector('.worlds-confirm')!.classList.toggle('hidden', m !== 'confirm')
    this.root.querySelector('.worlds-rename')!.classList.toggle('hidden', m !== 'rename')
    this.root.querySelector('.worlds-buttons.main')!.classList.toggle('hidden', m !== 'main')
    this.root.querySelector('.worlds-buttons.create')!.classList.toggle('hidden', m !== 'create')
    this.root.querySelector('.worlds-buttons.confirm')!.classList.toggle('hidden', m !== 'confirm')
    this.root.querySelector('.worlds-buttons.rename')!.classList.toggle('hidden', m !== 'rename')
    this.root.querySelector('.worlds-hint')!.classList.toggle('hidden', m !== 'main')
  }

  private showList() {
    this.mode('main')
    this.renderList()
  }

  private showCreate() {
    this.mode('create')
    let n = 1
    const names = new Set(this.worlds.map(w => w.name))
    while (names.has(n === 1 ? 'New World' : `New World (${n})`)) n++
    this.nameInput.value = n === 1 ? 'New World' : `New World (${n})`
    this.seedInput.value = ''
    this.nameInput.focus()
    this.nameInput.select()
  }

  private showConfirm() {
    const w = this.worlds.find(x => x.id === this.selected)
    if (!w) return
    this.mode('confirm')
    this.root.querySelector('.worlds-confirm-text')!.textContent = `'${w.name}' will be lost forever (a long time!)`
  }

  private showRename() {
    const w = this.worlds.find(x => x.id === this.selected)
    if (!w) return
    this.mode('rename')
    this.renameInput.value = w.name
    this.renameInput.focus()
    this.renameInput.select()
  }

  private async renameSelected() {
    const w = this.worlds.find(x => x.id === this.selected)
    if (!w) return
    const updated = await this.saves.rename(w.id, this.renameInput.value, this.scope())
    if (updated) w.name = updated.name
    this.showList()
  }

  private create() {
    const name = cleanWorldName(this.nameInput.value)
    this.close()
    this.onCreate?.(name, this.seedInput.value)
  }

  private playSelected() {
    const w = this.worlds.find(x => x.id === this.selected)
    if (!w) return
    this.close()
    this.onPlay?.(w)
  }

  private async deleteSelected() {
    const id = this.selected
    await this.saves.remove(id, this.scope())
    this.worlds = this.worlds.filter(w => w.id !== id)
    this.selected = this.worlds[0]?.id ?? ''
    this.showList()
  }

  private renderList() {
    this.list.textContent = ''
    this.playBtn.disabled = !this.selected
    this.deleteBtn.disabled = !this.selected
    this.renameBtn.disabled = !this.selected
    if (!this.worlds.length) {
      const empty = document.createElement('div')
      empty.className = 'worlds-empty'
      empty.textContent = 'No worlds yet. Click Create New World to start one.'
      this.list.appendChild(empty)
      return
    }
    for (const w of this.worlds) {
      const row = document.createElement('div')
      row.className = `worlds-row${w.id === this.selected ? ' selected' : ''}`
      const img = document.createElement('div')
      img.className = 'worlds-thumb'
      if (w.thumb) img.style.backgroundImage = `url("${w.thumb}")`
      const text = document.createElement('div')
      text.className = 'worlds-text'
      const name = document.createElement('div')
      name.className = 'worlds-name-line'
      name.textContent = w.name
      const played = document.createElement('div')
      played.textContent = `Last played: ${new Date(w.lastPlayed).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}`
      const mode = document.createElement('div')
      mode.textContent = `Survival Mode · Total time: ${playTime(w.playTime)}`
      text.append(name, played, mode)
      row.append(img, text)
      row.addEventListener('click', () => {
        this.selected = w.id
        this.renderList()
      })
      row.addEventListener('dblclick', () => {
        this.selected = w.id
        this.playSelected()
      })
      this.list.appendChild(row)
    }
  }
}
