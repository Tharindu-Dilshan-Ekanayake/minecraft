/**
 * Invite a friend (server/src/sim/refer.ts): the player's friend code to share (Boxity's link carrying
 * it, the code itself to copy), what it brought (friends, jade), and a box for a friend's code. Signed
 * out: Boxity's sign-in, as the code needs an account. Opened from the title's gift button and the
 * pause menu. A code that came with an invite link (?ref=) waits on this device until it is used.
 */
import { FRIEND_ITEM, FRIEND_JADE } from '../../../../server/src/sim/refer.ts'
import { boxity } from '../../bloxity'
import { ApiError, referInfo, referUse, type ReferInfo, type ReferResult } from '../../network/api'
import { renderSlot } from '../hotbar'

const REF_KEY = 'minebuild-ref'
const CODE_RE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/

/** a code as typed: small letters, spaces and dashes are fine */
const cleanCode = (v: string) => v.toUpperCase().replace(/[\s-]/g, '')

/** the friend code an invite link brought to this device ('' none) */
export const pendingRef = () => {
  try {
    return localStorage.getItem(REF_KEY) ?? ''
  } catch {
    return ''
  }
}
const setPendingRef = (code: string) => {
  try {
    if (code) localStorage.setItem(REF_KEY, code)
    else localStorage.removeItem(REF_KEY)
  } catch {
    /* no storage: the code can still be typed */
  }
}

/** an invite link opened the game (?ref=CODE): keep its code until the player is signed in to use it */
export const keepRefFromUrl = () => {
  try {
    const code = cleanCode(new URLSearchParams(location.search).get('ref') ?? '')
    if (CODE_RE.test(code)) setPendingRef(code)
  } catch {
    /* no address to read */
  }
}

const RESULT_TEXT: Record<ReferResult, string> = {
  ok: `Done! You and your friend each get ${FRIEND_JADE} Jade.`,
  own: 'That is your own code: send it to a friend!',
  mutual: 'You invited this friend, so their code cannot pay you back. Try another friend’s code.',
  used: 'You used a friend’s code already (one per account).',
  unknown: 'No player has that code. Check the letters and try again.'
}

export default class InviteUI {
  private root = document.createElement('div')
  private panel: HTMLElement
  private info: ReferInfo | null = null
  private loading = 0
  private failed = false
  private status = ''
  private busy = false
  /** opened or closed (the platform's screen) */
  onToggle: ((open: boolean) => void) | null = null
  /** a friend's code went through: jade waits (the game hands it out where it can) */
  onUsed: (() => void) | null = null
  private toast: (text: string, ms?: number) => void
  /** in a multiplayer world now: the link takes the friend into it too */
  private inRoom: () => boolean

  constructor(opts: { toast: (text: string, ms?: number) => void; inRoom: () => boolean }) {
    this.toast = opts.toast
    this.inRoom = opts.inRoom
    this.root.className = 'invite hidden'
    this.root.setAttribute('role', 'dialog')
    this.root.setAttribute('aria-modal', 'true')
    this.root.setAttribute('aria-label', 'Invite a friend')
    this.root.innerHTML = `<div class="invite-panel"></div>`
    this.panel = this.root.querySelector('.invite-panel')!
    // a click outside the panel closes it
    this.root.addEventListener('click', e => {
      if (e.target === this.root) this.close()
    })
    window.addEventListener('keydown', e => {
      if (e.key === 'Escape' && this.isOpen) {
        e.preventDefault()
        this.close()
      }
    })
    document.body.appendChild(this.root)
  }

  get isOpen() {
    return !this.root.classList.contains('hidden')
  }

  open() {
    this.status = ''
    this.root.classList.remove('hidden')
    this.onToggle?.(true)
    this.render()
    void this.load()
  }

  close() {
    if (!this.isOpen) return
    this.root.classList.add('hidden')
    this.onToggle?.(false)
  }

