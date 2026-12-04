/**
 * Boxity integration - the single place the game talks to window.Legion.SDK.
 *
 * - init() once on startup (before any namespace is used)
 * - ONE auth.onUserChanged subscription is the source of truth for auth
 * - settings, ads, chat, player events and avatar changes are fanned out to
 *   the game through small typed listeners
 *
 * The SDK is loaded by <script src="https://sdk.bloxity.io/legion-sdk.min.js">
 * in index.html. Everything here is a no-op when it is missing, so the game
 * still runs on a page that has no Boxity at all.
 */
import { getBloxityEnv, onBloxityEnvChanged } from './env'
import { loadEmotes } from './avatar'

/** Game id this game is registered under on bloxity.io (same as the hosting id). */
export const GAME_SLUG = 'minebuild'
/**
 * Ads, for now OFF (set true to bring them back): no banners on any screen (every screen is declared
 * `show: false` and the game never asks for an ad screen), and the game's own death screen (no ad
 * countdown before Respawn). Ad breaks the Boxity portal starts by itself are not the game's to stop;
 * the game still pauses and mutes for them.
 */
export const ADS_ENABLED = false
/**
 * Boxity hosting id of the game server (<id>.host.bloxity.io). Empty means
 * "not hosted on Boxity": the client then connects to a local dev server.
 * The game socket never goes to host.bloxity.io (the matchmaker hands out
 * endpoints); only the menu's HTTP API calls do (network/api.ts).
 * The dev server (npm run dev) always plays on the local server (ws://<page host>:2567): there the
 * SDK's matchmaker points at localhost and would only fail (404) and retry for a minute. The built
 * game (deployed to Legion) uses the hosted server.
 */
export const HOSTING_ID = import.meta.env.DEV ? '' : 'minebuild'
/** where a guest's made-up name is kept (this device) */
const GUEST_NAME_KEY = 'minebuild.guestName'

export const SETTING_KEYS = [
  'master_volume',
  'music_volume',
  'graphics_quality',
  'show_fps',
  'camera_sensitivity',
  'fullscreen'
] as const
export type SettingKey = (typeof SETTING_KEYS)[number]

export type ScreenType = 'menu' | 'lobby' | 'results' | 'panel' | 'gameplay'

type Listener<T> = (value: T) => void

class Emitter<T> {
  private set = new Set<Listener<T>>()
  on = (cb: Listener<T>) => {
    this.set.add(cb)
    return () => {
      this.set.delete(cb)
    }
  }
  emit = (v: T) => {
    for (const cb of this.set) {
      try {
        cb(v)
      } catch (e) {
        console.error('[bloxity] listener error', e)
      }
    }
  }
}

class Boxity {
  /** null when the SDK script did not load */
  sdk: LegionSDK | null = null
  initialized = false
  /** true while a Boxity ad break is running (simulation paused, audio muted) */
  adBreak = false

  // fan-out
  readonly onUser = new Emitter<LegionUser | null>()
  readonly onSetting = new Emitter<{ key: SettingKey; value: string }>()
  readonly onAdBreak = new Emitter<boolean>()
  readonly onRespawn = new Emitter<void>()
  readonly onEmote = new Emitter<string>()
  readonly onChat = new Emitter<LegionChatMessage>()
  readonly onAvatar = new Emitter<LegionEquipped>()
  readonly onProportions = new Emitter<LegionProportions>()

  private screenHandle: LegionAdScreen | null = null
  private unsubs: (() => void)[] = []

  /** Call ONCE on startup, before anything else touches the SDK. */
  init() {
    if (this.initialized) return
    this.initialized = true
    const sdk = window.Legion?.SDK ?? null
    this.sdk = sdk
    if (!sdk) {
      console.warn('[bloxity] SDK not loaded; running without Boxity')
      return
    }

    try {
      sdk.init({ gameSlug: GAME_SLUG })
    } catch (e) {
      console.error('[bloxity] init failed', e)
      this.sdk = null
      return
    }

    // features Boxity draws itself (emote picker)
    sdk.game.registerFeature('emotes')

    // ad breaks: pause + mute; resume + restore
    this.unsubs.push(
      sdk.ads.onBreakStart(() => {
        this.adBreak = true
        this.onAdBreak.emit(true)
      }),
      sdk.ads.onBreakEnd(() => {
        this.adBreak = false
        this.onAdBreak.emit(false)
      })
    )

    // every screen the game has; gameplay banners stay OFF (default). Ads off: no banners anywhere
    if (ADS_ENABLED)
      sdk.ads.declareScreens({
        menu: {
          slots: [
            { position: 'middle-left', sizes: ['300x600', '160x600'] },
            { position: 'middle-right', sizes: ['300x600', '160x600'] },
            { position: 'bottom-center', sizes: ['728x90', '320x50'] }
          ]
        },
        panel: {},
        gameplay: {}
      })
    else {
      sdk.ads.declareScreens({ menu: { show: false }, lobby: { show: false }, results: { show: false }, panel: { show: false }, gameplay: { show: false } })
      try {
        sdk.ads.hideScreen()
      } catch {
        /* ignore */
      }
    }

    // settings: registering a listener also shows the control in the portal menu
    for (const key of SETTING_KEYS) {
      this.unsubs.push(
        sdk.settings.listen(key, value => this.onSetting.emit({ key, value }))
      )
    }

    // player events from the portal
    this.unsubs.push(
      sdk.player.onEvent((event, data) => {
        if (event === 'respawn_request') this.onRespawn.emit()
        else if (event === 'play_emote' && typeof data === 'string') this.onEmote.emit(data)
      })
    )

    // chat (Boxity draws the chat box; we only draw bubbles)
    this.unsubs.push(sdk.chat.onMessage(m => this.onChat.emit(m)))

    // avatar changes of the local player
    this.unsubs.push(
      sdk.avatar.onAvatarChanged(eq => this.onAvatar.emit(eq)),
      sdk.avatar.onProportionsChanged(p => this.onProportions.emit(p))
    )

    // emote catalogue (clips) - once at startup
    void loadEmotes(getBloxityEnv().apiUrl)
    this.unsubs.push(onBloxityEnvChanged(env => void loadEmotes(env.apiUrl)))

    // THE auth subscription: fires immediately with the current state
    this.unsubs.push(
      sdk.auth.onUserChanged(user => {
        console.log(
          '[bloxity] user:',
          user ? `${user.displayName || user.username} (@${user.username})` : 'guest / logged out'
        )
        this.onUser.emit(user)
      })
    )

    console.log('[bloxity] init ok', { env: getBloxityEnv(), embedded: this.isEmbedded() })
  }

