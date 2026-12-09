import type Saves from '../../saves'
import { backupFileName, cleanWorldName, difficultyOfWorld, downloadFile, modeName, modeOf, type GameMode } from '../../saves'
import type CloudSaves from '../../saves/cloud'
import type { ListedWorld } from '../../saves/cloud'
import { ONEBLOCK_OPEN, ONEBLOCK_SP } from '../../features'
import { difficultyName, type Difficulty } from '../../../../server/src/sim/difficulty.ts'

/** the modes a player can choose on the title (each has its own list here) */
// (One Block is played online only: no list here; ONEBLOCK_SP)
const OPEN_MODES: GameMode[] = ONEBLOCK_OPEN && ONEBLOCK_SP ? ['survival', 'creative', 'oneblock'] : ['survival', 'creative']

/** what a difficulty means, under its buttons (Create New World; the multiplayer create panel too) */
export const DIFFICULTY_TEXT: Record<Difficulty, string> = {
  normal: 'Monsters come out at night and in caves; keep yourself fed',
  peaceful: 'No monsters or raids, and players cannot hurt each other; hunger stays full, health comes back. The Void Wyrm still fights; some monster drops cannot be found'
}
/** a world's mode as its list row shows it: "Survival Mode (Peaceful)", "Creative Mode" */
export const modeLine = (w: { mode?: unknown; difficulty?: unknown }) => {
  const mode = modeOf(w)
  return mode === 'survival' ? `Survival Mode (${difficultyName(difficultyOfWorld(w))})` : `${modeName(mode)} Mode`
}

const MAX_NAME = 32

const playTime = (s: number) => {
  const m = Math.floor(s / 60)
  if (m < 60) return `${m} minute${m === 1 ? '' : 's'}`
  const h = Math.floor(m / 60)
  return `${h} hour${h === 1 ? '' : 's'} ${m % 60} min`
}

/**
 * My World (opened by Single Player on the title): the player's own worlds on this device (per Bloxity account,
 * with the device's guest worlds too) of the mode chosen on the title only (Survival, Creative and One Block
 * each have their own list; its name is by the title), newest first, each with its picture, last played
 * date, mode and play time; play, create (name, optional seed, the mode), rename, delete (asks first), back
 * up to a file and import one. Everything is on the device (IndexedDB): it all works with no internet.
 * The other modes' worlds are a tap away (a line says how many, a button opens that mode's list); worlds
 * of another account are kept but not shown (a line says how many).
 * Signed in, the account keeps the worlds too (saves/cloud.ts): the list also shows the account's worlds
 * this device does not have yet ("In your account": Play gets it first), and a delete or rename is the
 * account's too (every device).
 */
