import FPS from './fps'
import Hotbar from './hotbar'
import Hud from './hud'
import InventoryScreen from './inventory'
import FurnaceScreen from './furnace'
import StonecutterScreen from './stonecutter'
import ContainerScreen from './container'
import { BACKPACK_SIZE } from '../../../server/src/sim/items.ts'
import { CHEST_SIZE } from '../../../server/src/sim/chests.ts'
import { armorTotals } from '../../../server/src/sim/combat.ts'
import Minimap from './minimap'
import WorldMap from './worldmap'
import WaypointLabels from './waypoints'
import MapTiles from '../map/tiles'
import Waypoints from '../waypoints'
import WorldsScreen from './worlds'
import CloudSaves, { type ListedWorld } from '../saves/cloud'
import Saves, {
  backupBlob,
  backupFileName,
  difficultyOfWorld,
  downloadFile,
  GUEST_SCOPE,
  modeName,
  modeOf,
  newWorldId,
  scopeOf,
  seedFrom,
  type GameMode,
  type WorldMeta,
  type WorldSave
} from '../saves'
import OneBlockPanel from './oneblock'
import EnterScreen from './enterScreen'
import { AnvilScreen, EnchantScreen, GrindstoneScreen, SmithingScreen } from './workstation'
import AlembicScreen from './alembic'
import { containerSize } from '../../../server/src/sim/blocks.ts'
import { BLOCK_DEFS } from '../../../server/src/sim/blocks.ts'
import { zoneCenter } from '../../../server/src/sim/oneblock.ts'
import { getItem } from '../items'
import TradeScreen from './trade'
import TradePrompt from './trade/prompt'
import type { RaidInfo } from '../../../server/src/sim/mobs.ts'
import { isAlembic } from '../../../server/src/sim/brewing.ts'
import { shownEffects } from '../../../server/src/sim/effects.ts'
import { installTooltips } from './tooltip'
import { levelOf, progressOf } from '../../../server/src/sim/xp.ts'
import Control from '../control'
import Joystick, { touchActions } from './joystick'
import SignEditor from './sign'
import ChatBox from './chat'
import { fitLayout, fitLayoutNow, setGuiScale } from './layout'
import OptionsScreen from './options'
import { actionsOfEvent, keyName, keybinds } from '../keybinds'
import { DIST_KEY, options, type ChangeSource, type OptionKey, type Options } from './options/store'
import { terrainUniforms } from '../voxel/material'
import { isMobile, onTouchMode } from '../utils'
import * as THREE from 'three'
import Network, { CLOSE_AFK, CLOSE_REPLACED, WorldBusyError, isBadInvite, isWorldFull, isWorldInactive, isWorldMissing, isWorldPrivate, type WorldTarget } from '../network'
import { ApiError, quickPlay, quickPlayOneBlock, type QuickPick } from '../network/api'
import MultiplayerScreen from './multiplayer'
import PrivateServerScreen from './privateserver'
import QueueManager from './queue'
import VoxelTerrain from '../voxel'
import GameWorld from '../world'
import { boxity, type SettingKey } from '../bloxity'
import { ONEBLOCK_OPEN, ONEBLOCK_SP } from '../features'
import type { Difficulty } from '../../../server/src/sim/difficulty.ts'
import { DEFAULT_GRAPHICS, presetOf, quality, qualityFromSetting } from '../bloxity/quality'
import { GEN_LATEST, GEN_VOID, findWorldSpawn } from '../../../server/src/sim/worldgen.ts'
import type { InvOp } from '../inventory'
import { B, SOLID, bedPartner, isBedHead } from '../../../server/src/sim/blocks.ts'

type Spawn = { x: number; y: number; z: number }

/** send the waypoint list to the server at most this often (ms) */
const WAYPOINT_SYNC_MS = 500
/**
 * single player: progress (items, blocks) is saved this long after (a quick write without a new picture).
 * A big world's save costs the frame more (measured: 5 ms at 50k changed blocks, 23 ms at 500k on a
 * desktop): it waits 1 s for each ms a save took, up to PROGRESS_SAVE_MAX_MS (about 1 ms a second at most)
 */
const PROGRESS_SAVE_MS = 8000
const PROGRESS_SAVE_MAX_MS = 30_000
/** One Block: the world this browser's island is in (Quick Join goes back there; the server checks it) */
const OB_HOME_KEY = 'minebuild.oneblockHome'
const oneBlockHome = () => {
  try {
    return localStorage.getItem(OB_HOME_KEY) ?? ''
  } catch {
    return ''
  }
}
const setOneBlockHome = (worldId: string) => {
  try {
    localStorage.setItem(OB_HOME_KEY, worldId)
  } catch {
    // private mode: the account (signed in) still finds it
  }
}
/** a new shared One Block world's name (Quick Join makes one when every other is full) */
const ONE_BLOCK_WORLD = 'One Block Skies'
/** this browser has been told how One Block islands work (once) */
const OB_TOLD_KEY = 'minebuild.oneblockTold'
/** this device's player has flown in creative (then the "how to fly" hint is not shown again) */
const FLOWN_KEY = 'minebuild-flown'
const hasFlown = () => {
  try {
    return localStorage.getItem(FLOWN_KEY) === '1'
  } catch {
    return false
  }
}
const markFlown = () => {
  try {
    localStorage.setItem(FLOWN_KEY, '1')
  } catch {
    // private mode: the hint just shows again
  }
}
/** this device's player has found Creative's sun / moon (then its hint is not shown again) */
const SKY_FOUND_KEY = 'minebuild-sky-found'
const skyFound = () => {
  try {
    return localStorage.getItem(SKY_FOUND_KEY) === '1'
  } catch {
    return false
  }
}
const markSkyFound = () => {
  try {
    localStorage.setItem(SKY_FOUND_KEY, '1')
  } catch {
    // private mode: the hint just shows again
  }
}

/** a new creative world's hotbar (the inventory screen has every item) */
const CREATIVE_HOTBAR = ['grass_block', 'stone_bricks', 'oak_planks', 'oak_log', 'glass', 'bricks', 'white_wool', 'torch', 'lantern']
/** once the page has been painted (the entering screen is on screen before a world's start takes the main thread) */
const nextPaint = () => new Promise<void>(done => requestAnimationFrame(() => setTimeout(done, 0)))