  // ------------------------------------------------------------ helpers

  isEmbedded() {
    try {
      return !!this.sdk?.portal.isEmbeddedInLegion()
    } catch {
      return false
    }
  }

  /** Current user, always read fresh (never cached). */
  getUser() {
    return this.sdk?.auth.getUser() ?? null
  }

  getToken() {
    return this.sdk?.auth.getToken() ?? null
  }

  /** Boxity guest identity (name + pfp) when not signed in. */
  getGuest() {
    try {
      return this.sdk?.auth.getGuest?.() ?? null
    } catch {
      return null
    }
  }

  /**
   * The name a player without a Bloxity account plays under: Boxity's guest name, else one made up
   * once and kept on this device ("Guest 4821"). (The game has no sign in / out of its own: a player
   * is signed in with their Bloxity account, or plays as a guest.)
   */
  guestName() {
    const g = this.getGuest()
    const name = g?.displayName || g?.username
    if (name) return name
    try {
      let saved = localStorage.getItem(GUEST_NAME_KEY)
      if (!saved) {
        saved = `Guest ${1000 + Math.floor(Math.random() * 9000)}`
        localStorage.setItem(GUEST_NAME_KEY, saved)
      }
      return saved
    } catch {
      return 'Guest'
    }
  }

  getEquipped(): LegionEquipped {
    try {
      return this.sdk?.avatar.getEquipped() ?? {}
    } catch {
      return {}
    }
  }

  getProportions(): Partial<LegionProportions> {
    try {
      return this.sdk?.avatar.getProportions() ?? {}
    } catch {
      return {}
    }
  }

  async getFriends() {
    try {
      return (await this.sdk?.social.getFriends()) ?? []
    } catch {
      return []
    }
  }

  async getGemsBalance() {
    try {
      return (await this.sdk?.gems.getBalance()) ?? 0
    } catch {
      return 0
    }
  }

  /** Shop helpers: skus only, prices come from Boxity's catalog. */
  getProducts() {
    return this.sdk?.gems.getProducts() ?? Promise.resolve([])
  }
  requestPurchase(sku: string) {
    return this.sdk?.gems.requestPurchase(sku) ?? Promise.resolve({ success: false, error: 'no sdk' })
  }

  /** Push a value changed in the game's own settings screen to Boxity. */
  setSetting(values: Partial<Record<SettingKey, string | number | boolean>>) {
    try {
      this.sdk?.settings.set(values)
    } catch {
      /* ignore */
    }
  }

  // ------------------------------------------------------------ lifecycle

  loadingStep(text: string) {
    this.sdk?.game.loadingStep(text)
  }
  loadingEnd() {
    this.sdk?.game.loadingEnd()
  }
  gameplayStart() {
    this.sdk?.game.gameplayStart()
  }
  gameplayEnd() {
    this.sdk?.game.gameplayEnd()
  }
  updateRoom(roomId: string) {
    this.sdk?.game.updateRoom(roomId)
  }
  playerJoined(username: string) {
    if (username) this.sdk?.game.playerJoined(username)
  }
  playerInRoom(username: string) {
    if (username) this.sdk?.game.playerInRoom(username)
  }

  /** Report an opened screen; Boxity places banners around it. */
  screen(type: ScreenType) {
    if (!this.sdk || !ADS_ENABLED) return
    try {
      this.screenHandle = this.sdk.ads.screen(type)
    } catch (e) {
      console.warn('[bloxity] ads.screen failed', e)
    }
  }
  hideScreen() {
    if (!this.sdk) return
    try {
      if (this.screenHandle) this.screenHandle.hide()
      else this.sdk.ads.hideScreen()
    } catch {
      /* ignore */
    }
    this.screenHandle = null
  }

  /** Chat bubble above a player's root object (two short lines, 4 s). */
  attachBubble(THREE: unknown, root: unknown, m: LegionChatMessage) {
    if (!this.sdk) return
    try {
      this.sdk.chat.attachBubble(THREE, root, this.sdk.chat.bubbleText(m))
    } catch (e) {
      console.warn('[bloxity] bubble failed', e)
    }
  }

  requestFullscreen(on: boolean) {
    if (!this.sdk) return
    on ? this.sdk.portal.requestFullscreen() : this.sdk.portal.exitFullscreen()
  }

  /** Boxity's avatar customizer (Options: Skin Customization) */
  showCustomizer() {
    try {
      this.sdk?.avatar.showCustomizer()
    } catch (e) {
      console.warn('[bloxity] customizer failed', e)
    }
  }

  dispose() {
    for (const u of this.unsubs) u()
    this.unsubs = []
  }
}

export const boxity = new Boxity()
