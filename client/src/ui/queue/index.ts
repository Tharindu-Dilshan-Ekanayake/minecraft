import { ApiError, queueJoin, queueLeave, type QueueStatus } from '../../network/api'
import type { WorldTarget } from '../../network'

/** how often the queue is asked (it also tells the server "still waiting") */
const POLL_MS = 5000

/**
 * Waiting for a seat in a full world. Members go first, then whoever came first.
 * - The panel shows the position and wait estimate with [Wait] [Play Single Player Meanwhile]
 *   [Visit Another World] [Leave Queue]. Wait / single player / visiting keep the place in the
 *   queue: a small badge shows it.
 * - When a seat frees up: "Your world has space! Join now?" (seat held for a short time;
 *   J or the button joins). The player always joins themselves: matchmaker, by world id.
 */
export default class QueueManager {
  constructor() {
    this.panel.className = 'busy-panel queue-panel hidden'
    this.panel.innerHTML = `
      <div class="busy-box">
        <div class="busy-title q-title"></div>
        <div class="busy-world q-place"></div>
        <div class="busy-next q-eta"></div>
        <div class="busy-buttons q-buttons">
          <button class="button q-wait">Wait</button>
          <button class="button q-single">Play Single Player Meanwhile</button>
          <button class="button q-visit">Visit Another World</button>
          <button class="button q-leave">Leave Queue</button>
        </div>
      </div>`
    this.badge.className = 'queue-badge hidden'
    this.badge.innerHTML = `<span class="q-badge-text"></span><button class="q-badge-open">Open</button><button class="q-badge-leave">Leave</button>`
    this.prompt.className = 'busy-panel queue-prompt hidden'
    this.prompt.innerHTML = `
      <div class="busy-box">
        <div class="busy-title">Your world has space! Join now?</div>
        <div class="busy-world q-offer-name"></div>
        <div class="busy-next q-offer-left"></div>
        <div class="busy-buttons">
          <button class="button q-join">Join Now (J)</button>
          <button class="button q-later">Not Now</button>
        </div>
      </div>`
    document.body.append(this.panel, this.badge, this.prompt)
    const q = (root: HTMLElement, s: string) => root.querySelector(s) as HTMLElement
    q(this.panel, '.q-wait').addEventListener('click', () => this.hidePanel())
    q(this.panel, '.q-single').addEventListener('click', () => {
      this.hidePanel()
      this.onSinglePlayer?.()
    })
    q(this.panel, '.q-visit').addEventListener('click', () => {
      this.hidePanel()
      this.onVisit?.()
    })
    q(this.panel, '.q-leave').addEventListener('click', () => void this.stop())
    q(this.badge, '.q-badge-open').addEventListener('click', () => this.showPanel())
    q(this.badge, '.q-badge-leave').addEventListener('click', () => void this.stop())
    q(this.prompt, '.q-join').addEventListener('click', () => void this.joinNow())
    q(this.prompt, '.q-later').addEventListener('click', () => void this.stop())
    document.addEventListener('keydown', e => {
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return
      if (e.key.toLowerCase() === 'j' && this.offered()) void this.joinNow()
    })
  }

  private panel = document.createElement('div')
  private badge = document.createElement('div')
  private prompt = document.createElement('div')
  private target: WorldTarget | null = null
  private label = ''
  private status: QueueStatus | null = null
  private timer: ReturnType<typeof setInterval> | null = null
  private countdown: ReturnType<typeof setInterval> | null = null
  private polling = false
  private joining = false

  /** a seat is free and held for us: leave whatever we play and join (the UI does both) */
  onJoinNow: ((target: WorldTarget) => Promise<boolean>) | null = null
  onSinglePlayer: (() => void) | null = null
  onVisit: (() => void) | null = null
  /** something to tell the player (missed turn, inactive world...) */
  onMessage: ((text: string) => void) | null = null

  /** waiting for a world right now */
  get active() {
    return this.target !== null
  }
  get worldId() {
    return this.target?.worldId ?? ''
  }

  /** start waiting for this (full) world; the panel opens */
  start(target: WorldTarget, label: string) {
    if (!target.worldId) return
    const previous = this.target?.worldId
    if (previous && previous !== target.worldId) void queueLeave(previous).catch(() => undefined)
    this.target = { worldId: target.worldId, invite: target.invite }
    this.label = label || target.worldId
    this.status = null
    this.render()
    this.showPanel()
    void this.poll()
    if (!this.timer) this.timer = setInterval(() => void this.poll(), POLL_MS)
  }

