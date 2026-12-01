import FPS from './fps'
import Hotbar from './hotbar'
import Hud from './hud'
import InventoryScreen from './inventory'
import FurnaceScreen from './furnace'
import Control from '../control'
import Joystick from './joystick'
import { isMobile } from '../utils'
import * as THREE from 'three'
import Network from '../network'
import VoxelTerrain from '../voxel'
import GameWorld from '../world'
import { boxity } from '../bloxity'
import { quality, qualityFromSetting } from '../bloxity/quality'
import { findSpawn } from '../../../server/src/sim/worldgen.ts'

const SAVE_KEY = 'mc-world-v2'

type Spawn = { x: number; y: number; z: number }
type SaveFile = {
  v: 2
  seed: number
  edits: [string, number][]
  pos: Spawn
  spawn: Spawn
  inventory: unknown
  survival: unknown
  time: number
  furnaces: unknown
}

export default class UI {
  constructor(terrain: VoxelTerrain, control: Control, network: Network, world: GameWorld, renderer?: THREE.WebGLRenderer) {
    this.terrain = terrain
    this.network = network
    this.control = control
    this.world = world
    this.fps = new FPS(renderer)
    this.hotbar = new Hotbar(control.inventory)
    this.hud = new Hud(control.survival)
    this.inventoryScreen = new InventoryScreen(control.inventory)
    this.furnaceScreen = new FurnaceScreen(control.inventory, world)
    this.joystick = new Joystick(control)

    this.crossHair.className = 'cross-hair hidden'
    this.crossHair.innerHTML = '+'
    document.body.appendChild(this.crossHair)
    this.hotbar.setVisible(false)
    this.refreshLoadButton()

    // the start menu is the first screen Boxity sees
    boxity.screen('menu')

    // play: new world, or resume
    this.play?.addEventListener('click', () => {
      if (this.play?.innerHTML === 'Play') this.startNewWorld()
      !isMobile && control.control.lock()
    })

    // multiplayer: join the shared world through the Boxity matchmaker
    this.multiplayer?.addEventListener('click', async () => {
      const button = this.multiplayer
      if (!button || button.innerHTML !== 'Multiplayer') return
      button.innerHTML = 'Connecting...'
      boxity.screen('lobby')
      try {
        const snap = await network.join()
        world.stop()
        terrain.newWorld(snap.seed, snap.edits)
        const spawn = findSpawn(snap.seed, 0, 0)
        this.enterWorld(spawn, spawn)
        button.innerHTML = 'Multiplayer'
        !isMobile && control.control.lock()
      } catch (e) {
        console.error('[multiplayer] could not connect', e)
        button.innerHTML = 'Server Offline'
        boxity.screen('menu')
        setTimeout(() => (button.innerHTML = 'Multiplayer'), 1500)
      }
    })

    // Boxity's Join button / an invite opened the game with ?roomId=: go straight in
    if (new URLSearchParams(location.search).get('roomId')) {
      setTimeout(() => (this.multiplayer as HTMLButtonElement | null)?.click(), 0)
    }

    // server connection dropped: back to the start menu
    network.onDisconnect = () => {
      !isMobile && control.control.unlock()
      this.onExit()
    }

    // save and exit / load game / leave server
    this.save?.addEventListener('click', () => {
      if (network.connected) {
        this.onExit()
        return
      }
      if (this.playing) {
        this.saveGame()
        this.onExit()
        this.flash(this.saveModal)
      } else if (this.loadGame()) {
        this.flash(this.loadModal)
        !isMobile && control.control.lock()
      } else {
        this.startNewWorld()
        !isMobile && control.control.lock()
      }
    })

    // guide
    this.feature?.addEventListener('click', () => {
      this.features?.classList.remove('hidden')
      boxity.screen('panel')
    })
    this.back?.addEventListener('click', () => {
      this.features?.classList.add('hidden')
      boxity.screen('menu')
    })

    // settings
    this.setting?.addEventListener('click', () => {
      this.settings?.classList.remove('hidden')
      boxity.screen('panel')
    })
    this.settingBack?.addEventListener('click', () => {
      this.settings?.classList.add('hidden')
      boxity.screen('menu')
      if (this.distanceInput instanceof HTMLInputElement) this.applyDistance(parseInt(this.distanceInput.value))
    })
    this.distanceInput?.addEventListener('input', (e: Event) => {
      if (this.distance && e.target instanceof HTMLInputElement) this.distance.innerHTML = `Render Distance: ${e.target.value} chunks`
    })
    this.fovInput?.addEventListener('input', (e: Event) => {
      if (this.fov && e.target instanceof HTMLInputElement) {
        this.fov.innerHTML = `Field of View: ${e.target.value}`
        control.camera.fov = parseInt(e.target.value)
        control.camera.updateProjectionMatrix()
      }
    })
    this.musicInput?.addEventListener('input', (e: Event) => {
      if (e.target instanceof HTMLInputElement) {
        const v = parseInt(e.target.value)
        this.music && (this.music.innerHTML = `Music: ${v}`)
        control.audio.setMusicVolume(v / 100)
        control.audio.setDisabled(v === 0)
        boxity.setSetting({ music_volume: v })
      }
    })

    // quality preset (auto-detect, Boxity graphics_quality, or FPS drop) sets the view distance
    quality.onChange(p => this.applyDistance(p.renderDistance))

    // ---- Boxity settings (strings) -> game
    boxity.onSetting.on(({ key, value }) => {
      switch (key) {
        case 'master_volume':
          control.audio.setMasterVolume((parseFloat(value) || 0) / 100)
          break
        case 'music_volume': {
          const v = Math.round(parseFloat(value) || 0)
          control.audio.setMusicVolume(v / 100)
          control.audio.setDisabled(v === 0)
          if (this.musicInput instanceof HTMLInputElement) this.musicInput.value = String(v)
          this.music && (this.music.innerHTML = `Music: ${v}`)
          break
        }
        case 'graphics_quality':
          quality.set(qualityFromSetting(value))
          break
        case 'show_fps':
          this.fps.setVisible(value === 'true')
          break
        case 'camera_sensitivity': {
          const s = parseFloat(value)
          control.control.pointerSpeed = Number.isFinite(s) ? Math.min(5, Math.max(0.1, s)) : 1
          break
        }
        case 'fullscreen':
          boxity.requestFullscreen(value === 'true')
          break
      }
    })

    // ---- Boxity auth: the ONE subscription drives the whole auth UI
    const embedded = boxity.isEmbedded()
    boxity.onUser.on(user => this.renderPlayer(user, embedded))
    this.login?.addEventListener('click', () => void boxity.login())
    this.logout?.addEventListener('click', () => boxity.logout())

    // ---- Boxity menu "Reset Character": instant respawn at the spawn point
    boxity.onRespawn.on(() => {
      if (!this.playing) return
      if (this.hud.deathOpen) this.hud.hideDeath()
      this.world.setDead(false)
      control.respawn(this.spawn.x, this.spawn.y, this.spawn.z)
    })

    // ---- survival: death and respawn
    control.survival.onDeath = () => this.onDie()
    this.hud.onRespawn = () => this.onRespawn()
    this.hud.onTitle = () => {
      this.world.setDead(false)
      this.onExit()
    }

    // ---- inventory / crafting / furnace screens
    control.onOpenCrafting = () => this.openInventory(3)
    control.onOpenFurnace = (x, y, z) => {
      if (!this.playing) return
      this.furnaceScreen.open(x, y, z)
      boxity.screen('panel')
      !isMobile && control.control.unlock()
    }
    const relock = () => {
      if (this.playing && !isMobile) control.control.lock()
    }
    this.inventoryScreen.onClose = relock
    this.furnaceScreen.onClose = relock
    this.joystick.onInventory = () => {
      if (this.inventoryScreen.isOpen) this.inventoryScreen.close()
      else if (this.furnaceScreen.isOpen) this.furnaceScreen.close()
      else this.openInventory(2)
    }

    // keys: E inventory, Esc closes screens, F fullscreen (never P: Boxity's pause menu)
    document.body.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'e' || e.key === 'E') {
        if (this.inventoryScreen.isOpen) this.inventoryScreen.close()
        else if (this.furnaceScreen.isOpen) this.furnaceScreen.close()
        else if (document.pointerLockElement && !control.survival.dead) this.openInventory(2)
      }
      if (e.key === 'Escape') {
        if (this.inventoryScreen.isOpen) this.inventoryScreen.close()
        if (this.furnaceScreen.isOpen) this.furnaceScreen.close()
      }
      if (e.key === 'f' && this.playing) {
        if (document.fullscreenElement) document.exitFullscreen()
        else document.body.requestFullscreen()
      }
    })

    this.exit?.addEventListener('click', () => this.onExit())

    // play / pause handler
    document.addEventListener('pointerlockchange', () => {
      if (document.pointerLockElement) this.onPlay()
      else if (!this.inventoryScreen.isOpen && !this.furnaceScreen.isOpen && !this.hud.deathOpen && this.playing) this.onPause()
    })

    document.addEventListener('contextmenu', e => e.preventDefault())

    // click the world to grab the mouse again
    document.querySelector('canvas')?.addEventListener('click', (e: Event) => {
      e.preventDefault()
      if (!this.playing || this.inventoryScreen.isOpen || this.furnaceScreen.isOpen || this.hud.deathOpen) return
      !isMobile && control.control.lock()
    })
  }

  terrain: VoxelTerrain
  fps: FPS
  hotbar: Hotbar
  hud: Hud
  inventoryScreen: InventoryScreen
  furnaceScreen: FurnaceScreen
  joystick: Joystick
  network: Network
  control: Control
  world: GameWorld

  menu = document.querySelector('.menu')
  crossHair = document.createElement('div')

  // buttons
  play = document.querySelector('#play')
  setting = document.querySelector('#setting')
  feature = document.querySelector('#feature')
  back = document.querySelector('#back')
  exit = document.querySelector('#exit')
  save = document.querySelector('#save')
  multiplayer = document.querySelector('#multiplayer')
  login = document.querySelector('#login')
  logout = document.querySelector('#logout')

  // player badge (Boxity identity)
  badge = document.querySelector('#player-badge')
  badgePfp = document.querySelector('#player-pfp') as HTMLImageElement | null
  badgeName = document.querySelector('#player-name')
  badgeGems = document.querySelector('#player-gems')

  // modals
  saveModal = document.querySelector('.save-modal')
  loadModal = document.querySelector('.load-modal')
  settings = document.querySelector('.settings')
  features = document.querySelector('.features')

  // settings
  distance = document.querySelector('#distance')
  distanceInput = document.querySelector('#distance-input')
  fov = document.querySelector('#fov')
  fovInput = document.querySelector('#fov-input')
  music = document.querySelector('#music')
  musicInput = document.querySelector('#music-input')
  settingBack = document.querySelector('#setting-back')

  playing = false
  spawn: Spawn = { x: 0.5, y: 64, z: 0.5 }

  // ------------------------------------------------------------ worlds

  private applyDistance(r: number) {
    const radius = Math.max(2, Math.min(8, r || 4))
    this.terrain.setRadius(radius)
    if (this.distanceInput instanceof HTMLInputElement) this.distanceInput.value = String(radius)
    this.distance && (this.distance.innerHTML = `Render Distance: ${radius} chunks`)
  }

  /** put the player into the loaded world (terrain already started) */
  private enterWorld(pos: Spawn, spawn: Spawn) {
    this.spawn = spawn
    this.control.respawn(pos.x, pos.y, pos.z)
    this.control.active = true
    this.control.paused = false
    this.world.paused = false
    this.onPlay()
  }

  private startNewWorld() {
    if (this.network.connected) this.network.leave()
    // dev tooling can pin the seed (window.__seed); production always rolls a new one
    const devSeed = import.meta.env.DEV ? (window as unknown as { __seed?: number }).__seed : undefined
    const seed = typeof devSeed === 'number' ? devSeed : Math.random()
    this.terrain.newWorld(seed)
    this.world.startLocal()
    this.control.inventory.clear()
    const spawn = findSpawn(seed, 0, 0)
    this.enterWorld(spawn, spawn)
  }

  saveGame() {
    if (!this.world.session) return
    const b = this.control.body
    const data: SaveFile = {
      v: 2,
      seed: this.terrain.seed,
      edits: [...this.terrain.world.edits.entries()],
      pos: { x: b.x, y: b.y, z: b.z },
      spawn: this.spawn,
      inventory: this.control.inventory.toJSON(),
      survival: this.control.survival.toJSON(),
      ...this.world.saveData()
    }
    try {
      localStorage.setItem(SAVE_KEY, JSON.stringify(data))
    } catch (e) {
      console.warn('[save] could not save the world', e)
    }
    this.refreshLoadButton()
  }

  private readSave(): SaveFile | null {
    try {
      const raw = localStorage.getItem(SAVE_KEY)
      if (!raw) return null
      const d = JSON.parse(raw) as SaveFile
      return d && d.v === 2 && typeof d.seed === 'number' ? d : null
    } catch {
      return null
    }
  }

  private loadGame() {
    const d = this.readSave()
    if (!d) return false
    if (this.network.connected) this.network.leave()
    this.terrain.newWorld(d.seed, Array.isArray(d.edits) ? d.edits : [])
    this.world.startLocal({ time: d.time, furnaces: d.furnaces })
    this.control.inventory.clear()
    this.control.inventory.load(d.inventory)
    this.enterWorld(d.pos ?? findSpawn(d.seed), d.spawn ?? findSpawn(d.seed))
    this.control.survival.load(d.survival)
    return true
  }

  private refreshLoadButton() {
    if (!this.playing && this.save) this.save.innerHTML = this.readSave() ? 'Load Game' : 'New World'
  }

  // ------------------------------------------------------------ screens

  openInventory(size: 2 | 3) {
    if (!this.playing) return
    this.inventoryScreen.open(size)
    boxity.screen('panel')
    !isMobile && this.control.control.unlock()
  }

  /** The local player died: own death UI in the centre, Boxity countdown on Respawn. */
  onDie() {
    this.inventoryScreen.close()
    this.furnaceScreen.close()
    this.crossHair.classList.add('hidden')
    // Java drops the inventory where the player died
    const stacks = this.control.inventory.slots.filter((s): s is NonNullable<typeof s> => !!s).map(s => ({ id: s.id, count: s.count }))
    this.control.inventory.clear()
    this.world.dropAll(stacks)
    this.world.setDead(true)
    this.hud.showDeath()
    !isMobile && this.control.control.unlock()
  }

  onRespawn() {
    this.world.setDead(false)
    this.control.respawn(this.spawn.x, this.spawn.y, this.spawn.z)
    this.crossHair.classList.remove('hidden')
    !isMobile && this.control.control.lock()
  }

  /** Auth UI from onUserChanged. Inside Boxity no Log in / Log out buttons. */
  private renderPlayer(user: LegionUser | null, embedded: boolean) {
    const guest = user ? null : boxity.getGuest()
    const name = user ? user.displayName || user.username : guest?.displayName || guest?.username
    const pfp = user ? user.pfp : guest?.pfp

    if (name) {
      this.badge?.classList.remove('hidden')
      this.badgeName && (this.badgeName.textContent = user ? name : `${name} (guest)`)
      if (this.badgePfp) {
        this.badgePfp.src = pfp || ''
        this.badgePfp.classList.toggle('hidden', !pfp)
      }
    } else {
      this.badge?.classList.add('hidden')
    }

    if (!embedded) {
      this.login?.classList.toggle('hidden', !!user || this.playing)
      this.logout?.classList.toggle('hidden', !user || this.playing)
    }

    if (user) {
      void boxity.getFriends().then(friends => console.log(`[bloxity] ${friends.length} friends`))
      void boxity.getGemsBalance().then(gems => {
        if (!this.badgeGems) return
        this.badgeGems.textContent = `${gems.toLocaleString()} gems`
        this.badgeGems.classList.remove('hidden')
      })
    } else {
      this.badgeGems?.classList.add('hidden')
    }
  }

  onPlay = () => {
    if (!this.control.active) return
    isMobile && this.joystick.init()
    this.menu?.classList.add('hidden')
    this.menu?.classList.remove('start')
    this.play && (this.play.innerHTML = 'Resume')
    this.save && (this.save.innerHTML = this.network.connected ? 'Leave Server' : 'Save and Exit')
    this.crossHair.classList.remove('hidden')
    this.feature?.classList.add('hidden')
    this.multiplayer?.classList.add('hidden')
    this.login?.classList.add('hidden')
    this.logout?.classList.add('hidden')
    this.hotbar.setVisible(true)
    this.hud.setVisible(true)
    this.control.paused = false
    this.world.paused = false
    if (!this.playing) {
      this.playing = true
      boxity.gameplayStart()
    }
    if (!this.inventoryScreen.isOpen && !this.furnaceScreen.isOpen) boxity.screen('gameplay')
  }

  onPause = () => {
    this.menu?.classList.remove('hidden')
    this.crossHair.classList.add('hidden')
    // single player stops while the menu is open (Java); multiplayer keeps running
    if (!this.network.connected) {
      this.control.paused = true
      this.world.paused = true
    }
    boxity.screen('menu')
  }

  onExit = () => {
    this.inventoryScreen.close()
    this.furnaceScreen.close()
    this.hud.hideDeath()
    this.network.connected && this.network.leave()
    this.control.active = false
    this.world.stop()
    this.terrain.stop()
    this.playing = false
    this.menu?.classList.remove('hidden')
    this.menu?.classList.add('start')
    this.play && (this.play.innerHTML = 'Play')
    this.feature?.classList.remove('hidden')
    this.multiplayer?.classList.remove('hidden')
    this.hotbar.setVisible(false)
    this.hud.setVisible(false)
    this.crossHair.classList.add('hidden')
    this.refreshLoadButton()
    if (!boxity.isEmbedded()) {
      const user = boxity.getUser()
      this.login?.classList.toggle('hidden', !!user)
      this.logout?.classList.toggle('hidden', !user)
    }
    boxity.gameplayEnd()
    boxity.screen('menu')
  }

  private flash(el: Element | null) {
    el?.classList.remove('hidden')
    setTimeout(() => el?.classList.add('show'))
    setTimeout(() => el?.classList.remove('show'), 1000)
    setTimeout(() => el?.classList.add('hidden'), 1350)
  }

  update = () => {
    this.fps.update()
    this.furnaceScreen.update()
    this.hud.setAir(this.control.air / 15)
  }
}