export default class WorldsScreen {
  /** scope: whose worlds ("user:<id>" / "guest"); who: a name for the subtitle (null = guest) */
  /** gameMode: the mode chosen on the title (a new world starts in it unless the player picks the other) */
  constructor(saves: Saves, scope: () => string, who: () => string | null, gameMode: () => GameMode = () => 'survival') {
    this.saves = saves
    this.scope = scope
    this.who = who
    this.gameMode = gameMode
    this.root.className = 'worlds-screen hidden'
    this.root.innerHTML = `
      <div class="worlds-title">My World <span class="worlds-tag"></span></div>
      <div class="worlds-sub">Your worlds are saved on this device</div>
      <div class="worlds-elsewhere hidden"></div>
      <div class="worlds-others hidden"></div>
      <div class="worlds-offline hidden">You are offline. Your worlds still work: play on!</div>
      <div class="worlds-box">
        <div class="worlds-list"></div>
        <div class="worlds-create hidden">
          <div class="worlds-title small">Create New World</div>
          <label>World Name<input class="worlds-name" maxlength="${MAX_NAME}" /></label>
          <label>Seed (optional)<input class="worlds-seed" maxlength="40" placeholder="Leave empty for a random world" /></label>
          <div class="worlds-mode-label">Game Mode</div>
          <div class="worlds-mode-pick${ONEBLOCK_SP ? ' three' : ''}">
            <button class="button w-mode survival" type="button">Survival</button>
            <button class="button w-mode creative" type="button">Creative</button>
            ${ONEBLOCK_SP ? `<button class="button w-mode oneblock" type="button"${ONEBLOCK_OPEN ? '' : ' disabled title="Coming soon"'}>${ONEBLOCK_OPEN ? 'One Block' : 'One Block <small>Soon</small>'}</button>` : ''}
          </div>
          <div class="worlds-mode"></div>
          <div class="worlds-diff">
            <div class="worlds-mode-label">Difficulty <small>(it cannot be changed later)</small></div>
            <div class="worlds-diff-pick">
              <button class="button w-diff normal" type="button">Normal</button>
              <button class="button w-diff peaceful" type="button">Peaceful</button>
            </div>
            <div class="worlds-diff-text"></div>
          </div>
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
        <button class="button w-backup" title="Download the selected world as a file, to keep it safe or play it on another device">Backup</button>
        <button class="button w-import" title="Add a world from a backup file">Import</button>
        <button class="button w-cancel wide">Cancel</button>
      </div>
      <input class="worlds-file hidden" type="file" accept=".json,application/json" />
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
    this.othersEl = q('.worlds-others')
    this.tagEl = q('.worlds-tag')
    this.elsewhereEl = q('.worlds-elsewhere')
    this.hintEl = q('.worlds-hint')
    this.backupBtn = q('.w-backup')
    const file = q<HTMLInputElement>('.worlds-file')

    q('.w-backup').addEventListener('click', () => void this.backupSelected())
    q('.w-import').addEventListener('click', () => {
      file.value = ''
      file.click()
    })
    file.addEventListener('change', () => {
      const f = file.files?.[0]
      if (f) void this.importFile(f)
    })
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
    q('.w-mode.survival').addEventListener('click', () => this.pickMode('survival'))
    q('.w-mode.creative').addEventListener('click', () => this.pickMode('creative'))
    this.root.querySelector('.w-mode.oneblock')?.addEventListener('click', () => this.pickMode('oneblock'))
    q('.w-diff.normal').addEventListener('click', () => this.pickDifficulty('normal'))
    q('.w-diff.peaceful').addEventListener('click', () => this.pickDifficulty('peaceful'))
    // online or not: a note that the worlds here never need the internet
    const net = () => q('.worlds-offline').classList.toggle('hidden', navigator.onLine)
    window.addEventListener('online', net)
    window.addEventListener('offline', net)
    net()
    this.renameInput.addEventListener('keydown', e => e.key === 'Enter' && void this.renameSelected())
    for (const input of [this.nameInput, this.seedInput]) input.addEventListener('keydown', e => e.key === 'Enter' && this.create())
  }

  saves: Saves
  scope: () => string
  who: () => string | null
  gameMode: () => GameMode
  renameBtn: HTMLButtonElement
  renameInput: HTMLInputElement
  subEl: HTMLElement
  root = document.createElement('div')
  list: HTMLElement
  nameInput: HTMLInputElement
  seedInput: HTMLInputElement
  playBtn: HTMLButtonElement
  deleteBtn: HTMLButtonElement
  backupBtn: HTMLButtonElement
  /** "N more worlds here belong to another account" (signed out, or someone else signed in) */
  othersEl: HTMLElement
  /** the list's mode, by the title */
  tagEl: HTMLElement
  /** the other modes' worlds: how many, a button to each mode's list */
  elsewhereEl: HTMLElement
  /** the line under the list: how to play, or what Backup / Import just did */
  hintEl: HTMLElement
  private hintTimer: ReturnType<typeof setTimeout> | null = null
  isOpen = false
  worlds: ListedWorld[] = []
  selected = ''
  /** the account's side (set by the ui): signed in, its worlds show here too */
  cloud: CloudSaves | null = null
  onPlay: ((meta: ListedWorld) => void) | null = null
  onCreate: ((name: string, seed: string, mode: GameMode, difficulty: Difficulty) => void) | null = null
  /** the mode a new world is made in (Create New World: the title's, or the one picked) */
  newMode: GameMode = 'survival'
  /** a new Survival world's difficulty (Normal unless Peaceful is picked; it is the world's for good) */
  newDifficulty: Difficulty = 'normal'
  onCancel: (() => void) | null = null
  /** another mode's list asked for (its button on the other modes' line, an import of that mode): the title's mode becomes it */
  onMode: ((mode: GameMode) => void) | null = null

  async open() {
    this.isOpen = true
    // it opens on the world played last (the top one)
    this.selected = ''
    this.root.classList.remove('hidden')
    this.plainHint()
    this.showList()
    await this.refresh()
    // signed in: the account's list side by side with this device's (worlds from other devices show)
    if (this.cloud?.on) {
      await this.cloud.sync(true)
      await this.refresh(true)
    }
  }

  /** load this account's worlds again (opened, the player signed in / out meanwhile, the account's list came); quiet: no "Loading..." */
  async refresh(quiet = false) {
    if (!this.isOpen) return
    const scope = this.scope()
    const who = this.who()
    const mode = this.gameMode()
    const cloud = this.cloud?.on ? this.cloud : null
    this.subEl.textContent = cloud
      ? `Your worlds are kept in your account${who ? ` (${who})` : ''} and on this device`
      : who
        ? `Your worlds are saved on this device (${who})`
        : 'Your worlds are saved on this device: sign in to keep them in your account too'
    this.tagEl.textContent = modeName(mode)
    this.tagEl.className = `worlds-tag ${mode}`
    if (!quiet) this.list.textContent = 'Loading...'
    const local = await this.saves.list(scope)
    const others = await this.saves.othersCount(scope)
    // the account (or the mode) may have changed while loading: only the latest answer counts
    if (scope !== this.scope() || mode !== this.gameMode()) return
    // and the account's worlds this device does not have yet (Play gets one first)
    const all: ListedWorld[] = [...local, ...(cloud?.accountOnly(local) ?? [])].sort((a, b) => b.lastPlayed - a.lastPlayed)
    // each mode its own list
    this.worlds = all.filter(w => modeOf(w) === mode)
    this.renderElsewhere(all, mode)
    if (!this.worlds.some(w => w.id === this.selected)) this.selected = this.worlds[0]?.id ?? ''
    // worlds of another account are kept, not shown: say so (signed out by the portal, they are still here)
    this.othersEl.classList.toggle('hidden', others === 0)
    this.othersEl.textContent =
      others === 0 ? '' : `${others} more world${others === 1 ? '' : 's'} on this device belong${others === 1 ? 's' : ''} to ${who ? 'another' : 'a signed-in'} account: sign in with it to see ${others === 1 ? 'it' : 'them'}`
    this.renderList()
  }

  /** the other modes' worlds on this device (One Block's only once it is out): how many, a button to each list */
  private renderElsewhere(all: ListedWorld[], mode: GameMode) {
    this.elsewhereEl.textContent = ''
    for (const m of OPEN_MODES) {
      if (m === mode) continue
      let n = 0
      for (const w of all) if (modeOf(w) === m) n++
      if (!n) continue
      const b = document.createElement('button')
      b.type = 'button'
      b.className = `worlds-switch ${m}`
      b.textContent = `${n} ${modeName(m)} world${n === 1 ? '' : 's'} \u25B8`
      b.addEventListener('click', () => this.showMode(m))
      this.elsewhereEl.append(b)
    }
    if (this.elsewhereEl.childElementCount) this.elsewhereEl.prepend('Also here: ')
    this.elsewhereEl.classList.toggle('hidden', !this.elsewhereEl.childElementCount)
  }

  /** another mode's list (the title's mode becomes it) */
  private async showMode(mode: GameMode) {
    this.onMode?.(mode)
    this.selected = ''
    this.plainHint()
    this.showList()
    await this.refresh()
  }

  /** the usual line under the list (a Backup / Import note belongs to the list it was made in) */
  private plainHint() {
    if (this.hintTimer) clearTimeout(this.hintTimer)
    this.hintTimer = null
    this.hintEl.textContent = 'Select a world and click Play Selected World'
  }

  /** a note in the line under the list (from the account's side too), then the usual hint again */
  note(text: string, ms = 5000) {
    this.say(text, ms)
  }

  /** a short note in the line under the list (Backup / Import), then the usual hint again */
  private say(text: string, ms = 5000) {
    this.hintEl.textContent = text
    this.hintTimer && clearTimeout(this.hintTimer)
    this.hintTimer = setTimeout(() => (this.hintEl.textContent = 'Select a world and click Play Selected World'), ms)
  }

  /** the selected world as a file (kept safe off the browser; Import brings it back here or on another device) */
  private async backupSelected() {
    const w = this.worlds.find(x => x.id === this.selected)
    if (!w) return
    // in the account only: this device gets it first
    if (w.remote) {
      this.say(`Getting '${w.name}' from your account...`, 60_000)
      if (!(await this.cloud?.pull(w.id))) return this.say(`'${w.name}' could not be got from your account: try again when you are online`, 7000)
      await this.refresh(true)
    }
    const blob = await this.saves.exportWorld(w.id, this.scope())
    if (!blob) return this.say(`'${w.name}' could not be read for a backup`)
    downloadFile(blob, backupFileName(w.name))
    this.say(`'${w.name}' downloaded as ${backupFileName(w.name)}: keep it safe, Import brings it back`, 7000)
  }

  /** a backup file as a new world in the list (selected, ready to play) */
  private async importFile(file: File) {
    const meta = await this.saves.importWorld(file, this.scope())
    if (!meta) return this.say(`'${file.name}' is not a MineBuild world backup (or this device would not keep it)`, 7000)
    // a world of another mode: that mode's list (One Block's not before it is out)
    const mode = modeOf(meta)
    if (mode !== this.gameMode() && OPEN_MODES.includes(mode)) this.onMode?.(mode)
    await this.refresh()
    if (!this.worlds.some(w => w.id === meta.id))
      return this.say(`'${meta.name}' imported: it is a ${modeName(mode)} world${mode === 'oneblock' ? ': One Block is played online (Quick Join)' : ''}`, 7000)
    this.selected = meta.id
    this.renderList()
    this.say(`'${meta.name}' imported (${modeName(mode)}): select it and click Play Selected World`, 7000)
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
    this.pickMode(this.gameMode())
    this.pickDifficulty('normal')
    this.seedInput.value = ''
    this.nameInput.focus()
    this.nameInput.select()
  }

  /** the mode for the new world: its button lit, a line on what it means (a difficulty only for Survival) */
  private pickMode(mode: GameMode) {
    this.newMode = mode
    this.root.querySelectorAll('.w-mode').forEach(b => b.classList.toggle('selected', b.classList.contains(mode)))
    ;(this.root.querySelector('.worlds-mode') as HTMLElement).textContent =
      mode === 'creative'
        ? 'Every block, nothing runs out, no damage, and you can fly'
        : mode === 'oneblock'
          ? 'One block in the void: break it, a new one comes. Grow an island, phase by phase'
          : 'Gather, craft and build; keep fed and survive the night'
    this.root.querySelector('.worlds-diff')!.classList.toggle('hidden', mode !== 'survival')
  }

  /** a new Survival world's difficulty: its button lit, what it means */
  private pickDifficulty(d: Difficulty) {
    this.newDifficulty = d
    this.root.querySelectorAll('.w-diff').forEach(b => b.classList.toggle('selected', b.classList.contains(d)))
    ;(this.root.querySelector('.worlds-diff-text') as HTMLElement).textContent = DIFFICULTY_TEXT[d]
  }

  private showConfirm() {
    const w = this.worlds.find(x => x.id === this.selected)
    if (!w) return
    this.mode('confirm')
    this.root.querySelector('.worlds-confirm-text')!.textContent = this.inAccount(w)
      ? `'${w.name}' will be lost forever, from this device and from your account on every device (a long time!)`
      : `'${w.name}' will be lost forever (a long time!)`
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
    if (w.remote) {
      // in the account only: renamed there (every device)
      const name = cleanWorldName(this.renameInput.value, w.name)
      if (await this.cloud?.rename(w.id, name)) w.name = name
      else this.say(`'${w.name}' could not be renamed in your account: try again when you are online`, 7000)
    } else {
      const updated = await this.saves.rename(w.id, this.renameInput.value, this.scope())
      if (updated) {
        w.name = updated.name
        // and in the account (offline: it goes up with the world)
        if (this.inAccount(w)) void this.cloud?.rename(w.id, updated.name)
      }
    }
    this.showList()
  }

  /** a world the account keeps (or may: one of this account's) */
  private inAccount(w: ListedWorld) {
    return !!this.cloud?.on && (!!w.remote || w.owner === this.scope())
  }

  private create() {
    const name = cleanWorldName(this.nameInput.value)
    this.close()
    this.onCreate?.(name, this.seedInput.value, this.newMode, this.newMode === 'survival' ? this.newDifficulty : 'normal')
  }

  private playSelected() {
    const w = this.worlds.find(x => x.id === this.selected)
    if (!w) return
    this.close()
    this.onPlay?.(w)
  }

  private async deleteSelected() {
    const id = this.selected
    const w = this.worlds.find(x => x.id === id)
    if (!w?.remote) await this.saves.remove(id, this.scope())
    // from the account too (every device; offline: once it is back)
    if (w && this.inAccount(w)) void this.cloud?.remove(id)
    this.worlds = this.worlds.filter(w => w.id !== id)
    this.selected = this.worlds[0]?.id ?? ''
    this.showList()
  }

  private renderList() {
    this.list.textContent = ''
    this.playBtn.disabled = !this.selected
    this.deleteBtn.disabled = !this.selected
    this.renameBtn.disabled = !this.selected
    this.backupBtn.disabled = !this.selected
    if (!this.worlds.length) {
      const empty = document.createElement('div')
      empty.className = 'worlds-empty'
      empty.textContent = `No ${modeName(this.gameMode())} worlds yet. Click Create New World to start one.`
      this.list.appendChild(empty)
      return
    }
    for (const w of this.worlds) {
      const row = document.createElement('div')
      row.className = `worlds-row${w.id === this.selected ? ' selected' : ''}${w.remote ? ' remote' : ''}`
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
      // where it is kept: in the account only (Play gets it), or in the account too
      const kept = w.remote ? 'In your account' : this.cloud?.on && w.cloudAt && !this.cloud.unsynced(w) ? 'Saved to your account' : ''
      if (kept) {
        const tag = document.createElement('span')
        tag.className = `worlds-cloud${w.remote ? ' remote' : ''}`
        tag.textContent = kept
        tag.title = w.remote ? 'Made or played on another device: Play gets it onto this one' : 'Every device signed in to your account has this world'
        played.append(' ', tag)
      }
      const mode = document.createElement('div')
      mode.textContent = `${modeLine(w)} · Total time: ${playTime(w.playTime)}`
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