  /** stop waiting (Leave Queue / Not Now); silent: the server already took us out (we joined) */
  async stop(silent = false) {
    const id = this.target?.worldId
    this.target = null
    this.status = null
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    this.hidePrompt()
    this.panel.classList.add('hidden')
    this.badge.classList.add('hidden')
    if (id && !silent) await queueLeave(id).catch(() => undefined)
  }

  /** what the world is called: the name the menu used, else its public name (joined by its id) */
  private get name() {
    const id = this.target?.worldId ?? ''
    return (this.label === id || !this.label) && this.status?.publicName ? this.status.publicName : this.label || id
  }

  private offered() {
    return !!this.status && this.status.offerUntil > 0 && !this.prompt.classList.contains('hidden')
  }

  private showPanel() {
    if (!this.target) return
    this.panel.classList.remove('hidden')
    this.badge.classList.add('hidden')
  }

  private hidePanel() {
    this.panel.classList.add('hidden')
    if (this.target && this.prompt.classList.contains('hidden')) this.badge.classList.remove('hidden')
  }

  private async poll() {
    const target = this.target
    if (!target?.worldId || this.polling || this.joining) return
    this.polling = true
    try {
      const s = await queueJoin(target.worldId, target.invite)
      if (this.target !== target) return
      if (s.missed) {
        this.onMessage?.(`Your seat in ${this.name} was given to the next player. Join again to wait.`)
        await this.stop(true)
        return
      }
      this.status = s
      this.render()
      if (s.offerUntil) this.showPrompt()
    } catch (e) {
      if (this.target !== target) return
      if (e instanceof ApiError && e.message === 'inactive') {
        this.onMessage?.(`${this.name} is inactive (nobody played for 14 days): only its members can join.`)
        await this.stop(true)
      } else if (e instanceof ApiError && e.kind === 'signin') {
        this.onMessage?.('Sign in to Bloxity to wait for a seat.')
        await this.stop(true)
      } else {
        // server unreachable for a moment: keep the place, try again
        this.panel.querySelector('.q-eta')!.textContent = 'Reconnecting...'
      }
    } finally {
      this.polling = false
    }
  }

  private render() {
    const s = this.status
    this.panel.querySelector('.q-title')!.textContent = s ? `${this.name} is full (${s.online}/${s.maxOnline})` : `${this.name} is full`
    this.panel.querySelector('.q-place')!.textContent = !s
      ? 'Joining the queue...'
      : s.position === 1
        ? `You are next in the queue${s.waiting > 1 ? ` (${s.waiting} waiting)` : ''}.`
        : `You are #${s.position} of ${s.waiting} in the queue. Members go first.`
    this.panel.querySelector('.q-eta')!.textContent = !s
      ? ''
      : s.etaMinutes === null
        ? 'Wait time: not known yet'
        : s.etaMinutes === 0
          ? 'A seat is free now'
          : `About ${s.etaMinutes} min`
    this.badge.querySelector('.q-badge-text')!.textContent = s
      ? `Waiting for ${this.name}: #${s.position}${s.etaMinutes ? ` · ~${s.etaMinutes} min` : ''}`
      : `Waiting for ${this.name}`
  }

  private showPrompt() {
    const s = this.status
    if (!s) return
    this.panel.classList.add('hidden')
    this.badge.classList.add('hidden')
    this.prompt.classList.remove('hidden')
    this.prompt.querySelector('.q-offer-name')!.textContent = this.name === s.worldId ? s.worldId : `${this.name} (${s.worldId})`
    const left = this.prompt.querySelector('.q-offer-left')!
    const tick = () => {
      const secs = Math.max(0, Math.ceil((s.offerUntil - Date.now()) / 1000))
      left.textContent = `Your seat is held for ${secs} s`
    }
    tick()
    if (this.countdown) clearInterval(this.countdown)
    this.countdown = setInterval(tick, 250)
  }

  private hidePrompt() {
    this.prompt.classList.add('hidden')
    if (this.countdown) clearInterval(this.countdown)
    this.countdown = null
  }

  private async joinNow() {
    const target = this.target
    if (!target || this.joining || !this.onJoinNow) return
    this.joining = true
    this.hidePrompt()
    try {
      const ok = await this.onJoinNow({ worldId: target.worldId, invite: target.invite })
      // in: the server took us out of the queue
      if (ok) await this.stop(true)
      else if (this.target === target) this.showPanel()
    } finally {
      this.joining = false
    }
  }
}