export default class UI {
  constructor(terrain: VoxelTerrain, control: Control, network: Network, world: GameWorld, renderer?: THREE.WebGLRenderer) {
    this.terrain = terrain
    this.network = network
    this.control = control
    this.world = world
    this.fps = new FPS(renderer)
    this.fps.viewChunks = () => terrain.radius
    // inventory changes go through the world: server-checked in multiplayer
    const ops = (op: InvOp) => world.invOp(op)
    this.hotbar = new Hotbar(control.inventory, ops)
    this.hud = new Hud(control.survival)
    control.inventory.onChange(() => this.hud.setArmor(armorTotals(control.inventory.equip).points))
    // experience bar; a level gained rings (not when a world loads)
    control.inventory.onChange(() => {
      const xp = control.inventory.xp
      const level = levelOf(xp)
      this.hud.setXp(level, progressOf(xp))
      if (this.lastLevel >= 0 && level > this.lastLevel && this.playing) control.audio.playEffect('levelup')
      this.lastLevel = this.playing ? level : -1
    })
    this.inventoryScreen = new InventoryScreen(control.inventory, ops)
    this.furnaceScreen = new FurnaceScreen(control.inventory, world)
    this.stonecutterScreen = new StonecutterScreen(control.inventory, world)
    // content phase 8: the enchanting altar, anvil and grindstone; item tooltips
    const play = (name: 'enchant' | 'anvil' | 'grind' | 'click') => control.audio.playEffect(name)
    this.enchantScreen = new EnchantScreen(control.inventory, world, (x, y, z) => this.terrain.getBlock(x, y, z), play)
    this.anvilScreen = new AnvilScreen(control.inventory, world, play)
    this.grindstoneScreen = new GrindstoneScreen(control.inventory, world, play)
    this.smithingScreen = new SmithingScreen(control.inventory, world, play)
    // content phase 12: a boss's bar (the Void Wyrm, the Ashen Revenant)
    this.bossEl.className = 'raid-bar boss-bar hidden'
    this.bossEl.innerHTML = '<div class="raid-title"></div><div class="raid-track"><div></div></div>'
    document.body.appendChild(this.bossEl)
    world.onBoss = info => {
      this.bossEl.classList.toggle('hidden', !info)
      if (!info) return
      ;(this.bossEl.firstElementChild as HTMLElement).textContent = info.name
      ;(this.bossEl.querySelector('.raid-track > div') as HTMLElement).style.width = `${Math.round(info.left * 100)}%`
    }
    // content phase 10: trading with townsfolk; a raid's bar at the top of the screen
    this.tradeScreen = new TradeScreen(control.inventory, world, name => control.audio.playEffect(name))
    // a trader near: the Trade button (phones) / the Trade key's hint (R)
    this.tradePrompt = new TradePrompt(world)
    this.raidEl.className = 'raid-bar hidden'
    this.raidEl.innerHTML = '<div class="raid-title"></div><div class="raid-track"><div></div></div>'
    document.body.appendChild(this.raidEl)
    world.onRaid = info => this.setRaid(info)
    // the screen over the land being made when a world opens (no standing in an empty sky), and over a
    // long jump (respawn, gate, island) to land not drawn yet
    this.enterScreen = new EnterScreen(terrain, control)
    control.onFar = (x, z) => this.playing && this.enterScreen.showIfNeeded(x, z)
    // One Block: the island's panel; a fall into the void comes back home (counted)
    this.oneBlock = new OneBlockPanel(isMobile)
    this.oneBlock.say = (text, ms) => this.toast(text, ms)
    // (the room's count: its state holds only the players near)
    this.oneBlock.online = () => this.network.room?.state?.online || 1
    this.oneBlock.onHome = () => this.isleHome()
    this.oneBlock.onRepair = () => world.isleRepair()
    this.oneBlock.onTravel = stage => world.isleTravel(stage)
    this.oneBlock.onAsk = (type, msg) => world.isleAsk(type, msg)
    // a page of the panel lets go of the mouse while it shows (a tap works on a phone)
    this.oneBlock.onPage = open => {
      if (isMobile) return
      if (open) control.control.unlock()
      else if (this.playing && !this.anyScreenOpen()) control.control.lock()
    }
    // multiplayer: off to an island (a visit, a team joined or left), the room's lines, an invite, the Islands list
    network.onIsleGo = (x, y, z) => {
      if (!this.playing) return
      control.teleport(x, y, z)
      control.audio.playEffect('blink')
    }
    network.onIsleNote = text => this.toast(text, 3000)
    // visiting another island: a look-only flight, unseen by its players
    control.onGhost = on => {
      if (on) this.toast(isMobile ? 'Visiting: look only, nobody sees you. Jump goes up, Sneak down. Home brings you back' : 'Visiting: look only, nobody sees you. Space goes up, Shift down, H brings you home', 5000)
    }
    network.onIsleInvite = (from, name) => this.oneBlock.invite(from, name)
    network.onIsleList = list => this.oneBlock.showList(list)
    world.onIsland = (view, news) => {
      this.oneBlock.show(view, news)
      // One Block: the void has nothing to map: no minimap, map button or world map; the island's panel
      // takes the minimap's corner (style.css body.oneblock)
      document.body.classList.toggle('oneblock', !!view)
      this.minimap.setBarred(!!view)
      // visiting: on another island's ground (not this one's) the player is a ghost (control.checkGhost)
      control.ghostProbe = view
        ? (x, z) => {
            const c = zoneCenter(x, z, this.zoneOut)
            return c && (c[0] !== view.x || c[1] !== view.z) ? c : null
          }
        : null
      control.onVoid = view
        ? () => {
            world.isleRecovered()
            return world.isleHome()
          }
        : null
    }
    world.onTrades = view => {
      if (this.tradeScreen.isOpen) {
        this.tradeScreen.update(view)
        return
      }
      if (!this.playing || this.anyScreenOpen()) return
      this.tradeScreen.show(view)
      control.audio.playEffect('hmm')
      boxity.screen('panel')
      !isMobile && control.control.unlock()
    }
    installTooltips()
    this.backpackScreen = new ContainerScreen(control.inventory, ops, {
      title: 'Backpack',
      space: 'pack',
      size: BACKPACK_SIZE,
      slots: () => control.inventory.pack,
      locked: () => control.inventory.openPack
    })
    this.chestScreen = new ContainerScreen(control.inventory, ops, {
      title: n => (world.chest && this.terrain.getBlock(...(world.chest.key.split(',').map(Number) as [number, number, number])) === B.barrel ? 'Barrel' : n > CHEST_SIZE ? 'Large Chest' : 'Chest'),
      space: 'chest',
      size: CHEST_SIZE * 2,
      slots: () => world.chest?.slots ?? null
    })
    this.alembicScreen = new AlembicScreen(control.inventory, ops, () => world.chest?.slots ?? null)
    // content phase 11: a launcher / dropper / crafter (3 x 3), a funnel or a funnel cart (5)
    const machineTitle = () => {
      const key = world.chest?.key ?? ''
      if (key[0] === 'c') return 'Cart with Funnel'
      const id = this.terrain.getBlock(...(key.split(',').map(Number) as [number, number, number]))
      return getItem(BLOCK_DEFS[id]?.name)?.name ?? 'Machine'
    }
    this.machineScreen = new ContainerScreen(control.inventory, ops, { title: machineTitle, space: 'chest', size: 9, slots: () => world.chest?.slots ?? null, cls: 'machine9-screen' })
    this.funnelScreen = new ContainerScreen(control.inventory, ops, { title: machineTitle, space: 'chest', size: 5, slots: () => world.chest?.slots ?? null, cls: 'machine5-screen' })
    // while an inventory / chest / machine screen is open the touch buttons shrink to a close button:
    // one class on .touch-ui, set when a screen shows or hides (a body:has(...) rule for this made the
    // browser restyle the whole page on every open and close, a 40 ms stall on phones)
    const invOpen = () => document.querySelector('.touch-ui')?.classList.toggle('inv-open', !!document.querySelector('.inv-screen:not(.hidden)'))
    const invWatch = new MutationObserver(invOpen)
    document.querySelectorAll('.inv-screen').forEach(el => invWatch.observe(el, { attributes: true, attributeFilter: ['class'] }))
    world.onCartOpen = size => {
      if (!this.playing || this.anyScreenOpen()) return
      const screen = size === 5 ? this.funnelScreen : this.chestScreen
      if (!screen.show()) return
      control.audio.playSound('wood')
      boxity.screen('panel')
      !isMobile && control.control.unlock()
    }
    // burning: flames lick up the screen
    this.burnEl.className = 'burn-overlay hidden'
    document.body.appendChild(this.burnEl)
    this.joystick = new Joystick(control, (renderer?.domElement ?? document.querySelector('canvas')) as HTMLCanvasElement)
    // mod-style map and waypoints
    this.mapTiles = new MapTiles(terrain)
    // My World works offline: the map's worker loads early (after start-up, when the page is idle)
    setTimeout(() => (window.requestIdleCallback ?? ((f: () => void) => setTimeout(f, 0)))(() => this.mapTiles.warm()), 6000)
    this.waypoints = new Waypoints()
    this.minimap = new Minimap(this.mapTiles, control, world, network, this.waypoints)
    this.worldMap = new WorldMap(this.mapTiles, control, network, this.waypoints)
    this.labels = new WaypointLabels(control.camera, this.waypoints)
    // single player worlds saved on this device...
    this.saves = new Saves()
    // ...and kept in the player's account too (signed in): the same worlds on every device (a new laptop)
    this.cloud = new CloudSaves(this.saves, fn => this.serial(fn))
    this.cloud.inPlay = () => this.current?.id ?? null
    this.cloud.onCopy = (oldId, copy) => {
      // the world being played was played on another device too: the play here goes on as the copy
      this.movedIds.set(oldId, copy.id)
      if (this.current?.id === oldId) Object.assign(this.current, { id: copy.id, name: copy.name, cloudAt: undefined, syncedPlay: undefined })
    }
    this.cloud.onNote = text => (this.worldsScreen.isOpen ? this.worldsScreen.note(text, 9000) : this.toast(text, 9000))
    this.cloud.onChange = () => void this.worldsScreen.refresh(true)
    // single player worlds are personal: per Bloxity account, guests have their own
    this.worldsScreen = new WorldsScreen(
      this.saves,
      () => scopeOf(boxity.getUser()?._id),
      () => {
        const u = boxity.getUser()
        return u ? u.displayName || u.username : null
      },
      () => this.gameMode
    )
    this.worldsScreen.cloud = this.cloud
    this.worldsScreen.onPlay = meta => {
      // the title follows the world's mode (the menus after it list that mode's worlds)
      this.chooseMode(modeOf(meta))
      void this.loadWorld(meta).then(ok => {
        if (ok) !isMobile && control.control.lock()
        else {
          this.openWorlds()
          // why it did not open (an account world with no internet)
          if (this.loadNote) this.worldsScreen.note(this.loadNote, 8000)
        }
        this.loadNote = ''
      })
    }
    this.worldsScreen.onCreate = (name, seed, mode, difficulty) => {
      this.chooseMode(mode)
      void this.createWorld(name, seed, difficulty)
      !isMobile && control.control.lock()
    }
    this.worldsScreen.onCancel = () => boxity.screen('menu')
    // My World lists the title's mode only: another mode's list (its button there, an imported world of it)
    this.worldsScreen.onMode = mode => this.chooseMode(mode)
    // multiplayer menu: every join goes through joinWorld (matchmaker, by world id)
    this.mpScreen = new MultiplayerScreen()
    this.mpScreen.onJoin = (target, label) => this.joinWorld(target, { label })
    this.mpScreen.onQuickPlay = () => this.quickPlay()
    this.mpScreen.onBack = () => boxity.screen('menu')
    this.mpScreen.gameMode = () => this.gameMode
    // private servers: join with an address, or host a world only people with its address can join
    this.privateScreen = new PrivateServerScreen()
    this.privateScreen.onJoin = (target, label) => this.joinWorld(target, { label })
    this.privateScreen.onBack = () => boxity.screen('menu')
    this.privateScreen.gameMode = () => this.gameMode
    // waiting for a seat in a full world: keeps waiting in single player or while visiting another world
    this.queue = new QueueManager()
    this.queue.onJoinNow = target => this.leaveAndJoin(target)
    this.queue.onSinglePlayer = () => {
      this.mpScreen.close()
      this.openWorlds()
    }
    this.queue.onVisit = () => this.mpScreen.showBrowse('Pick a world to visit. You keep your place in the queue.')
    this.queue.onMessage = text => this.tell(text)
    document.body.classList.toggle('mobile', isMobile)
    // touch <-> mouse while playing (a touch screen laptop, DevTools' device toolbar): swap the controls
    onTouchMode(touch => {
      fitLayoutNow()
      if (touch) {
        // the mouse lock goes without opening the pause menu (pointerlockchange sees touch mode)
        if (document.pointerLockElement) document.exitPointerLock()
        if (this.playing) {
          this.joystick.init()
          this.joystick.setVisible(!this.menuOpen)
        }
      } else this.joystick.setVisible(false)
    })
    // the HUD fits every screen; touch controls size to it
    fitLayout()
    // multiplayer: the player's own changes go to the server (saved with their progress)
    let syncTimer: ReturnType<typeof setTimeout> | null = null
    this.waypoints.onChange(byPlayer => {
      if (!byPlayer || !network.connected || syncTimer) return
      syncTimer = setTimeout(() => {
        syncTimer = null
        if (network.connected) network.sendWaypoints(this.waypoints.list)
      }, WAYPOINT_SYNC_MS)
    })

    this.crossHair.className = 'cross-hair hidden'
    this.crossHair.innerHTML = '+'
    // the attack indicator: fills up again after each swing (hidden when ready)
    this.chargeEl.className = 'attack-charge hidden'
    this.chargeEl.appendChild(document.createElement('div'))
    this.crossHair.appendChild(this.chargeEl)
    document.body.appendChild(this.crossHair)
    this.hotbar.setVisible(false)
    this.refreshTitleButtons()

    // the start menu is the first screen Boxity sees
    boxity.screen('menu')

    // title: Single Player opens My World, the world list (on this device: no internet needed); in game: resume
    this.play?.addEventListener('click', () => {
      if (!this.playing) this.openWorlds()
      else if (isMobile) this.onPlay()
      else control.control.lock()
    })

    // the title is two steps: first the game mode (Survival or Creative), then the play buttons of
    // that mode with a Back to the modes. Every list (worlds, servers) then shows that mode's worlds.
    this.modePick.className = 'mode-pick'
    this.modePick.innerHTML = `
      <div class="mode-title">Choose a game mode</div>
      <div class="mode-cards">
        <button class="mode-card survival" type="button">
          <i class="mode-icon"></i><span class="mode-name">Survival</span><span class="mode-sub">Craft, build &amp; survive the night</span>
          <span class="mode-go">Play &#9654;</span>
        </button>
        <button class="mode-card creative" type="button">
          ${ONEBLOCK_OPEN ? '' : '<span class="mode-soon">New!</span>'}
          <i class="mode-icon"></i><span class="mode-name">Creative</span><span class="mode-sub">Every block, endless &amp; free</span>
          <span class="mode-go">Build &#9654;</span>
        </button>
        <button class="mode-card oneblock${ONEBLOCK_OPEN ? '' : ' soon'}" type="button"${ONEBLOCK_OPEN ? '' : ' aria-disabled="true"'}>
          <span class="mode-soon">${ONEBLOCK_OPEN ? 'New!' : 'Soon'}</span>
          <i class="mode-icon"></i><span class="mode-text"><span class="mode-name">One Block</span><span class="mode-sub">One block in the void &mdash; break it and see what comes</span></span>
          <span class="mode-go">${ONEBLOCK_OPEN ? 'Play &#9654;' : 'Coming soon'}</span>
        </button>
        <button class="mode-card skywar soon" type="button" aria-disabled="true">
          <span class="mode-soon">Soon</span>
          <i class="mode-icon"></i><span class="mode-text"><span class="mode-name">Sky War</span><span class="mode-sub">Battle on floating islands high in the sky</span></span>
          <span class="mode-go">Coming soon</span>
        </button>
      </div>`
    const modeIcons = [getItem('iron_sword')?.icon, getItem('grass_block')?.icon, getItem('chest')?.icon]
    // (Sky War's bow is its card's alone: the mode is not out yet, so no mode bar or list shows it)
    const cardIcons = [...modeIcons, getItem('bow')?.icon]
    this.modePick.querySelectorAll<HTMLElement>('.mode-icon').forEach((el, i) => {
      if (cardIcons[i]) el.style.backgroundImage = `url(${cardIcons[i]})`
    })
    this.modePick.querySelector('.survival')?.addEventListener('click', () => this.chooseMode('survival'))
    this.modePick.querySelector('.creative')?.addEventListener('click', () => this.chooseMode('creative'))
    // One Block held back (features.ts): its card only says so, with a little shake
    const oneBlockCard = this.modePick.querySelector<HTMLElement>('.oneblock')
    oneBlockCard?.addEventListener('click', () => {
      if (ONEBLOCK_OPEN) return this.chooseMode('oneblock')
      oneBlockCard.classList.remove('nudge')
      void oneBlockCard.offsetWidth
      oneBlockCard.classList.add('nudge')
      this.toast('One Block is coming soon!', 2200)
    })
    // Sky War: a mode still to come (the user, 2026-12-14): its card only says so, with the same shake
    const skyWarCard = this.modePick.querySelector<HTMLElement>('.skywar')
    skyWarCard?.addEventListener('click', () => {
      skyWarCard.classList.remove('nudge')
      void skyWarCard.offsetWidth
      skyWarCard.classList.add('nudge')
      this.toast('Sky War is coming soon!', 2200)
    })
    this.modeBack.className = 'mode-back'
    this.modeBack.type = 'button'
    this.modeBack.innerHTML = '<span class="mode-back-arrow">&#9664;</span><i class="mode-icon"></i><span class="mode-back-name">Survival</span><small>Change mode</small>'
    this.modeBack.addEventListener('click', () => this.setMenuStep('mode'))
    this.modeIcons = modeIcons
    // the mode cards, then the chosen mode's bar right above its play buttons (Quick Join first)
    ;(this.quickJoinBtn ?? this.multiplayer)?.before(this.modePick, this.modeBack)
    this.chooseMode('survival')
    this.setMenuStep('mode')

    // multiplayer: the menu (Continue, My Worlds, Browse, Create, Join by Code, Join Friend)
    this.multiplayer?.addEventListener('click', () => this.openMultiplayer())
    this.quickJoinBtn?.addEventListener('click', () => void this.quickJoinFromTitle())
    this.privateBtn?.addEventListener('click', () => this.openPrivate())
    // the pause menu of a private server's creator: its address, Copy
    this.addressEl?.addEventListener('click', e => {
      if ((e.target as HTMLElement).closest('.address-copy')) void this.copyAddress()
    })
    this.addressBanner.className = 'address-banner hidden'
    document.body.appendChild(this.addressBanner)
    this.addressBanner.addEventListener('click', e => {
      if ((e.target as HTMLElement).closest('.address-copy')) void this.copyAddress()
      else if ((e.target as HTMLElement).closest('.address-close')) this.addressBanner.classList.add('hidden')
    })

    // a world open on another server: keep retrying, the player can retry now or give up
    this.busyEl.className = 'busy-panel world-busy hidden'
    this.busyEl.innerHTML = `
      <div class="busy-box">
        <div class="busy-title">Your world is busy on another server, retrying...</div>
        <div class="busy-world"></div>
        <div class="busy-next"></div>
        <div class="busy-buttons">
          <button class="button busy-retry">Retry</button>
          <button class="button busy-cancel">Cancel</button>
        </div>
      </div>`
    document.body.appendChild(this.busyEl)
    this.busyEl.querySelector('.busy-retry')!.addEventListener('click', () => this.busyTarget && void this.joinWorld(this.busyTarget, { fromPanel: true }))
    this.busyEl.querySelector('.busy-cancel')!.addEventListener('click', () => {
      this.hideBusy()
      this.mpScreen.setStatus('')
      boxity.screen(this.mpScreen.isOpen ? 'panel' : 'menu')
    })

    // Boxity's Join button / an invite opened the game with ?roomId=: go straight in
    if (new URLSearchParams(location.search).get('roomId')) {
      setTimeout(() => void this.joinWorld({}), 0)
    }

    // server connection dropped: back to the start menu
    network.onDisconnect = code => {
      !isMobile && control.control.unlock()
      this.onExit()
      // kicked: say why on the multiplayer menu
      if (code === CLOSE_AFK || code === CLOSE_REPLACED) {
        this.openMultiplayer()
        this.mpScreen.setStatus(
          code === CLOSE_AFK
            ? `You were idle${network.afkMinutes >= 1 ? ` for ${network.afkMinutes} minute${network.afkMinutes === 1 ? '' : 's'}` : ''}, so you left the world to free your seat.`
            : 'You joined this world from another tab or device.',
          true
        )
      }
    }
    network.onAfkWarn = seconds => this.toast(`You are idle: move or you will leave the world in ${seconds} s`)

    // in game: save and exit / leave server
    this.save?.addEventListener('click', () => {
      if (network.connected) {
        this.onExit()
        return
      }
      if (!this.playing || this.exiting) return
      // the world is saved before the game leaves it; if this device would not take it, the player gets
      // it as a backup file instead (My World > Import brings it back): never lost without a word
      this.exiting = true
      void this.saveGame().then(ok => {
        this.exiting = false
        if (ok) this.flash(this.saveModal)
        else if (this.failedSave) {
          downloadFile(backupBlob(this.failedSave.meta, this.failedSave.save), backupFileName(this.failedSave.meta.name))
          this.toast('This device would not keep your world, so it was downloaded as a backup file: My World > Import brings it back', 9000)
        }
        if (this.playing) this.onExit()
      })
    })

    // guide: full screen (the cards scroll); the corner cross, Close and Esc all close it
    const closeGuide = () => {
      if (this.features?.classList.contains('hidden')) return
      this.features?.classList.add('hidden')
      boxity.screen('menu')
    }
    this.feature?.addEventListener('click', () => {
      this.features?.classList.remove('hidden')
      const body = this.features?.querySelector('.guide-body')
      if (body) body.scrollTop = 0
      boxity.screen('panel')
    })
    this.back?.addEventListener('click', closeGuide)
    document.querySelector('#guide-close')?.addEventListener('click', closeGuide)
    window.addEventListener('keydown', e => {
      if (e.key === 'Escape' && !this.features?.classList.contains('hidden')) {
        e.preventDefault()
        closeGuide()
      }
    })

    // ---- Options (the menu's Options... button, ui/options), kept on this device
    this.optionsScreen = new OptionsScreen({
      graphics: { choice: () => quality.choice(), current: () => quality.get().name, choose: c => quality.choose(c), default: DEFAULT_GRAPHICS },
      touchActions: { get: () => touchActions(), set: v => this.setTouchActions(v) },
      fullscreen: { get: () => this.isFullscreen(), set: on => this.setFullscreen(on) },
      distance: { default: q => presetOf(q).renderDistance, max: q => presetOf(q).maxDistance },
      customizeSkin: boxity.isEmbedded() ? () => boxity.showCustomizer() : null,
      onOpen: () => boxity.screen('panel'),
      onClose: () => boxity.screen('menu')
    })
    this.setting?.addEventListener('click', () => this.optionsScreen.open())
    control.tapActions = touchActions() === 'tap'
    // what each option does: now, and whenever one changes
    const applyOptions = (o: Readonly<Options>, changed: readonly OptionKey[] | null, from: ChangeSource) => {
      const has = (k: OptionKey) => !changed || changed.includes(k)
      if (has('fov')) control.setFov(o.fov)
      if (has('distLow') || has('distMedium') || has('distHigh')) this.applyDistance()
      if (has('gui')) setGuiScale(o.gui)
      if (has('showFps')) this.fps.setVisible(o.showFps)
      if (has('master')) control.audio.setMasterVolume(o.master / 100)
      if (has('music')) {
        control.audio.setMusicVolume(o.music / 100)
        control.audio.setDisabled(o.music === 0)
      }
      if (has('sfx')) control.audio.setEffectsVolume(o.sfx / 100)
      if (has('sensitivity')) control.control.pointerSpeed = o.sensitivity / 100
      if (has('invert')) control.control.invertY = o.invert
      if (has('minimap')) this.minimap.setEnabled(o.minimap)
      if (has('chat')) this.chat.setShown(this.playing && this.network.connected && o.chat)
      // the player's own changes go to Boxity's settings as well (Boxity's own come in as 'boxity')
      if (!changed || from !== 'player') return
      const out: Partial<Record<SettingKey, number | boolean>> = {}
      if (has('master')) out.master_volume = o.master
      if (has('music')) out.music_volume = o.music
      if (has('showFps')) out.show_fps = o.showFps
      if (has('sensitivity')) out.camera_sensitivity = o.sensitivity / 100
      if (Object.keys(out).length) boxity.setSetting(out)
    }
    applyOptions(options.get(), null, 'player')
    options.onChange(applyOptions)

    // quality preset (auto-detect, Boxity graphics_quality, or FPS drop) sets the view distance
    // a soft click for every button
    document.addEventListener('click', e => {
      if ((e.target as HTMLElement | null)?.closest?.('.button, button')) control.audio.playEffect('click')
    })
    this.terrain.regionRebuilds = quality.get().regionRebuilds
    this.terrain.setGrass(quality.get().grass)
    this.terrain.setFlowers3d(quality.get().flowers3d)
    this.terrain.setLod(quality.get().lodChunks)
    quality.onChange(p => {
      terrainUniforms.uPlantFar.value = p.plantDistance
      this.terrain.setGrass(p.grass)
      this.terrain.setFlowers3d(p.flowers3d)
      this.terrain.setLod(p.lodChunks)
      this.terrain.regionRebuilds = p.regionRebuilds
      this.terrain.setRadius(this.terrain.radius, p.meshMargin)
      this.applyDistance()
      this.optionsScreen?.levelChanged()
    })

    // ---- Boxity settings (strings) -> game
    boxity.onSetting.on(({ key, value }) => {
      switch (key) {
        case 'master_volume':
          options.set({ master: Math.round(parseFloat(value) || 0) }, 'boxity')
          break
        case 'music_volume':
          options.set({ music: Math.round(parseFloat(value) || 0) }, 'boxity')
          break
        case 'graphics_quality':
          quality.set(qualityFromSetting(value))
          break
        case 'show_fps':
          options.set({ showFps: value === 'true' }, 'boxity')
          break
        case 'camera_sensitivity': {
          // Boxity: 0.1 - 5 (a multiplier); the options: 10 - 300 %
          const s = parseFloat(value)
          options.set({ sensitivity: Number.isFinite(s) ? Math.round(s * 100) : 100 }, 'boxity')
          break
        }
        case 'fullscreen':
          this.boxityFullscreen = value === 'true'
          boxity.requestFullscreen(this.boxityFullscreen)
          this.optionsScreen.refresh()
          break
      }
    })

    // ---- Boxity auth: the ONE subscription drives the whole auth UI
    boxity.onUser.on(user => {
      this.renderPlayer(user)
      // signed in / out on the title screen: the world lists show that account's worlds
      void this.worldsScreen.refresh()
      void this.mpScreen.refresh()
      // signed in: this device's worlds and the account's side by side (worlds made on other devices show
      // in My World, worlds played here go up)
      if (user) void this.cloud.sync().then(() => this.worldsScreen.refresh(true))
    })
    // no Boxity at all (no SDK): no user event ever comes; the tag shows the guest name now
    this.renderPlayer(boxity.getUser())

    // ---- Boxity menu "Reset Character": instant respawn at the spawn point
    boxity.onRespawn.on(() => {
      if (!this.playing) return
      if (this.hud.deathOpen) this.hud.hideDeath()
      this.world.respawned()
      control.respawn(this.spawn.x, this.spawn.y, this.spawn.z)
      this.world.spawnedAt(this.spawn.x, this.spawn.z)
    })

    // ---- survival: death and respawn
    control.survival.onDeath = () => this.onDie()
    this.hud.onRespawn = () => this.onRespawn()
    this.hud.onTitle = () => {
      this.world.respawned()
      // single player keeps the world: the player is back at spawn next time
      if (!network.connected && this.current) {
        control.respawn(this.spawn.x, this.spawn.y, this.spawn.z)
        void this.saveGame()
      }
      this.onExit()
    }

    // ---- farming: hoe and bone meal
    control.onUse = (x, y, z) => world.useOn(x, y, z)
    control.onTrample = (x, y, z) => world.trample(x, y, z)
    // chairs: how to get up, the first few times
    let sitTips = 0
    control.onSit = on => {
      if (on && sitTips++ < 3) this.toast('Jump or Sneak to stand up')
    }
    // creative flight: say how it works the first few times (and remember the player found it: no more
    // "how to fly" hint as creative worlds start)
    let flyTips = 0
    control.onFly = on => {
      this.joystick.syncButtons()
      if (on) markFlown()
      if (on && flyTips++ < 3)
        this.toast(document.body.classList.contains('mobile') ? 'Flying: Jump rises, the down arrow sinks, Land drops' : 'Flying: hold Space to rise, Shift or V to go down, double-tap W to fly fast. Double-tap Space to drop')
    }

    // ---- beds: respawn point, sleeping through the night
    this.toastEl.className = 'toast'
    document.body.appendChild(this.toastEl)
    this.sleepEl.className = 'sleep-overlay hidden'
    this.sleepEl.innerHTML = `<div class="sleep-text">Sleeping...</div><button class="button sleep-leave">Leave Bed</button>`
    document.body.appendChild(this.sleepEl)
    this.sleepEl.querySelector('.sleep-leave')!.addEventListener('click', () => this.stopSleeping(false))
    let usedBed: [number, number, number] | null = null
    control.onUseBed = (x, y, z) => {
      if (!this.playing || this.sleeping || this.anyScreenOpen()) return
      usedBed = world.bedHead(x, y, z)
      world.sleep(x, y, z)
    }
    world.onSleep = check => {
      if (check === 'far' || !usedBed) return
      this.bed = { x: usedBed[0], y: usedBed[1], z: usedBed[2] }
      if (check === 'ok') {
        this.toast('Respawn point set')
        this.startSleeping(usedBed)
      } else if (check === 'day') this.toast('Respawn point set. You can only sleep at night')
      else this.toast('You may not rest now; there are monsters nearby')
    }
    world.onSleepers = (n, total) => {
      if (this.sleeping) this.sleepEl.querySelector('.sleep-text')!.textContent = total > 1 ? `Sleeping... ${n} / ${total} players in bed` : 'Sleeping...'
    }
    world.onMorning = () => this.stopSleeping(true)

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
    // world chat (T): lines from the server; what this player types goes to everyone in the world
    this.chat.onClose = relock
    // signs: written when put up, or with a right-click on one
    this.signEditor.onClose = relock
    this.signEditor.onDone = (x, y, z, lines) => world.writeSign(x, y, z, lines)
    control.onEditSign = (x, y, z) => {
      if (!this.playing || this.anyScreenOpen()) return
      this.signEditor.open(x, y, z, world.signLines(x, y, z))
      boxity.screen('panel')
      !isMobile && control.control.unlock()
    }
    this.chat.onSend = text => {
      if (!network.sendChat(text)) this.toast('Chat works in multiplayer worlds')
    }
    // survival multiplayer: the server picks where we come back after dying (apart from the others)
    network.onSpawnSpot = (x, y, z) => {
      this.spawn = { x, y, z }
    }
    network.onChat = (line, own) => {
      if (!options.get().chat || !network.connected) return
      this.chat.add(line, own)
      if (!own && line.from && options.get().bubbles) network.remotePlayers.showLine(line.from, line.name, line.text)
    }
    this.joystick.onChat = () => this.openChat()
    this.joystick.onSky = () => this.toggleSky()
    // Creative multiplayer: someone moved the sky for everyone
    network.onSky = (by, night, mine) => {
      this.skyShown = null
      if (night === null || mine || !by || !this.playing) return
      this.toast(night ? `${by} brought the night: lights on!` : `${by} brought the morning`, 3000)
    }
    control.onOpenStation = (kind, x, y, z) => {
      if (!this.playing || this.anyScreenOpen()) return
      const screen = kind === 'altar' ? this.enchantScreen : kind === 'anvil' ? this.anvilScreen : kind === 'smithing' ? this.smithingScreen : this.grindstoneScreen
      screen.open(x, y, z)
      boxity.screen('panel')
      !isMobile && control.control.unlock()
    }
    control.onOpenStonecutter = () => {
      if (!this.playing || this.anyScreenOpen()) return
      this.stonecutterScreen.open()
      boxity.screen('panel')
      !isMobile && control.control.unlock()
    }
    control.onOpenBackpack = () => {
      if (!this.playing || this.anyScreenOpen()) return
      world.invOp({ op: 'openPack' })
      if (!this.backpackScreen.show()) return
      boxity.screen('panel')
      !isMobile && control.control.unlock()
    }
    // chests: the world checks it (and asks the server in multiplayer), then the screen shows its slots
    let opening = false
    control.onOpenChest = async (x, y, z) => {
      if (!this.playing || this.anyScreenOpen() || opening) return
      opening = true
      const ok = await world.openChest(x, y, z)
      opening = false
      const here = this.terrain.getBlock(x, y, z)
      const screen = isAlembic(here) ? this.alembicScreen : containerSize(here) === 9 ? this.machineScreen : containerSize(here) === 5 ? this.funnelScreen : this.chestScreen
      if (!ok || !this.playing || this.anyScreenOpen() || !screen.show()) return
      control.audio.playSound('wood')
      boxity.screen('panel')
      !isMobile && control.control.unlock()
    }
    this.inventoryScreen.onClose = relock
    this.furnaceScreen.onClose = relock
    this.stonecutterScreen.onClose = relock
    this.enchantScreen.onClose = relock
    this.alembicScreen.onClose = relock
    this.anvilScreen.onClose = relock
    this.grindstoneScreen.onClose = relock
    this.smithingScreen.onClose = relock
    this.tradeScreen.onClose = relock
    this.backpackScreen.onClose = relock
    this.chestScreen.onClose = relock
    this.machineScreen.onClose = relock
    this.funnelScreen.onClose = relock
    this.worldMap.onClose = relock
    this.joystick.onInventory = () => {
      if (this.anyScreenOpen()) this.closeScreens()
      else this.openInventory(2)
    }
    this.joystick.onPause = () => {
      this.closeScreens()
      this.onPause()
    }
    this.joystick.onMap = () => {
      if (this.worldMap.isOpen) this.worldMap.close()
      else this.openWorldMap()
    }

    // keys (Options > Key Binds; defaults E inventory, M world map, B new waypoint, N minimap on / off,
    // F fullscreen; never P: Boxity's pause menu). Esc closes screens. Typing a name never triggers them.
    document.body.addEventListener('keydown', (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return
      const acts = actionsOfEvent(e)
      const inWorld = !!document.pointerLockElement && !control.survival.dead
      if (acts.includes('inventory')) {
        if (this.anyScreenOpen()) this.closeScreens()
        else if (inWorld) this.openInventory(2)
      }
      if ((acts.includes('chat') || (e.code === 'Slash' && !acts.length)) && inWorld && !this.anyScreenOpen()) {
        // the key itself is not typed into the box
        e.preventDefault()
        this.openChat()
      }
      if (acts.includes('map')) {
        if (this.worldMap.isOpen) this.worldMap.close()
        else if (inWorld && !this.anyScreenOpen()) this.openWorldMap()
      }
      if (acts.includes('waypoint') && inWorld) {
        const b = control.body
        this.waypoints.add('', b.x, b.y, b.z)
      }
      if (acts.includes('dayNight') && inWorld && !this.anyScreenOpen()) this.toggleSky()
      if (acts.includes('minimap') && this.playing) {
        if (this.world.island) this.noIsleMap()
        else options.set({ minimap: !options.get().minimap })
      }
      if (acts.includes('isleHome') && inWorld && this.world.island && !this.anyScreenOpen()) this.isleHome()
      if (acts.includes('goalSkip') && inWorld && !this.anyScreenOpen()) this.onGoalKey?.('skip')
      if (acts.includes('goalGuide') && inWorld && !this.anyScreenOpen()) this.onGoalKey?.('guide')
      if (acts.includes('trade') && inWorld && !this.anyScreenOpen()) this.tradePrompt.press()
      // One Block's pages: J the phases, K the islands (the same key closes them)
      for (const [act, kind] of [['islePhases', 'phases'], ['isleIslands', 'islands']] as const) {
        if (!acts.includes(act) || !this.world.island || !this.playing) continue
        if (this.oneBlock.pageOpen) this.oneBlock.closePages()
        else if (inWorld && !this.anyScreenOpen()) kind === 'phases' ? this.oneBlock.openPhases() : this.oneBlock.openIslands()
      }
      if (e.key === 'Escape') {
        if (this.sleeping) this.stopSleeping(false)
        this.closeScreens()
      }
      if (acts.includes('fullscreen') && this.playing) this.setFullscreen(!this.isFullscreen())
    })

    this.exit?.addEventListener('click', () => this.onExit())

    // play / pause handler
    document.addEventListener('pointerlockchange', () => {
      if (document.pointerLockElement) this.onPlay()
      else if (!this.anyScreenOpen() && !this.hud.deathOpen && this.playing && !isMobile) this.onPause()
    })

    document.addEventListener('contextmenu', e => e.preventDefault())

    // single player saves (the browser can close any time): a few seconds after progress (an item picked
    // up or used, a block broken or placed), so closing at once still keeps it; and once a minute with a
    // fresh picture for the world list
    let editsSeen = 0
    control.inventory.onChange(() => {
      if (!this.progressAt) this.progressAt = Date.now()
    })
    setInterval(() => {
      if (!this.playing || network.connected || !this.world.session) return
      const now = Date.now()
      if (this.world.playerEdits !== editsSeen) {
        editsSeen = this.world.playerEdits
        if (!this.progressAt) this.progressAt = now
      }
      if (now - this.pictureAt >= 60_000) void this.saveGame()
      else if (this.progressAt && now - this.savedAt >= Math.min(PROGRESS_SAVE_MAX_MS, Math.max(PROGRESS_SAVE_MS, this.saveCost * 1000))) void this.saveGame(false)
    }, 2000)
    // hidden or closing: at once, no picture (the write starts before the page may go); and up to the
    // account soon after (a phone may never come back to this page), at most once a minute
    const saveNow = () => {
      if (!this.playing || network.connected || !this.world.session) return
      void this.saveGame(false)
      void this.saving.then(() => this.cloud.flush(60_000))
    }
    window.addEventListener('pagehide', saveNow)
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') saveNow()
    })

    // click the world to grab the mouse again
    document.querySelector('canvas')?.addEventListener('click', (e: Event) => {
      e.preventDefault()
      if (!this.playing || this.anyScreenOpen() || this.hud.deathOpen) return
      !isMobile && control.control.lock()
    })
  }

  terrain: VoxelTerrain
  fps: FPS
  hotbar: Hotbar
  hud: Hud
  inventoryScreen: InventoryScreen
  furnaceScreen: FurnaceScreen
  stonecutterScreen: StonecutterScreen
  enchantScreen: EnchantScreen
  alembicScreen: AlembicScreen
  private burnEl = document.createElement('div')
  private burnShown = false
  private effectsTimer = 0

  /** flames on the screen while burning */
  setBurning(on: boolean) {
    if (on === this.burnShown) return
    this.burnShown = on
    this.burnEl.classList.toggle('hidden', !on)
  }
  anvilScreen: AnvilScreen
  grindstoneScreen: GrindstoneScreen
  smithingScreen: SmithingScreen
  bossEl = document.createElement('div')
  tradeScreen: TradeScreen
  private tradePrompt: TradePrompt
  raidEl = document.createElement('div')
  private raidTitle = ''

  /** a raid's bar: its wave and how much of it still stands (null: no raid near) */
  setRaid(info: RaidInfo | null) {
    this.raidEl.classList.toggle('hidden', !info)
    if (!info) return
    const title =
      info.state === 'won' ? 'Victory! The village is saved' : info.state === 'lost' ? 'Raid - the village fell' : info.state === 'wait' ? `Raid - wave ${info.wave} of ${info.waves} is coming` : `Raid - wave ${info.wave} of ${info.waves}`
    if (title !== this.raidTitle) {
      this.raidTitle = title
      ;(this.raidEl.firstElementChild as HTMLElement).textContent = title
    }
    this.raidEl.classList.toggle('won', info.state === 'won')
    ;(this.raidEl.querySelector('.raid-track > div') as HTMLElement).style.width = `${Math.round(info.left * 100)}%`
  }
  /** the level last shown (-1: a world just loaded, no level-up sound) */
  private lastLevel = -1
  backpackScreen: ContainerScreen
  chestScreen: ContainerScreen
  machineScreen: ContainerScreen
  funnelScreen: ContainerScreen
  joystick: Joystick
  /** world chat (T) */
  chat = new ChatBox()
  signEditor = new SignEditor()
  mapTiles: MapTiles
  waypoints: Waypoints
  minimap: Minimap
  worldMap: WorldMap
  labels: WaypointLabels
  /** the start / pause menu is showing */
  menuOpen = true
  /** a multiplayer join is running */
  private joining = false
  private busyEl = document.createElement('div')
  /** the world we keep trying while it is busy on another server */
  private busyTarget: WorldTarget | null = null
  private busyTimer: ReturnType<typeof setInterval> | null = null
  private busyAt = 0
  /** head block of the player's bed: respawn point (null = world spawn) */
  bed: Spawn | null = null
  sleeping = false
  private toastEl = document.createElement('div')
  private toastTimer: ReturnType<typeof setTimeout> | null = null
  private sleepEl = document.createElement('div')
  saves: Saves
  /** the account's side of the single player worlds (signed in) */
  cloud: CloudSaves
  /** worlds that became a copy of their own (played on another device too): old id -> the copy's */
  private movedIds = new Map<string, string>()
  /** why the last world chosen did not open (My World says it) */
  private loadNote = ''
  worldsScreen: WorldsScreen
  mpScreen: MultiplayerScreen
  privateScreen: PrivateServerScreen
  /** the private server's address while its creator plays in it ('' otherwise) */
  private address = ''
  private addressBanner = document.createElement('div')
  private addressTimer: ReturnType<typeof setTimeout> | null = null
  queue: QueueManager
  /** the single player world being played (null in multiplayer / on the title screen) */
  current: WorldMeta | null = null
  /** a small picture of the current view for the world list (set by main) */
  snapshot: (() => string) | null = null
  /** every shader the world may draw made now, while entering (set by main): not mid-play, when the
   *  first creature / dropped block / spark shows (a phone stalled a frame or more on each) */
  warmShaders: (() => void) | null = null
  /** seconds played since the last save */
  private unsavedPlay = 0
  /** single player: when progress not saved yet began (0: none), the last save, the last with a picture */
  private progressAt = 0
  private savedAt = 0
  private pictureAt = 0
  /** what gathering the world for the last save cost this thread (ms) */
  private saveCost = 0
  private lastUpdate = performance.now()
  private saving: Promise<boolean> = Promise.resolve(true)
  /** Save and Exit is waiting for its save */
  private exiting = false
  /** the last save this device would not take (Save and Exit hands it over as a backup file) */
  private failedSave: { meta: WorldMeta; save: WorldSave } | null = null
  /** when the player was last told a save failed (at most once a minute) */
  private saveWarned = 0
  network: Network
  control: Control
  world: GameWorld

  menu = document.querySelector('.menu')
  crossHair = document.createElement('div')
  private chargeEl = document.createElement('div')
  private chargeShown = -1

  // buttons
  play = document.querySelector('#play')
  setting = document.querySelector('#setting')
  feature = document.querySelector('#feature')
  back = document.querySelector('#back')
  exit = document.querySelector('#exit')
  save = document.querySelector('#save')
  multiplayer = document.querySelector('#multiplayer')
  privateBtn = document.querySelector('#private-server')
  /** the title's Quick Join: one tap into the busiest world of the chosen mode */
  quickJoinBtn = document.querySelector<HTMLButtonElement>('#quick-join')
  /** a Quick Join from the title is running: its button shows the connection's state */
  private quickFromTitle = false
  /** the game modes on the title (Survival, Creative, One Block; Sky War's card says Coming soon) */
  private modePick = document.createElement('div')
  /** step two's header: the chosen mode, back to the modes */
  private modeBack = document.createElement('button')

  private modeIcons: (string | undefined)[] = []
  /** the game mode chosen on the title: online lists and My World show this mode's worlds; My World makes new ones in it */
  gameMode: GameMode = 'survival'

  /** the title's step: the game modes, or the play buttons of the chosen mode */
  setMenuStep(step: 'mode' | 'play') {
    this.menu?.classList.toggle('pick-mode', step === 'mode')
  }

  /**
   * a mode card on the title: its play buttons (Quick Join, Multiplayer, Single Player, Private Server of
   * that mode; One Block is online only: Quick Join alone, back to the player's island)
   */
  chooseMode(mode: GameMode) {
    this.gameMode = mode
    this.menu?.classList.toggle('creative-mode', mode === 'creative')
    this.menu?.classList.toggle('oneblock-mode', mode === 'oneblock')
    const name = this.modeBack.querySelector('.mode-back-name')
    if (name) name.textContent = modeName(mode)
    const icon = this.modeBack.querySelector('.mode-icon') as HTMLElement | null
    const url = this.modeIcons[mode === 'creative' ? 1 : mode === 'oneblock' ? 2 : 0]
    if (icon && url) icon.style.backgroundImage = `url(${url})`
    this.modeBack.classList.toggle('creative', mode === 'creative')
    this.modeBack.classList.toggle('oneblock', mode === 'oneblock')
    // (One Block's one play button is My World; Survival and Creative have Multiplayer and Single Player only)
    const quickName = this.quickJoinBtn?.querySelector('.quick-name')
    if (quickName && !this.quickFromTitle) quickName.textContent = this.quickName()
    const sub = this.quickJoinBtn?.querySelector('.quick-sub')
    if (sub) sub.textContent = mode === 'oneblock' ? 'Your own island in a shared sky' : 'Jump into the busiest world'
    this.quickJoinBtn?.setAttribute('title', mode === 'oneblock' ? 'Play One Block online: your own island, other players all round' : 'Jump into the busiest world of this mode')
    this.setMenuStep('play')
  }

  /** One Block online, the first time on this browser: whose island is whose, and no fighting */
  private oneBlockHint() {
    try {
      if (localStorage.getItem(OB_TOLD_KEY)) return
      localStorage.setItem(OB_TOLD_KEY, '1')
    } catch {
      return
    }
    setTimeout(() => {
      if (this.playing) this.toast('Your own island! Others may visit and look round, but only your team builds here, and nobody fights in One Block. Islands: K', 7000)
    }, 2500)
  }

  /** a Peaceful world says so as it starts (the difficulty never changes, so once per entry) */
  private peacefulHint() {
    if (this.world.peaceful) this.toast('Peaceful world: no monsters, no raids, no PvP', 3500)
  }

  /** One Block: the island's panel */
  oneBlock: OneBlockPanel
  /** (the ghost probe runs every frame: one pair filled, none made) */
  private zoneOut: [number, number] = [0, 0]

  /** One Block: back onto the island (the panel's Home, H) */
  isleHome() {
    if (!this.playing) return
    const spot = this.world.isleHome()
    if (!spot) return
    this.control.teleport(spot.x, spot.y, spot.z)
    this.control.audio.playEffect('blink')
  }
  addressEl = document.querySelector('#server-address')

  // player badge (Boxity identity)
  badge = document.querySelector('#player-badge')
  badgePfp = document.querySelector('#player-pfp') as HTMLImageElement | null
  badgeName = document.querySelector('#player-name')
  badgeGems = document.querySelector('#player-gems')

  // modals
  saveModal = document.querySelector('.save-modal')
  loadModal = document.querySelector('.load-modal')
  features = document.querySelector('.features')

  /** the Options screen (ui/options) */
  optionsScreen: OptionsScreen
  /** Boxity's portal is full screen (embedded: the page itself never is) */
  private boxityFullscreen = false

  private isFullscreen() {
    return boxity.isEmbedded() ? this.boxityFullscreen : !!document.fullscreenElement
  }

  /** full screen: Boxity's portal when embedded, else the page */
  private setFullscreen(on: boolean) {
    if (boxity.isEmbedded()) {
      this.boxityFullscreen = on
      boxity.requestFullscreen(on)
      this.optionsScreen.refresh()
    } else if (on && !document.fullscreenElement) document.body.requestFullscreen?.().catch(() => {})
    else if (!on && document.fullscreenElement) document.exitFullscreen().catch(() => {})
  }

  /** touch actions: Attack / Use buttons, or tap & hold the world (kept on this device) */
  private setTouchActions(v: 'buttons' | 'tap') {
    this.joystick.setActions(v)
    this.control.tapActions = v === 'tap'
    try {
      localStorage.setItem('mc-touch-actions', v)
    } catch {
      // storage blocked: for this visit only
    }
  }

  playing = false
  spawn: Spawn = { x: 0.5, y: 64, z: 0.5 }

  // ------------------------------------------------------------ worlds

  /**
   * The render distance: the Options' distance for the graphics level in use (each level keeps its
   * own, up to its top: quality.ts). LOW's short view (a slow phone at its lowest resolution) wins.
   */
  private applyDistance() {
    const p = quality.get()
    const chosen = options.get()[DIST_KEY[p.name]]
    const r = p.short ? Math.min(chosen, p.renderDistance) : Math.min(chosen, p.maxDistance)
    const radius = Math.max(2, Math.min(8, r))
    this.chosenDistance = radius
    this.terrain.setRadius(this.realmRadius(radius))
  }

  /** the render distance the player (or the quality preset) chose */
  private chosenDistance = 4
  private realmCinder = false
  /**
   * The Cinderlands are caverns: rock above and below shows far more faces than open land, and the
   * red fog closes in anyway. There the distance is shorter (5 -> 3, 4 -> 3, 3 -> 2 chunks), which
   * keeps phones and desktops within their triangle budgets (content phase 9 measurements).
   */
  private realmRadius(r: number) {
    return this.realmCinder ? Math.max(2, r - (r >= 5 ? 2 : 1)) : r
  }
  /** the player went into / out of the Cinderlands */
  setRealm(cinder: boolean) {
    if (cinder === this.realmCinder) return
    this.realmCinder = cinder
    this.terrain.setRadius(this.realmRadius(this.chosenDistance))
  }

  /** the screen over the land being made (entering a world, a long jump) */
  enterScreen: EnterScreen

  /** put the player into the loaded world (terrain already started); title: the world's name for the entering screen */
  private enterWorld(pos: Spawn, spawn: Spawn, title: string) {
    // the land round the player is made and drawn behind the entering screen (up already when the world
    // was chosen on this device; a multiplayer world: from here)
    this.enterScreen.show(title)
    this.spawn = spawn
    // the player's place first, and the land round it asked of the terrain worker at once: it generates
    // while the main thread builds the rest below (1.4 s on a slow phone that the worker used to sit out)
    this.control.respawn(pos.x, pos.y, pos.z)
    this.terrain.update()
    // the shaders (usually compiled in the title's idle moments already), then the creature models not
    // built on the title yet, a slice at a time between the arriving chunks (not when each first walks
    // into view)
    this.warmShaders?.()
    this.inventoryScreen.warm()
    this.world.renderer.buildAllSoon()
    this.world.spawnedAt(pos.x, pos.z)
    this.control.active = true
    this.control.paused = false
    this.world.paused = false
    this.enterScreen.start()
    this.onPlay()
  }

  /**
   * Join a multiplayer world (matchmaker only: joinOrCreate with its worldId). A world busy on
   * another server shows the busy panel, which keeps retrying. Returns true when in the world.
   * fromPanel: a retry of the busy panel (one try each; the panel is the retry loop).
   */
  async joinWorld(target: WorldTarget, opts: { fromPanel?: boolean; label?: string; quick?: boolean } = {}): Promise<'joined' | 'full' | 'failed'> {
    // joins from the title show their state on the button that started them (Quick Join says what it is doing itself)
    const button = this.quickFromTitle ? null : this.multiplayer
    const fromPanel = !!opts.fromPanel
    if (this.joining || this.playing) return 'failed'
    // waiting for another world: this is a visit (the world played last stays the same)
    if (this.queue.active && !target.create && target.worldId && target.worldId !== this.queue.worldId) target = { ...target, visit: true }
    this.joining = true
    // joins from the menu show their state there; ?roomId= joins on the title button
    const onTitle = !this.mpScreen.isOpen && !this.privateScreen.isOpen
    if (onTitle && button) button.innerHTML = 'Connecting...'
    boxity.screen('lobby')
    try {
      const snap = await this.network.join(target, !fromPanel)
      // the player pressed Cancel on the busy panel while this try was running: stay out
      if (fromPanel && !this.busyTarget) {
        this.network.leave()
        if (button) button.innerHTML = 'Multiplayer'
        boxity.screen(this.mpScreen.isOpen ? 'panel' : 'menu')
        return 'failed'
      }
      this.hideBusy()
      this.mpScreen.close()
      this.privateScreen.close()
      // in the world we waited for: the server took us out of the queue
      if (this.queue.active && this.network.worldId === this.queue.worldId) void this.queue.stop(true)
      this.world.stop()
      this.terrain.newWorld(snap.seed, [], true, snap.gen)
      this.mapTiles.clear()
      // saved progress: position and stats from the server, inventory arrives as 'inv_state'
      const w = snap.welcome
      this.waypoints.set(w?.waypoints ?? [])
      this.world.setJob(w?.job ?? null)
      this.bed = w?.bed ?? null
      const spawn = w?.spawn ?? findWorldSpawn(snap.seed, snap.gen)
      this.enterWorld(w?.pos ?? spawn, spawn, w?.publicName || w?.world || 'Multiplayer')
      if (w?.survival) this.control.survival.load(w.survival)
      // the world's game mode (creative: the server runs it so too) and difficulty (Peaceful: the server
      // keeps monsters out; here hunger stays full and health comes back); One Block: the player's island
      this.world.setCreative(snap.mode === 'creative')
      this.world.setPeaceful(snap.difficulty === 'peaceful' && snap.mode === 'survival')
      this.peacefulHint()
      this.world.isleUpdate(snap.mode === 'oneblock' ? w?.isle ?? null : null, null)
      if (snap.mode === 'oneblock') {
        // this browser's island is in this world: Quick Join comes back here
        if (this.network.worldId && !target.visit) setOneBlockHome(this.network.worldId)
        this.oneBlockHint()
      }
      this.dueFlyHint()
      if (w && !w.persistent) console.log('[multiplayer] playing as a guest: progress on this server is not saved')
      // the creator is sent the address; whoever came in with it (a guest host too) has it already
      this.setAddress(w?.private ? w.invite || (target.invite && w.world ? `${w.world}-${target.invite}` : '') : '')
      if (button) button.innerHTML = 'Multiplayer'
      !isMobile && this.control.control.lock()
      return 'joined'
    } catch (e) {
      if (button) button.innerHTML = 'Multiplayer'
      if (e instanceof WorldBusyError) {
        // still busy: (re)start the panel's countdown, unless the player gave up meanwhile
        if (!fromPanel || this.busyTarget) this.showBusy(target, e.worldId)
        return 'failed'
      }
      if (fromPanel) this.hideBusy()
      // full: Quick Play picks another world; a chosen world (never swapped for another) has a queue
      if (isWorldFull(e) && (opts.quick || (target.worldId && !target.create && boxity.getToken()))) {
        if (!opts.quick) {
          this.mpScreen.setStatus('')
          this.queue.start(target, opts.label || target.worldId || '')
          boxity.screen('panel')
        }
        return 'full'
      }
      console.error('[multiplayer] could not connect', e)
      const [long, short] = isWorldMissing(e)
        ? ['That world does not exist', 'World Not Found']
        : isBadInvite(e)
          ? ['That invite code is not valid (check it with the world creator)', 'Invalid Code']
          : isWorldFull(e)
            ? ['That world is full. Sign in to Bloxity to wait for a seat.', 'World Full']
            : isWorldInactive(e)
              ? ['That world is inactive (nobody played for 14 days): only its members can join', 'World Inactive']
              : isWorldPrivate(e)
                ? ['That server is private: type its whole address with the code (like W12-7KQ)', 'Private Server']
                : ['Could not reach the server', 'Server Offline']
      if (this.privateScreen.isOpen) {
        this.privateScreen.setStatus(long, true)
        boxity.screen('panel')
      } else if (this.mpScreen.isOpen) {
        this.mpScreen.setStatus(long, true)
        boxity.screen('panel')
      } else if (this.quickFromTitle) {
        boxity.screen('menu')
        this.quickSay(short)
      } else {
        boxity.screen('menu')
        if (button) {
          button.innerHTML = short
          setTimeout(() => (button.innerHTML = 'Multiplayer'), 1500)
        }
      }
      return 'failed'
    } finally {
      this.joining = false
    }
  }

  /**
   * Quick Play: the server picks the busiest active world with a free public seat (no queue), or a
   * new world is made when every one is full. A world that filled up meanwhile: pick again.
   */
  async quickPlay(): Promise<'joined' | 'full' | 'failed'> {
    for (let attempt = 0; attempt < 3; attempt++) {
      let pick: QuickPick
      const exclude = this.queue.active ? [this.queue.worldId] : []
      try {
        // One Block: back to the island (the account's, this browser's guest's, the world remembered here)
        pick = this.gameMode === 'oneblock' ? await quickPlayOneBlock(exclude, oneBlockHome(), await boxity.guestKey()) : await quickPlay(exclude, this.gameMode)
      } catch (e) {
        this.quickStatus(e instanceof ApiError && e.kind === 'offline' ? 'Could not reach the server' : 'Quick Play is not available right now', true)
        return 'failed'
      }
      const user = boxity.getUser()
      const target: WorldTarget = pick.worldId
        ? { worldId: pick.worldId }
        : {
            create: true,
            mode: this.gameMode,
            publicName: this.gameMode === 'oneblock' ? ONE_BLOCK_WORLD : user ? `${user.displayName || user.username}'s World`.slice(0, 32) : 'New World'
          }
      this.quickStatus(
        pick.home ? 'Back to your island...' : pick.worldId ? `Joining ${pick.publicName || pick.worldId}...` : this.gameMode === 'oneblock' ? 'Opening a new sky...' : 'Every world is full: making a new one...'
      )
      const r = await this.joinWorld(target, { quick: true, label: pick.publicName || pick.worldId || '' })
      // One Block: the island is in that world, never in another (every seat taken there: rare)
      if (r === 'full' && pick.home) {
        this.quickStatus('Your sky is full: try again soon', true)
        return 'failed'
      }
      if (r !== 'full') return r
    }
    this.quickStatus('Every world filled up just now. Try again in a moment.', true)
    return 'failed'
  }

  /** Quick Play's progress: on the multiplayer menu when it is open, else on the title's Quick Join button */
  private quickStatus(text: string, bad = false) {
    if (this.quickFromTitle) this.quickSay(text, bad)
    else this.mpScreen.setStatus(text, bad)
  }

  /** the button's own name: One Block's is My World (back to the player's island); the other modes have no such button now */
  private quickName() {
    return this.gameMode === 'oneblock' ? 'My World' : 'Quick Join'
  }

  /** the Quick Join button's one line while it works (its own name again when done) */
  private quickSay(text: string, bad = false) {
    const b = this.quickJoinBtn
    if (!b) return
    const name = b.querySelector('.quick-name')
    if (name) name.textContent = text
    b.classList.toggle('busy', text !== this.quickName())
    b.classList.toggle('bad', bad)
  }

  /**
   * The title's Quick Join: the busiest world of the chosen mode with a free seat, with one tap (no
   * list). Without internet My World opens instead (its note says so; One Block, online only, says "No
   * internet"). The button says what is happening; a failure stays on it for a moment, then it is itself again.
   */
  async quickJoinFromTitle() {
    if (this.playing || this.joining || this.quickFromTitle) return
    if (!navigator.onLine) {
      if (this.gameMode === 'oneblock') {
        this.quickSay('No internet', true)
        setTimeout(() => this.quickSay(this.quickName()), 1800)
        return
      }
      this.openWorlds()
      return
    }
    const b = this.quickJoinBtn
    this.quickFromTitle = true
    if (b) b.disabled = true
    this.quickSay('Finding a world...')
    boxity.screen('lobby')
    try {
      const r = await this.quickPlay()
      if (r === 'joined') this.quickSay(this.quickName())
      else {
        // the button keeps the reason for a moment (it reads "World Full", "Server Offline"...)
        await new Promise(res => setTimeout(res, 1800))
        this.quickSay(this.quickName())
      }
    } finally {
      this.quickFromTitle = false
      if (b) b.disabled = false
      if (!this.playing) boxity.screen('menu')
    }
  }

  /** "Your world has space! Join now?": leave the world we are in (single player is saved), then join */
  private async leaveAndJoin(target: WorldTarget) {
    if (this.playing) {
      if (!this.network.connected && this.world.session) await this.saveGame()
      !isMobile && this.control.control.unlock()
      this.onExit()
    }
    this.worldsScreen.close()
    this.mpScreen.open()
    return (await this.joinWorld(target, { label: target.worldId })) === 'joined'
  }

  /** a message for the player: on the multiplayer menu when it is open, else above the hotbar */
  private tell(text: string) {
    if (this.mpScreen.isOpen) this.mpScreen.setStatus(text, true)
    this.toast(text)
  }

  /** the Private Server screen (title screen only) */
  openPrivate() {
    if (this.playing || this.joining) return
    if (!navigator.onLine) {
      this.openWorlds()
      return
    }
    this.privateScreen.open()
    boxity.screen('panel')
  }

  /**
   * The creator of a private server sees its address: a banner for a while after it starts, and a
   * line with Copy in the pause menu. '' hides both.
   */
  private setAddress(address: string) {
    this.address = address
    const html = address
      ? `<span>Private server address</span> <b class="address-code">${address.replace(/[^A-Z0-9-]/g, '')}</b> <button class="mp-copy address-copy">Copy</button>`
      : ''
    if (this.addressEl) {
      this.addressEl.innerHTML = html
      this.addressEl.classList.toggle('hidden', !address)
    }
    this.addressBanner.innerHTML = address ? `${html} <button class="address-close" aria-label="Close">×</button>` : ''
    this.addressBanner.classList.toggle('hidden', !address)
    this.addressTimer && clearTimeout(this.addressTimer)
    this.addressTimer = address ? setTimeout(() => this.addressBanner.classList.add('hidden'), 20000) : null
  }

  private async copyAddress() {
    if (!this.address) return
    try {
      await navigator.clipboard.writeText(this.address)
      this.toast(`Address ${this.address} copied: friends type it under Private Server > Join a Server`)
    } catch {
      this.toast(`Server address: ${this.address}`)
    }
  }

  /** the multiplayer menu (title screen only) */
  openMultiplayer() {
    if (this.playing || this.joining) return
    // no internet: online play cannot start; My World can (its note says so)
    if (!navigator.onLine) {
      this.openWorlds()
      return
    }
    // (also opened after a kick: back on the title, the play buttons of the mode are behind it)
    this.chooseMode(this.gameMode)
    this.mpScreen.open()
    boxity.screen('panel')
  }

  /** the busy panel: tries again every 10 s on its own, Retry tries now */
  private showBusy(target: WorldTarget, worldId: string) {
    this.busyTarget = target
    this.busyAt = performance.now()
    this.busyEl.querySelector('.busy-world')!.textContent = worldId ? `World ${worldId}` : ''
    this.busyEl.classList.remove('hidden')
    boxity.screen('panel')
    if (this.busyTimer) return
    this.busyTimer = setInterval(() => {
      if (!this.busyTarget) return
      const left = Math.max(0, 10 - Math.floor((performance.now() - this.busyAt) / 1000))
      this.busyEl.querySelector('.busy-next')!.textContent = this.joining ? 'Trying...' : `Next try in ${left} s`
      ;(this.busyEl.querySelector('.busy-retry') as HTMLButtonElement).disabled = this.joining
      if (left === 0 && !this.joining) void this.joinWorld(this.busyTarget, { fromPanel: true })
    }, 250)
  }

  private hideBusy() {
    this.busyTarget = null
    if (this.busyTimer) clearInterval(this.busyTimer)
    this.busyTimer = null
    this.busyEl.classList.add('hidden')
  }

  /** the My World screen (Single Player: the worlds on this device) */
  openWorlds() {
    if (this.playing) return
    // One Block has no single player (it is played online: Quick Join), so My World lists another mode
    if (!ONEBLOCK_SP && this.gameMode === 'oneblock') this.chooseMode('survival')
    void this.worldsScreen.open()
    boxity.screen('panel')
  }

  /** a new single player world (saved at once, so it shows in the list); difficulty: a Survival world's, for good */
  async createWorld(name: string, seedText: string, difficulty: Difficulty = 'normal') {
    // the entering screen first, on screen before the world is started (a slow phone's start takes a moment)
    this.enterScreen.show(name)
    await nextPaint()
    if (this.network.connected) this.network.leave()
    // dev tooling can pin the seed (window.__seed)
    const devSeed = import.meta.env.DEV ? (window as unknown as { __seed?: number }).__seed : undefined
    const seed = typeof devSeed === 'number' ? devSeed : seedFrom(seedText)
    const now = Date.now()
    const mode = this.gameMode
    const level = mode === 'survival' ? difficulty : 'normal'
    this.current = { id: newWorldId(), owner: scopeOf(boxity.getUser()?._id), name, mode, difficulty: level, seed, created: now, lastPlayed: now, playTime: 0, thumb: '' }
    this.unsavedPlay = 0
    // new worlds get the newest generation (finer biomes, structures); One Block: the void
    const gen = mode === 'oneblock' ? GEN_VOID : GEN_LATEST
    this.terrain.newWorld(seed, [], false, gen)
    this.mapTiles.clear()
    this.waypoints.set([])
    this.bed = null
    this.world.startLocal(undefined, { peaceful: level === 'peaceful' })
    this.peacefulHint()
    this.control.inventory.clear()
    this.world.setCreative(mode === 'creative')
    this.dueFlyHint()
    // creative: a hotbar of building blocks to start with (everything else is in the inventory, E)
    if (mode === 'creative') CREATIVE_HOTBAR.forEach((id, i) => getItem(id) && (this.control.inventory.slots[i] = { id, count: getItem(id)!.maxStack }))
    this.control.inventory.changed()
    const spawn = findWorldSpawn(seed, gen)
    this.enterWorld(spawn, spawn, name)
    void this.saveGame()
    // a second save once the view has loaded gives the world list a proper picture
    const id = this.current.id
    setTimeout(() => this.current?.id === id && this.playing && void this.saveGame(), 4000)
  }

  /** play a saved world; false when it could not be read */
  async loadWorld(meta: WorldMeta) {
    // the entering screen at the tap, while the save is read; on screen before the world is started
    this.enterScreen.show(meta.name)
    // in the account only, or played on another device since: this device gets the account's copy first
    const remote = !!(meta as ListedWorld).remote
    if (remote || this.cloud.behind(meta)) {
      this.enterScreen.step('Getting it from your account')
      if (await this.cloud.pull(meta.id)) meta = (await this.saves.entry(meta.id)) ?? meta
      else if (remote) {
        this.loadNote = navigator.onLine ? `'${meta.name}' could not be got from your account: try again soon` : `'${meta.name}' is in your account: connect to the internet to get it`
        this.enterScreen.hide()
        return false
      } else this.toast(`The newer copy of '${meta.name}' could not be got from your account: this device's copy is played`, 7000)
    }
    const d = await this.saves.load(meta.id, meta.owner)
    if (!d || typeof d.seed !== 'number') {
      console.warn('[saves] world could not be read:', meta.name)
      this.enterScreen.hide()
      return false
    }
    await nextPaint()
    if (this.network.connected) this.network.leave()
    this.current = { ...meta }
    this.unsavedPlay = 0
    // a saved world keeps the generation it was made with (saves from before have none: 1)
    const gen = typeof d.gen === 'number' ? d.gen : 1
    this.terrain.newWorld(d.seed, [], false, gen)
    if (d.edits instanceof Uint8Array) this.terrain.world.loadPackedEdits(d.edits)
    this.mapTiles.clear()
    this.waypoints.set(d.waypoints ?? [])
    this.bed = d.bed ?? null
    // the difficulty it was made with (it never changes)
    this.world.startLocal(
      { time: d.time, sky: d.sky, furnaces: d.furnaces, chests: d.chests, mobs: d.mobs, signs: d.signs, oneblock: d.oneblock, job: d.job },
      { peaceful: difficultyOfWorld(meta) === 'peaceful' }
    )
    this.peacefulHint()
    this.control.inventory.clear()
    this.control.inventory.load(d.inventory)
    this.enterWorld(d.pos ?? findWorldSpawn(d.seed, gen), d.spawn ?? findWorldSpawn(d.seed, gen), meta.name)
    this.control.survival.load(d.survival)
    this.world.setCreative(modeOf(meta) === 'creative')
    this.dueFlyHint()
    this.flash(this.loadModal)
    // just read: nothing to save yet (its picture is taken a minute in, once the land is in view)
    this.progressAt = 0
    this.savedAt = this.pictureAt = Date.now()
    return true
  }

  /**
   * save the current single player world; resolves false when it could not be written (the player is
   * told). picture: a new picture of the view for the world list (false: the last one is kept)
   */
  saveGame(picture = true): Promise<boolean> {
    const meta = this.current
    if (!meta || !this.world.session || this.network.connected) return Promise.resolve(false)
    this.savedAt = Date.now()
    this.progressAt = 0
    if (picture) this.pictureAt = this.savedAt
    // a guest world played signed in becomes the account's (made before signing in, or in the moment
    // before the portal said who is playing): it stays in this player's list from now on
    const scope = scopeOf(boxity.getUser()?._id)
    if (meta.owner === GUEST_SCOPE && scope !== GUEST_SCOPE) meta.owner = scope
    const b = this.control.body
    const gatherFrom = performance.now()
    let save: WorldSave
    try {
      // a consistent copy now; the write itself is asynchronous
      const live = structuredClone({
        inventory: this.control.inventory.toJSON(),
        survival: this.control.survival.toJSON(),
        waypoints: this.waypoints.list,
        ...this.world.saveData()
      })
      save = {
        v: 3,
        seed: this.terrain.seed,
        gen: this.terrain.genVersion,
        edits: this.terrain.world.packAllEdits(),
        pos: { x: b.x, y: b.y, z: b.z },
        spawn: { ...this.spawn },
        inventory: live.inventory,
        survival: live.survival,
        time: live.time,
        ...(live.sky ? { sky: live.sky } : {}),
        furnaces: live.furnaces,
        chests: live.chests ?? [],
        mobs: live.mobs ?? [],
        signs: live.signs ?? [],
        job: live.job,
        ...(live.oneblock ? { oneblock: live.oneblock } : {}),
        waypoints: live.waypoints,
        bed: this.bed ? { ...this.bed } : null
      }
    } catch (e) {
      // something in the world would not copy: told, not lost in silence (the next save tries again)
      console.error('[saves] could not gather the world to save', e)
      this.saveFailed()
      return Promise.resolve(false)
    }
    this.saveCost = performance.now() - gatherFrom
    // always later than the last save (the account side tells new play by it, whatever the clock does)
    meta.lastPlayed = Math.max(Date.now(), meta.lastPlayed + 1)
    meta.playTime += this.unsavedPlay
    this.unsavedPlay = 0
    try {
      const thumb = picture ? this.snapshot?.() : null
      if (thumb) meta.thumb = thumb
    } catch {
      /* no picture this time */
    }
    const snapshot = { ...meta }
    // one write at a time, in order
    this.saving = this.saving
      .then(async () => {
        // what the account side wrote to this world's entry since stays (the copy it matches, its name;
        // a copy of its own: its id)
        for (let i = 0, to = this.movedIds.get(snapshot.id); to && i < 8; i++, to = this.movedIds.get(snapshot.id)) snapshot.id = to
        const was = await this.saves.entry(snapshot.id)
        if (was) {
          snapshot.name = was.name
          snapshot.cloudAt = was.cloudAt
          snapshot.syncedPlay = was.syncedPlay
        }
        return this.saves.put(snapshot, save)
      })
      .then(ok => {
        if (ok) {
          this.failedSave = null
          // the browser is asked to keep the worlds even when the device runs short of space
          this.saves.keep()
          // signed in: into the account too, a while later (leaving the world: at once)
          this.cloud.saved(snapshot)
        } else {
          this.failedSave = { meta: snapshot, save }
          this.saveFailed()
        }
        return ok
      })
    return this.saving
  }

  /** fn after the saves under way; the saves after it wait for it (the account side of the worlds: saves/cloud.ts) */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.saving.then(() => fn())
    this.saving = run.then(
      () => true,
      () => true
    )
    return run
  }

  /** a save that did not go through: the player is told (at most once a minute), never left to find out later */
  private saveFailed() {
    const now = Date.now()
    if (now - this.saveWarned < 60_000) return
    this.saveWarned = now
    this.toast('Your world could not be saved on this device (storage full or blocked). Save and Exit gives it to you as a backup file', 7000)
  }

  private refreshTitleButtons() {
    // the world list replaces "Load Game"; Save and Exit / Leave Server only in game
    this.save?.classList.toggle('hidden', !this.playing)
  }

  // ------------------------------------------------------------ screens

  openInventory(size: 2 | 3) {
    if (!this.playing) return
    this.inventoryScreen.open(size)
    boxity.screen('panel')
    !isMobile && this.control.control.unlock()
  }

  /** the world chat's input (multiplayer only; Options > Chat Settings can hide the chat) */
  openChat() {
    if (!this.playing || this.anyScreenOpen() || this.control.survival.dead) return
    if (!this.network.connected) {
      this.toast('Chat works in multiplayer worlds')
      return
    }
    if (!options.get().chat) {
      this.toast('Chat is hidden (Options > Chat Settings)')
      return
    }
    this.chat.open()
    !isMobile && this.control.control.unlock()
  }

  /** One Block: M / N say why there is no map */
  private noIsleMap() {
    const code = isMobile ? '' : keybinds.get('isleHome')
    const key = code ? keyName(code) : ''
    this.toast(`No map in the void: Home${key ? ` (${key})` : ''} takes you back to your island`, 2600)
  }

  openWorldMap() {
    if (!this.playing) return
    if (this.world.island) {
      this.noIsleMap()
      return
    }
    this.worldMap.open()
    boxity.screen('panel')
    !isMobile && this.control.control.unlock()
  }

  /** an inventory-like screen or the world map is open (the game is not paused) */
  /** a screen owned elsewhere (the daily reward card) */
  extraOpen: (() => boolean) | null = null
  /** the goal guide keys (main.ts): skip the goal shown, or the whole guide on / off */
  onGoalKey: ((what: 'skip' | 'guide') => void) | null = null

  anyScreenOpen() {
    return (
      !!this.extraOpen?.() ||
      this.oneBlock.pageOpen ||
      this.chat.isOpen ||
      this.signEditor.isOpen ||
      this.inventoryScreen.isOpen ||
      this.furnaceScreen.isOpen ||
      this.stonecutterScreen.isOpen ||
      this.enchantScreen.isOpen ||
      this.alembicScreen.isOpen ||
      this.anvilScreen.isOpen ||
      this.grindstoneScreen.isOpen ||
      this.smithingScreen.isOpen ||
      this.tradeScreen.isOpen ||
      this.backpackScreen.isOpen ||
      this.chestScreen.isOpen ||
      this.machineScreen.isOpen ||
      this.funnelScreen.isOpen ||
      this.worldMap.isOpen ||
      this.sleeping
    )
  }

  closeScreens() {
    this.chat.close(false)
    this.signEditor.close(false)
    this.inventoryScreen.close()
    this.furnaceScreen.close()
    this.stonecutterScreen.close()
    this.enchantScreen.close()
    this.alembicScreen.close()
    this.anvilScreen.close()
    this.grindstoneScreen.close()
    this.smithingScreen.close()
    this.tradeScreen.close()
    this.backpackScreen.close()
    this.chestScreen.close()
    this.machineScreen.close()
    this.funnelScreen.close()
    this.worldMap.close()
    this.oneBlock.closePages()
  }

  /** a short message above the hotbar */
  toast(text: string, ms = 2800) {
    this.toastEl.textContent = text
    this.toastEl.classList.add('show')
    this.toastTimer && clearTimeout(this.toastTimer)
    this.toastTimer = setTimeout(() => this.toastEl.classList.remove('show'), ms)
  }

  /**
   * Creative's sun / moon (L, the touch button): the sky glides to the night and stays there (the lights
   * shine), or on to the morning. Multiplayer: the world's sky, for everyone in it.
   */
  toggleSky() {
    if (!this.playing || !this.world.creative || this.control.survival.dead) return
    const night = !this.world.skyIsNight()
    if (!this.world.goSky(night)) return
    markSkyFound()
    this.control.audio.playEffect('blink')
    const mobile = document.body.classList.contains('mobile')
    this.toast(night ? `Night falls: your lights shine. ${mobile ? 'Tap the sun' : 'L'} for the morning` : 'Good morning!', 3200)
    this.skyShown = null
  }

  /** the sun / moon button shows what a tap brings (checked each frame, drawn only when it changes) */
  private skyShown: boolean | null = null
  syncSky() {
    if (!this.playing || !this.world.creative) return
    const night = this.world.skyIsNight()
    if (night === this.skyShown) return
    this.skyShown = night
    this.joystick.setSkyNight(night)
  }

  /** a creative world is starting: say how to fly once the game is on (until the player has flown once) */
  private flyHintDue = false
  private dueFlyHint() {
    this.flyHintDue = this.world.creative && !hasFlown()
    this.skyHintDue = this.world.creative && !skyFound()
    this.skyShown = null
  }
  private skyHintDue = false

  /** lie down in the bed: the view goes to the pillow, the screen fades, Leave Bed gets up */
  private startSleeping(head: [number, number, number]) {
    this.closeScreens()
    this.sleeping = true
    this.control.paused = true
    const [hx, hy, hz] = head
    const id = this.terrain.getBlock(hx, hy, hz)
    const [fx, fz] = bedPartner(id, hx, hz)
    this.control.camera.position.set(hx + 0.5, hy + 0.75, hz + 0.5)
    this.control.camera.lookAt(fx + 0.5, hy + 1.2, fz + 0.5)
    this.sleepEl.querySelector('.sleep-text')!.textContent = 'Sleeping...'
    this.sleepEl.classList.remove('hidden')
    requestAnimationFrame(() => this.sleepEl.classList.add('dark'))
    boxity.screen('panel')
    !isMobile && this.control.control.unlock()
  }

  /** get up next to the bed (morning, Leave Bed, death, exit) */
  stopSleeping(morning: boolean) {
    if (!this.sleeping) return
    this.sleeping = false
    if (!morning) this.world.wake()
    this.sleepEl.classList.remove('dark')
    this.sleepEl.classList.add('hidden')
    const spot = this.bed ? this.spotByBed(this.bed) : null
    if (spot) this.control.teleport(spot.x, spot.y, spot.z)
    this.control.paused = false
    if (this.playing && !this.hud.deathOpen) {
      boxity.screen('gameplay')
      !isMobile && this.control.control.lock()
    }
  }

  /** a free spot next to the bed (feet position), or on it; null when the bed is gone */
  private spotByBed(bed: Spawn): Spawn | null {
    const t = this.terrain
    const id = t.getBlock(bed.x, bed.y, bed.z)
    // far away and not loaded yet: trust the saved bed, physics waits for the ground
    if (id === B.unloaded) return { x: bed.x + 0.5, y: bed.y + 0.6, z: bed.z + 0.5 }
    if (!isBedHead(id)) return null
    const [fx, fz] = bedPartner(id, bed.x, bed.z)
    const free = (x: number, y: number, z: number) => !SOLID[t.getBlock(x, y, z)] && !SOLID[t.getBlock(x, y + 1, z)] && SOLID[t.getBlock(x, y - 1, z)]
    for (const [bx, bz] of [[bed.x, bed.z], [fx, fz]])
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) {
        const x = bx + dx
        const z = bz + dz
        if (free(x, bed.y, z)) return { x: x + 0.5, y: bed.y, z: z + 0.5 }
      }
    return { x: bed.x + 0.5, y: bed.y + 0.6, z: bed.z + 0.5 }
  }

  /** The local player died: own death UI in the centre, Boxity countdown on Respawn. */
  onDie() {
    this.stopSleeping(false)
    this.closeScreens()
    // mod-style: a waypoint where you died, so you can find your things
    const b = this.control.body
    this.waypoints.setDeath(b.x, b.y, b.z)
    this.crossHair.classList.add('hidden')
    // Java drops the inventory where the player died
    this.world.die()
    this.hud.showDeath()
    !isMobile && this.control.control.unlock()
  }

  onRespawn() {
    this.world.respawned()
    // at the bed when it is still there (Java), else the world spawn
    let at: Spawn = this.spawn
    if (this.bed) {
      const spot = this.spotByBed(this.bed)
      if (spot) at = spot
      else {
        this.bed = null
        this.toast('Your home bed was missing or obstructed')
      }
    }
    this.control.respawn(at.x, at.y, at.z)
    this.world.spawnedAt(at.x, at.z)
    this.crossHair.classList.remove('hidden')
    !isMobile && this.control.control.lock()
  }

  /**
   * The name tag at the top right of the title screen (from onUserChanged): the Bloxity account's
   * name and picture, or the guest name with a GUEST mark. There is no Log in / Log out: the game
   * plays as whoever is signed in to Bloxity, else as a guest.
   */
  private renderPlayer(user: LegionUser | null) {
    const guest = user ? null : boxity.getGuest()
    const name = user ? user.displayName || user.username : boxity.guestName()
    const pfp = user ? user.pfp : guest?.pfp
    this.badge?.classList.remove('hidden')
    this.badge?.classList.toggle('guest', !user)
    this.badgeName && (this.badgeName.textContent = name)
    if (this.badgePfp) {
      this.badgePfp.src = pfp || ''
      this.badgePfp.classList.toggle('hidden', !pfp)
    }
    // no picture: the name's first letter in its place
    const initial = this.badge?.querySelector<HTMLElement>('#player-initial')
    if (initial) {
      initial.textContent = (name.replace(/^guest\s*/i, '')[0] || name[0] || '?').toUpperCase()
      initial.classList.toggle('hidden', !!pfp)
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
    // creative: how to fly, a moment after the game starts (players never found the double tap)
    if (this.flyHintDue) {
      this.flyHintDue = false
      setTimeout(() => {
        if (!this.playing || this.menuOpen || !this.world.creative || this.control.flying) return
        this.toast(document.body.classList.contains('mobile') ? 'To fly: tap Fly (or double-tap Jump)' : 'To fly: press Space twice quickly', 7000)
      }, 1200)
    } else if (this.skyHintDue) {
      // creative: the night and its lights, until the player has found the sun / moon
      this.skyHintDue = false
      setTimeout(() => {
        if (!this.playing || this.menuOpen || !this.world.creative || this.world.skyIsNight()) return
        this.toast(document.body.classList.contains('mobile') ? 'Tap the moon (top) for a night: see your lights shine' : 'Press L for a night: see your lights shine', 6000)
      }, 2500)
    }
    this.chat.setShown(this.network.connected && options.get().chat)
    if (isMobile) {
      this.joystick.init()
      this.joystick.setVisible(true)
    }
    this.menu?.classList.add('hidden')
    this.menu?.classList.remove('start')
    this.play && (this.play.innerHTML = 'Resume')
    this.save && (this.save.innerHTML = this.network.connected ? 'Leave Server' : 'Save and Exit')
    this.crossHair.classList.remove('hidden')
    this.feature?.classList.add('hidden')
    this.multiplayer?.classList.add('hidden')
    this.quickJoinBtn?.classList.add('hidden')
    this.privateBtn?.classList.add('hidden')
    this.hotbar.setVisible(true)
    this.hud.setVisible(true)
    this.minimap.setShown(true)
    this.menuOpen = false
    this.control.paused = false
    this.world.paused = false
    if (!this.playing) {
      this.playing = true
      quality.playStarted()
      boxity.gameplayStart()
    }
    // (after playing is set: before it, the first pause menu of a world had no Save and Exit / Leave Server
    // on a phone, which comes back here only from Resume)
    this.refreshTitleButtons()
    if (!this.anyScreenOpen()) boxity.screen('gameplay')
  }

  onPause = () => {
    this.menuOpen = true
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
    this.enterScreen.hide()
    this.stopSleeping(false)
    this.closeScreens()
    this.chat.setShown(false)
    this.menuOpen = true
    this.minimap.setShown(false)
    this.labels.setShown(false)
    this.hud.hideDeath()
    this.network.connected && this.network.leave()
    this.control.active = false
    this.world.stop()
    this.terrain.stop()
    this.playing = false
    this.menu?.classList.remove('hidden')
    this.menu?.classList.add('start')
    // the title starts again from the game modes
    this.setMenuStep('mode')
    this.play && (this.play.innerHTML = 'Single Player')
    // a single player world left: what waits goes up to the account now (after its last save)
    if (this.current) void this.saving.then(() => this.cloud.flush())
    this.current = null
    this.feature?.classList.remove('hidden')
    this.multiplayer?.classList.remove('hidden')
    this.quickJoinBtn?.classList.remove('hidden')
    this.privateBtn?.classList.remove('hidden')
    this.setAddress('')
    this.hotbar.setVisible(false)
    this.joystick.setVisible(false)
    this.hud.setVisible(false)
    this.crossHair.classList.add('hidden')
    this.refreshTitleButtons()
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
    // the effects list, four times a second (the DOM changes only when a second ticks)
    if (++this.effectsTimer >= 15) {
      this.effectsTimer = 0
      this.hud.setEffects(shownEffects(this.control.inventory.effects, this.world.time), this.playing)
      this.alembicScreen.render()
    }
    this.hud.setAir(this.control.air / 15)
    // the attack indicator, in 16 steps (the DOM changes only when a step does)
    const step = this.playing ? Math.floor(this.control.attackCharge * 16) : 16
    if (step !== this.chargeShown) {
      this.chargeShown = step
      this.chargeEl.classList.toggle('hidden', step >= 16)
      ;(this.chargeEl.firstElementChild as HTMLElement).style.width = `${(step / 16) * 100}%`
    }
    // a screen opened over a drawn bow / raised shield / meal: it stops
    if (this.control.using && (!this.playing || this.anyScreenOpen() || this.menuOpen)) this.control.cancelUse()
    // play time of the single player world (the menu pauses it)
    const now = performance.now()
    if (this.playing && this.current && !this.menuOpen) this.unsavedPlay += Math.min(1, (now - this.lastUpdate) / 1000)
    this.lastUpdate = now
    if (!this.playing) {
      this.tradePrompt.update(false)
      return
    }
    this.minimap.update()
    this.worldMap.update()
    this.syncSky()
    const b = this.control.body
    const free = !this.menuOpen && !this.anyScreenOpen() && !this.hud.deathOpen
    this.labels.setShown(free)
    this.labels.update(b.x, b.y, b.z)
    this.tradePrompt.update(free && !this.control.survival.dead)
  }
}