  /** signed in (now or at start) with a code from an invite link waiting: use it, once */
  async usePending() {
    const code = pendingRef()
    if (!code || !boxity.getToken() || this.busy) return
    this.busy = true
    try {
      const { result } = await referUse(code)
      setPendingRef('')
      if (result === 'ok') {
        this.toast(`A friend invited you: ${FRIEND_JADE} Jade for you both!`, 4200)
        this.onUsed?.()
        this.info = null
      }
    } catch (e) {
      // not reachable now: tried again next time; refused (signed out): kept for the sign-in
      if (e instanceof ApiError && e.kind === 'error') setPendingRef('')
    } finally {
      this.busy = false
    }
  }

  private async load() {
    if (!boxity.getToken()) return
    const ask = ++this.loading
    this.failed = false
    try {
      const info = await referInfo()
      if (ask !== this.loading) return
      this.info = info
    } catch {
      if (ask !== this.loading) return
      this.failed = !this.info
    }
    if (this.isOpen) this.render()
  }

  private render() {
    const signedIn = !!boxity.getToken()
    const info = signedIn ? this.info : null
    const head = `<button class="guide-x invite-x" type="button" aria-label="Close">&#10005;</button><small>Invite a friend</small><h2 class="invite-title">You both get ${FRIEND_JADE} Jade</h2><div class="invite-gift"><div class="item invite-jade"></div><span>+</span><div class="item invite-jade"></div></div>`
    let body: string
    if (!signedIn) {
      const ref = pendingRef()
      body =
        `<p class="invite-how">Sign in to Bloxity to get your own friend code. Share it: when a friend signs in and enters it, you each get ${FRIEND_JADE} Jade.</p>` +
        (ref ? `<p class="invite-note">A friend invited you! Sign in and your ${FRIEND_JADE} Jade are waiting.</p>` : '') +
        `<button class="button invite-signin" type="button">Sign in</button>`
    } else if (!info) {
      body = this.failed
        ? `<p class="invite-how">Could not reach the server.</p><button class="button invite-retry" type="button">Try again</button>`
        : `<p class="invite-how invite-loading">Getting your friend code…</p>`
    } else {
      const share = typeof navigator.share === 'function'
      body =
        `<p class="invite-how">Share your link or code. When a friend signs in and enters it, you each get ${info.reward} Jade (up to ${info.maxFriends} friends).</p>` +
        `<div class="invite-code-row"><span>Your friend code</span><button class="invite-code" type="button" title="Copy the code">${info.code}</button></div>` +
        `<div class="invite-buttons">${share ? `<button class="button invite-share" type="button">Share link</button>` : ''}<button class="button invite-copy" type="button">Copy link</button></div>` +
        `<div class="invite-stats"><span><b>${info.friends}</b> ${info.friends === 1 ? 'friend' : 'friends'} joined</span><span><b>${info.earned}</b> Jade earned</span></div>` +
        (info.waiting > 0 ? `<p class="invite-note">${info.waiting} Jade waiting: it lands in your inventory in Survival or One Block.</p>` : '') +
        (info.usedCode
          ? ''
          : `<div class="invite-enter"><label for="invite-input">Got a friend’s code?</label><div class="invite-enter-row"><input id="invite-input" class="invite-input" maxlength="9" placeholder="ABC123" autocomplete="off" autocapitalize="characters" spellcheck="false" enterkeyhint="done" /><button class="button invite-use" type="button">Use</button></div></div>`) +
        `<p class="invite-status" aria-live="polite"></p>`
    }
    this.panel.innerHTML = head + body
    this.panel.querySelectorAll<HTMLElement>('.invite-jade').forEach(el => renderSlot(el, { id: FRIEND_ITEM, count: FRIEND_JADE }))
    const statusEl = this.panel.querySelector('.invite-status')
    if (statusEl) statusEl.textContent = this.status
    this.panel.querySelector('.invite-x')?.addEventListener('click', () => this.close())
    this.panel.querySelector('.invite-retry')?.addEventListener('click', () => {
      this.failed = false
      this.render()
      void this.load()
    })
    this.panel.querySelector('.invite-signin')?.addEventListener('click', async () => {
      if (!(await boxity.signIn())) return
      // signed in: the code from the link first, then this account's own code
      await this.usePending()
      this.info = null
      if (this.isOpen) {
        this.render()
        void this.load()
      }
    })
    if (!info) return
    this.panel.querySelector('.invite-code')?.addEventListener('click', () => void this.copy(info.code, 'Code copied'))
    this.panel.querySelector('.invite-copy')?.addEventListener('click', () => void this.copy(this.message(info.code), 'Invite link copied'))
    this.panel.querySelector('.invite-share')?.addEventListener('click', () => {
      const url = boxity.inviteLink(info.code, this.inRoom())
      navigator.share({ title: 'MineBuild', text: this.text(info.code), url }).catch(err => {
        // the player closed the sheet: nothing; the share sheet not allowed here: copy instead
        if ((err as Error)?.name !== 'AbortError') void this.copy(this.message(info.code), 'Invite link copied')
      })
    })
    const input = this.panel.querySelector<HTMLInputElement>('.invite-input')
    const use = this.panel.querySelector<HTMLButtonElement>('.invite-use')
    if (input && use) {
      // typed letters stay in the box (not the game's keys); Enter uses it, Esc closes
      input.addEventListener('keydown', e => {
        e.stopPropagation()
        if (e.key === 'Enter') use.click()
        if (e.key === 'Escape') this.close()
      })
      input.addEventListener('keyup', e => e.stopPropagation())
      use.addEventListener('click', () => void this.use(input, use))
    }
  }

  /** what is shared: a line with the code, and the link */
  private text(code: string) {
    return `Play MineBuild with me! Use my friend code ${code} and we both get ${FRIEND_JADE} Jade.`
  }

  private message(code: string) {
    return `${this.text(code)} ${boxity.inviteLink(code, this.inRoom())}`
  }

  private async use(input: HTMLInputElement, btn: HTMLButtonElement) {
    const code = cleanCode(input.value)
    // (looked up each time: the panel is drawn again once the code went through)
    const say = (text: string, good = false) => {
      this.status = text
      const el = this.panel.querySelector('.invite-status')
      if (!el) return
      el.textContent = text
      el.classList.toggle('good', good)
    }
    if (!CODE_RE.test(code)) return say('A friend code is 6 letters and numbers, like K7QX2M.')
    if (this.busy) return
    this.busy = true
    btn.disabled = true
    say('Checking…')
    try {
      const { result } = await referUse(code)
      if (result === 'ok') {
        setPendingRef('')
        this.onUsed?.()
        this.status = RESULT_TEXT.ok
        await this.load()
        say(RESULT_TEXT.ok, true)
        return
      }
      say(RESULT_TEXT[result] ?? RESULT_TEXT.unknown)
    } catch (e) {
      say(e instanceof ApiError && e.kind === 'offline' ? 'Could not reach the server. Try again.' : e instanceof ApiError && /too many/.test(e.message) ? 'Too many tries: wait a minute.' : 'That did not work. Try again.')
    } finally {
      this.busy = false
      btn.disabled = false
    }
  }

  /** onto the clipboard (an embedded page may not be allowed: the old way, then a note) */
  private async copy(text: string, done: string) {
    try {
      await navigator.clipboard.writeText(text)
      this.toast(done, 2000)
      return
    } catch {
      /* the old way below */
    }
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0'
    document.body.appendChild(area)
    area.select()
    let ok = false
    try {
      ok = document.execCommand('copy')
    } catch {
      ok = false
    }
    area.remove()
    this.toast(ok ? done : 'Copy did not work here: write the code down', 2600)
  }
}

