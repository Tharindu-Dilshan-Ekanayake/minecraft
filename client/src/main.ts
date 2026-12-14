// first: the stand-ins older browsers need (before any other module runs)
import './polyfills'
import { boxity } from './bloxity'
import { bootDone, bootFail, bootStep } from './boot'
import Core from './core'
import Control from './control'
import Player from './player'
import VoxelTerrain from './voxel'
import { blockIcon, paintAtlas, paintAtlasIdle } from './voxel/atlas'
import { setWaterView, terrainUniforms, warmTerrain } from './voxel/material'
import LampHalos from './voxel/halos'
import { addHeldLight, beginHeldLights, endHeldLights, heldGlow } from './voxel/heldLight'
import Sky, { NO_SKY_EVENT, setSkyColor, type SkyEvent } from './sky'
import { eventKnobs } from './events'
import { knobNumber, knobString, knobTurned, type EventWeather, type KnobValues } from '../../server/src/sim/knobs.ts'
import Weather from './weather'
import UI from './ui'
import Audio from './audio'
import Network, { preloadMultiplayer } from './network'
import { startOnlineCount } from './network/online'
import FirstPersonHand, { type HandState } from './hand'
import BlockParticles from './particles'
import Drips from './world/drips'
import Beams from './beams'
import GhostEdge from './ghostEdge'
import type { EffectName } from './audio/effects'
import { isCinder } from '../../server/src/sim/cinder.ts'
import { isDrift } from '../../server/src/sim/drift.ts'
import { isSky } from '../../server/src/sim/skylands.ts'
import { OPAQUE } from '../../server/src/sim/blocks.ts'
import { ACT_BOW, ACT_EAT, ACT_GUARD, ACT_HURT, ACT_MINE, ACT_SIT, ACT_SNEAK, ACT_SPRINT, DAY_LENGTH, HEIGHT, SEA_LEVEL } from '../../server/src/sim/constants.ts'
import { MIDNIGHT, SUN_SETS, daylight, isDaytime, timeOfDay } from '../../server/src/sim/time.ts'
import GameWorld from './world'
import { setBlockIconPainter, warmIcons } from './items'
import { quality } from './bloxity/quality'
import { setHeldModels } from './bloxity/avatar'
import { options } from './ui/options/store'

// the UI font: Pixelify Sans (SIL Open Font License 1.1), ~8 KB woff2 for Latin
import '@fontsource/pixelify-sans/400.css'
import './style.css'
import { paintTitleBackground, showTitlePhoto } from './ui/titlebg'
import { frameClock, isMobile } from './utils'
import { stepKindOf } from './audio/underfoot'
import Achievements from './achievements'
import FeatsUI from './ui/feats'
import Daily from './daily'
import DailyUI from './ui/daily'
import InviteUI, { keepRefFromUrl } from './ui/invite'
import { referClaim } from './network/api'
import { FRIEND_ITEM } from '../../server/src/sim/refer.ts'
import { getItem } from './items'
import { rewardOf } from '../../server/src/sim/daily.ts'
import { jobText } from '../../server/src/sim/jobs.ts'
import { GameSession } from '../../server/src/sim/session.ts'
import { PROFESSIONS } from '../../server/src/sim/content/data/townsfolk.ts'
import { scopeOf } from './saves'
import { supportBlock } from './control/physics'
import { Color } from 'three'
import { nextGoal } from './goals'
import { stageInfo } from '../../server/src/sim/oneblock.ts'

// boot timeline (performance marks 'mb:*': read by the load-time test; a handful, once)
performance.mark('mb:main')
// the title picture: a still photo of the most beautiful spot in the world (the game's own render);
// the smaller one on phones, LOW and small screens. (The picture painted in code for while it downloads
// is painted after the menu first shows, and only if the photo is not in by then)
showTitlePhoto(isMobile || quality.get().name === 'LOW' || Math.max(screen.width, screen.height) * devicePixelRatio < 1500)
// block item icons: drawn from the atlas when first shown (none at boot)
setBlockIconPainter(blockIcon)

// content is data (server/src/sim/content): every recipe, drop and item reference must resolve.
// Checked in dev only (and by the server at every start): left out of the production bundle.
if (import.meta.env.DEV) {
  void import('../../server/src/sim/checkContent.ts').then(({ checkContent, contentSummary }) => {
    const problems = checkContent()
    if (problems.length) console.error(`[content] ${problems.length} problem(s):` + ['', ...problems].join(String.fromCharCode(10) + '  '))
    else console.log(`[content] ${contentSummary()}`)
  })
}

/**
 * The platform SDK's script loads beside this one (index.html: async; on a slow phone it is in 1.5 s
 * after the game's code). The engine and the terrain worker start meanwhile; the SDK is waited for only
 * before its first use (boxity.init). Failed or blocked: the game runs without it (15 s at most).
 */
const sdkArrived = () => {
  const w = window as unknown as { __sdkLoad?: Promise<boolean> }
  return Promise.race([w.__sdkLoad ?? Promise.resolve(false), new Promise<boolean>(resolve => setTimeout(() => resolve(false), 15000))])
}
bootStep('Starting engine...', 75)
// boot yields to the browser between its big steps: the loading bar moves, and the terrain worker
// (which can only start loading once the page yields) generates the title world while the menu is built
const nextTask = () => new Promise<void>(resolve => setTimeout(resolve, 0))
await nextTask()

let core: Core
try {
  core = new Core()
} catch (e) {
  // no 3D graphics (WebGL blocked or switched off, or a very old device): the boot screen says so and
  // what to try, instead of a blank page (the platform is told the loading is over)
  bootFail('webgl')
  await sdkArrived()
  boxity.init()
  boxity.loadingEnd()
  throw e
}
const camera = core.camera
const scene = core.scene
const renderer = core.renderer
performance.mark('mb:engine')

const player = new Player()
const audio = new Audio(camera)
// the terrain worker: its script downloads and starts while the SDK is still on its way
const terrain = new VoxelTerrain(scene, camera)

// Boxity: init() once, before any other SDK namespace is used
await sdkArrived()
boxity.init()
boxity.loadingStep('Preparing the world...')
bootStep('Preparing the world...', 85)
const sky = new Sky(scene, camera, core.ambient, core.sun)
// rain, snow and thunderstorms (one draw call for all the drops; the same weather for everyone of a world)
const weather = new Weather(scene, camera)
weather.onStrike = distance => audio.thunder(distance)
const control = new Control(scene, camera, player, terrain, audio)

// the title screen shows a still photo (above). The live world behind the menu that the photo was
// taken from is dev tooling only now (?titleworld=1: re-taking the photo, A/B checks): in a real
// game nothing is generated or drawn until a world is entered.
const liveTitle = import.meta.env.DEV && new URLSearchParams(location.search).has('titleworld')
const titleWorld = liveTitle
  ? new (await import('./ui/titleworld')).default(terrain, camera, () => !ui.playing && !!ui.menu?.classList.contains('start') && !ui.menu.classList.contains('hidden'))
  : null
if (titleWorld && !new URLSearchParams(location.search).get('roomId')) titleWorld.preload()
// (that dev-only live world draws blocks behind the menu at once: their pictures painted now)
if (titleWorld) paintAtlas()
await nextTask()

// multiplayer (Colyseus through the Boxity matchmaker)
const network = new Network(scene, camera)
// blocks, mobs, items, furnaces: server rules online, the same rules locally offline
const world = new GameWorld(scene, camera, terrain, control, network)

boxity.loadingStep('Preparing menu...')
bootStep('Preparing menu...', 95)
const ui = new UI(terrain, control, network, world, renderer)
performance.mark('mb:ui')

// the first-person hand: the avatar's own arm and the held item, drawn over the world
const hand = new FirstPersonHand(renderer, (x, y, z) => terrain.getBlock(x, y, z), camera)
scene.add(hand.anchor)
// other players hold the same item models as the first-person hand
setHeldModels(id => hand.heldModel(id))
// the hotbar's items: their hand models are built ahead in idle moments (no hitch when one is picked)
control.inventory.onChange(() => hand.warm(control.inventory.slots.slice(0, 9).map(s => s?.id)))
control.onSwing = () => {
  hand.swingOnce()
  // others see the swing (a counter, mod 256)
  network.swings = (network.swings + 1) & 255
}
const handState: HandState = {
  visible: false,
  heldId: null,
  mining: false,
  speed: 0,
  onGround: false,
  eye: camera.position,
  yaw: 0,
  pitch: 0,
  use: '',
  useTime: 0,
  draw: 0,
  offId: null
}
// two render passes a frame (world, hand): the draw call / triangle counters cover both
renderer.info.autoReset = false

// crumbs fall off broken blocks on every preset (HIGH 64, MEDIUM 48, LOW 32: one draw call, 2 triangles
// each); sparks, hearts, splashes and motes on MEDIUM / HIGH only. Options: Particles All / Fewer / OFF
const PARTICLE_SHARE = { all: 1, fewer: 0.4, off: 0 } as const
const particles = new BlockParticles(
  scene,
  (x, y, z) => terrain.getBlock(x, y, z),
  () => {
    const q = quality.get().name
    return Math.round((q === 'LOW' ? 32 : q === 'MEDIUM' ? 48 : 64) * PARTICLE_SHARE[options.get().particles])
  },
  () => {
    const q = quality.get().name
    return Math.round((q === 'LOW' ? 0 : q === 'MEDIUM' ? 8 : 14) * PARTICLE_SHARE[options.get().particles])
  }
)
// lamps glow at night (MEDIUM / HIGH: one draw call, at most 64 halos; none by day)
const halos = new LampHalos(terrain)
scene.add(halos.mesh)
// achievements: milestones kept per account on this device; a gold banner and a chime when one is reached
const feats = new Achievements(() => scopeOf(boxity.getUser()?._id))
const featsUI = new FeatsUI(feats)
feats.onUnlock = f => {
  featsUI.show(f)
  audio.playEffect('achieve')
  renderGoal()
}
featsUI.onToggle = open => boxity.screen(open ? 'panel' : 'menu')
document.querySelector('#feats')?.addEventListener('click', () => featsUI.open())
control.inventory.onChange(() => feats.items(control.inventory.seen))
world.onFeat = (kind, what) => feats.note(kind, what)
// One Block: a phase finished, an epic chest, the Wyrm fallen over the island
ui.oneBlock.onNews = news => {
  if (news === 'phase' || news === 'wyrm') feats.note('isle', 'phase')
  else if (news === 'chest_epic') feats.note('isle', 'epic')
  else if (news === 'victory') feats.note('isle', 'cycle')
}
{
  const setCreative = world.setCreative.bind(world)
  world.setCreative = on => {
    setCreative(on)
    feats.creative = on
  }
}
{
  const morning = world.onMorning
  world.onMorning = () => {
    morning?.()
    feats.note('morning')
  }
  // a trade's new view while the screen is open: one went through
  const trades = world.onTrades
  world.onTrades = view => {
    if (ui.anyScreenOpen()) feats.note('trade')
    trades?.(view)
  }
}
// the daily reward: a gift each day the player comes back, better through a week's streak
const daily = new Daily(() => scopeOf(boxity.getUser()?._id))
const dailyUI = new DailyUI()
dailyUI.onToggle = open => {
  boxity.screen(open ? 'panel' : 'menu')
  if (!isMobile) open ? control.control.unlock() : ui.playing && control.control.lock()
}
/** the server's word on an account's daily reward (multiplayer); null: guest / single player (the device's record) */
let dailyServer: import('./network').DailyMessage | null = null
let dailyOffered = false
const rewarded = (day: number, streak: number) => {
  audio.playEffect('reward')
  ui.toast(`Day ${day} gift: ${rewardOf(day).map(s => `${s.count} ${getItem(s.id)?.name ?? s.id}`).join(' + ')}`, 3600)
  feats.note('streak', streak)
}
network.onDaily = m => {
  dailyServer = m
  if (m.rec) daily.mirror(m.rec)
  if (m.claimed) rewarded(m.day, m.streak)
}
const offerDaily = () => {
  if (dailyOffered || !ui.playing || ui.anyScreenOpen()) return
  // a first ever session is for finding the feet: the gift waits for the next time
  try {
    if (!localStorage.getItem('minebuild-played')) {
      localStorage.setItem('minebuild-played', '1')
      dailyOffered = true
      return
    }
  } catch {
    /* no storage: the gift is offered as before */
  }
  const state = world.online && dailyServer ? dailyServer : daily.state()
  if (!state.claimable) return
  dailyOffered = true
  dailyUI.show(state, () => {
    if (world.online && dailyServer) {
      world.claimDaily(state.day)
      return
    }
    const streak = daily.claim()
    if (!streak) return
    world.claimDaily(state.day)
    rewarded(state.day, streak)
  })
}
// Invite a friend (ui/invite): the friend code to share, a friend's code to enter, the jade for both
keepRefFromUrl()
const inviteUI = new InviteUI({ toast: (text, ms) => ui.toast(text, ms), inRoom: () => network.connected })
inviteUI.onToggle = open => boxity.screen(open ? 'panel' : 'menu')
ui.extraOpen = () => dailyUI.isOpen || inviteUI.isOpen
document.querySelector('#invite-friend')?.addEventListener('click', () => inviteUI.open())
{
  const icon = document.querySelector<HTMLElement>('.invite-pill-icon')
  const jade = getItem(FRIEND_ITEM)?.icon
  if (icon && jade) icon.style.backgroundImage = `url(${jade})`
}
document.querySelector('#invite-btn')?.addEventListener('click', () => inviteUI.open())
const friendJade = (jade: number) => {
  audio.playEffect('reward')
  ui.toast(`+${jade} Jade from Invite a friend!`, 3600)
}
network.onReferJade = friendJade
/** single player: jade the claim handed out while no world could take it (kept for the next one) */
const STASH_KEY = 'minebuild-refer-stash'
const stashed = () => {
  try {
    return Math.max(0, Math.floor(Number(localStorage.getItem(STASH_KEY)) || 0))
  } catch {
    return 0
  }
}
const setStash = (n: number) => {
  try {
    if (n > 0) localStorage.setItem(STASH_KEY, String(n))
    else localStorage.removeItem(STASH_KEY)
  } catch {
    /* no storage */
  }
}
/** a world that takes the jade: Survival or One Block (Creative has everything anyway) */
const jadeWorld = () => ui.playing && !world.creative
let jadeAsking = false
/** the jade waiting for this account into the world being played (multiplayer: the server does it) */
const giveFriendJade = async () => {
  if (!jadeWorld()) return
  if (network.connected) return network.sendReferClaim()
  let jade = stashed()
  if (boxity.getToken() && !jadeAsking) {
    jadeAsking = true
    try {
      jade += (await referClaim()).jade
    } catch {
      /* the server not reachable: the jade stays there for next time */
    } finally {
      jadeAsking = false
    }
  }
  if (jade <= 0) return
  if (!jadeWorld() || network.connected) return setStash(jade)
  setStash(0)
  world.giveLocal(FRIEND_ITEM, jade)
  friendJade(jade)
}
inviteUI.onUsed = () => void giveFriendJade()
// signed in (at start or later) with a code from an invite link: use it
boxity.onUser.on(user => {
  if (user) void inviteUI.usePending()
})
void inviteUI.usePending()
control.onPlayable = () => {
  setTimeout(offerDaily, 1800)
  // (multiplayer hands out the waiting jade itself on joining)
  if (!network.connected) setTimeout(() => void giveFriendJade(), 2600)
}
// the job tracker: the errand taken from the townsfolk, top left while playing (jobs.ts)
// top left: the next goal (Survival) above the job from a townsperson
const notes = document.createElement('div')
notes.className = 'hud-notes'
document.body.appendChild(notes)
const goalHud = document.createElement('div')
goalHud.className = 'goal-hud hidden'
notes.appendChild(goalHud)
const jobHud = document.createElement('div')
jobHud.className = 'job-hud hidden'
notes.appendChild(jobHud)
let goalShown = ''
// goals the player skipped (kept per account on this device); the whole guide can be hidden (Options, Y)
const SKIP_KEY = 'minebuild-goal-skips:'
let skipScope = ''
let skipped = new Set<string>()
const skipsNow = () => {
  const sc = scopeOf(boxity.getUser()?._id)
  if (sc !== skipScope) {
    skipScope = sc
    try {
      const raw = JSON.parse(localStorage.getItem(SKIP_KEY + sc) ?? '[]')
      skipped = new Set(Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : [])
    } catch {
      skipped = new Set()
    }
  }
  return skipped
}
const goalSurvival = () => ui.playing && !feats.creative && !document.body.classList.contains('oneblock')
/** the first step of the story not done (or skipped) yet, in Survival only (Creative and One Block have their own play) */
const renderGoal = () => {
  const on = goalSurvival() && options.get().goals
  const sk = skipsNow()
  const g = on ? nextGoal(id => feats.has(id) || sk.has(id)) : null
  const key = g ? `${g.layerIndex}.${g.index}.${g.goal.feat}` : on ? 'done' : ''
  if (key === goalShown) return
  goalShown = key
  goalHud.classList.toggle('hidden', !key || key === 'done')
  if (!g) return
  goalHud.innerHTML = `<div class="goal-top"><small>Next goal <i>· ${g.layer}</i> ${g.index + 1}/${g.of}</small><button type="button" data-g="skip" title="Skip this goal" aria-label="Skip this goal">»</button><button type="button" data-g="hide" title="Hide the goal guide" aria-label="Hide the goal guide">×</button></div><b>${g.goal.text}</b><em>${g.goal.hint}</em>`
}
const skipGoal = () => {
  const g = options.get().goals && goalSurvival() ? nextGoal(id => feats.has(id) || skipsNow().has(id)) : null
  if (!g) return
  skipsNow().add(g.goal.feat)
  try {
    localStorage.setItem(SKIP_KEY + skipScope, JSON.stringify([...skipped]))
  } catch {
    /* no storage: skipped for this visit */
  }
  renderGoal()
}
const toggleGuide = (on: boolean) => {
  options.set({ goals: on })
  if (!on && goalSurvival()) ui.toast(`Goal guide hidden: ${isMobile ? 'Options > Accessibility' : 'the Y key'} brings it back`, 3600)
}
goalHud.addEventListener('click', e => {
  const what = (e.target as HTMLElement).closest('button')?.dataset.g
  if (what === 'skip') skipGoal()
  else if (what === 'hide') toggleGuide(false)
})
ui.onGoalKey = what => {
  if (!goalSurvival()) return
  if (what === 'skip') skipGoal()
  else toggleGuide(!options.get().goals)
}
options.onChange(renderGoal)
let jobShown = ''
const renderJob = () => {
  const j = world.job
  const text = !j || !ui.playing ? '' : `${PROFESSIONS[j.prof]?.name ?? ''}|${jobText(j, id => getItem(id)?.name ?? id)}|${j.kind === 'bring' ? Math.min(j.need, control.inventory.count(j.item ?? '')) : j.have}|${j.need}`
  if (text === jobShown) return
  jobShown = text
  jobHud.classList.toggle('hidden', !text)
  if (!text) return
  const [by, what, have, need] = text.split('|')
  jobHud.innerHTML = `<small>Job for the ${by}</small><b>${what}</b><em>${have} / ${need}</em>`
  jobHud.classList.toggle('ready', Number(have) >= Number(need))
}
world.onJob = job => {
  renderJob()
  if (job) ui.toast(`Job taken: ${jobText(job, id => getItem(id)?.name ?? id)}`, 3000)
}
control.inventory.onChange(renderJob)
// Star Fall: the streak across the sky, and a word on where it fell (the compass way from the player)
const compass = (dx: number, dz: number) => {
  const a = ((Math.atan2(dx, -dz) * 180) / Math.PI + 360) % 360
  return ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'][Math.round(a / 45) % 8]
}
world.onStar = (kind, x, y, z, who) => {
  const b = control.body
  if (kind === 'fall') {
    world.renderer.star(x, y, z, 3)
    const d = Math.hypot(x - b.x, z - b.z)
    ui.toast(`A star is falling to the ${compass(x - b.x, z - b.z)}, ${Math.round(d)} blocks away! First to reach it keeps it.`, 6000)
    return
  }
  if (who === 'me') ui.toast(`You caught the fallen star! ${GameSession.STAR_LOOT.map(s => `${s.count} ${getItem(s.id)?.name ?? s.id}`).join(', ')}`, 5000)
  else if (!world.online) ui.toast('The fallen star is gone.', 3000)
}
let featsAt = 0
control.onBroken = (x, y, z, id) => {
  particles.burst(x, y, z, id)
  feats.note('break', id)
}
// a block put down: a little dust puffs out round its foot
control.onPlaced = (x, y, z, id) => {
  particles.settle(x, y, z, id)
  feats.note('place', id)
}
// chips fly off the face being dug
control.onDig = (x, y, z, id, nx, ny, nz) => particles.chips(x, y, z, id, nx, ny, nz)
// content phase 12: star beacon beams
const beams = new Beams(scene, terrain)
// One Block: the safe edge's glass tiles round the player's feet
const ghostEdge = new GhostEdge(scene, terrain)
// Soaked Moss drips now and then (looks only: off with the particles); a drop that lands near plinks
const drips = new Drips(terrain, particles, (x, y, z) => audio.playEffectAt('drip', x, y, z, 7))
world.onHitMob = (x, y, z, crit) => crit && particles.sparks(x, y, z)
// creatures: hearts when in love, their sounds near the player
world.renderer.onHearts = (x, y, z) => particles.hearts(x, y, z)
// a killed mob, after it tipped over: a little white puff (none on LOW)
world.renderer.onPoof = (x, y, z) => particles.motes(x, y, z, '#ececec', 12, false)
// content phase 9: splash potions and fireballs burst (drops of colour, a sound near the player)
world.renderer.onBurst = (x, y, z, color, big, potion) => {
  particles.splash(x, y, z, color, big)
  const p = camera.position
  if ((x - p.x) ** 2 + (y - p.y) ** 2 + (z - p.z) ** 2 < 24 * 24) audio.playEffect(potion ? 'splash' : 'fireball')
}
// content phase 10: townsfolk and raids (glints, fangs, cures; a raid's horn and fanfare carry far)
const SPELLS: Record<string, [string, number, boolean, EffectName | null]> = {
  fangs: ['#8a8a96', 10, true, 'fangs'],
  drink: ['#b060d0', 6, false, 'munch'],
  cure: ['#f0c040', 10, false, 'enchant'],
  cured: ['#44e070', 14, false, 'levelup'],
  work: ['#44e070', 6, false, null],
  levelup: ['#44e070', 14, false, 'levelup'],
  // a job handed in to a townsperson (jobs.ts): gold, the reward chime
  job_done: ['#ffd84a', 12, false, 'reward'],
  // Star Fall: the shard lands (a pale burst), a player takes it (a shower of light, the chime)
  star_land: ['#bfe8ff', 22, true, 'shatter'],
  star_claim: ['#ffffff', 30, true, 'reward'],
  convert: ['#3a6a30', 10, false, 'groan'],
  peddler: ['#5a7ad0', 8, false, 'hmm'],
  // content phase 11: machines
  piston: ['#9a9a9a', 0, false, 'piston'],
  click: ['#9a9a9a', 0, false, 'click'],
  launch: ['#9a9a9a', 0, false, 'launch'],
  craft: ['#84b0ec', 6, false, 'craft'],
  fizz: ['#606870', 8, false, 'fizz'],
  // content phase 12
  blink: ['#b070ff', 10, false, 'blink'],
  crystal: ['#f0a0ff', 16, true, 'shatter'],
  brush: ['#d8c890', 6, false, 'brush'],
  roar_wyrm: ['#a060ff', 0, false, 'roar'],
  roar_revenant: ['#ff7a30', 12, true, 'roar'],
  // a monster gone in a puff where a player (re)spawns (its sound below: once for the lot)
  poof: ['#d4d4d4', 12, true, null],
  // Thirsty Moss drinking (its drops below); Soaked Moss squeezed into a bucket (a spray, below), drying on heat
  soak: ['#5290ea', 0, false, 'slurp'],
  squeeze: ['#5290ea', 0, false, 'squeeze'],
  steam: ['#e6ecf0', 16, false, 'steam'],
  // One Block: the island's next block (a puff of light), a chest (gold), a rare block (glitter), a new phase,
  // a phase's reward chest beside the block (a gold burst on it)
  isle_pop: ['#efe6ff', 8, false, 'isle_pop'],
  isle_chest: ['#ffd84a', 18, true, 'isle_chest'],
  isle_lucky: ['#7fffd4', 24, true, 'isle_lucky'],
  isle_phase: ['#ffffff', 30, true, 'isle_phase'],
  isle_reward: ['#ffd84a', 26, true, 'isle_reward'],
  // a rare chest (a blue burst), an epic chest (a big purple one), a monster in the next block (red embers, a growl)
  isle_rare: ['#5ab4ff', 28, true, 'isle_rare'],
  isle_epic: ['#c86bff', 44, true, 'isle_epic'],
  isle_warn: ['#ff3a2a', 16, false, 'isle_warn']
}
let poofAt = 0
world.onSpell = (kind, x, y, z) => {
  if (kind === 'horn' || kind === 'victory') {
    audio.playEffect(kind === 'horn' ? 'horn' : 'fanfare')
    return
  }
  if (kind === 'poof' && performance.now() - poofAt > 250) {
    poofAt = performance.now()
    audio.playEffect('fizz')
  }
  if (kind === 'soak') particles.drink(x, y, z)
  if (kind === 'squeeze') particles.splash(x, y + 0.2, z, '#5290ea', false)
  const s = SPELLS[kind]
  if (!s) return
  if (s[1]) particles.motes(x, y, z, s[0], s[1], s[2])
  const p = camera.position
  if (s[3] && (x - p.x) ** 2 + (y - p.y) ** 2 + (z - p.z) ** 2 < 24 * 24) audio.playEffect(s[3])
}
/** what the realm and the player's eyes do to the sky (no allocation per frame) */
const skyMood = { cinder: false, vision: false, dark: false, drift: false, cave: 0, tint: new Color(1, 1, 1), tintK: 0 }
/** in the Skylands now (the body's realm-sky class) */
let inSkylands = false
/**
 * One Block: the phase of the island the player plays gives it its own feel near it (within ISLE_MOOD
 * blocks): the sky and fog drawn towards the phase's colour, its flakes drifting down (snow in the
 * Frozen Peaks, petals in the Blossom Wilds, ash in the Cinderlands...), no rain in a dry phase. Eased
 * over a few seconds; looked at 4x a second (no allocation: the colours are set, not made).
 */
const ISLE_MOOD = 150
let isleTintAt = ''
let isleFlakesAt = ''
let isleTintK = 0
let isleAmount = 0
let isleTimer = 0
const isleMood = (delta: number) => {
  if ((isleTimer -= delta) <= 0) {
    isleTimer = 0.25
    const i = world.island
    const p = camera.position
    const look = i && ui.playing && Math.abs(p.x - i.x - 0.5) < ISLE_MOOD && Math.abs(p.z - i.z - 0.5) < ISLE_MOOD ? stageInfo(i.s).look : undefined
    if (look && look.tint !== isleTintAt) {
      isleTintAt = look.tint
      skyMood.tint.set(look.tint)
    }
    // (the flakes: none on LOW, fewer on MEDIUM; their colour as soon as they are asked for)
    const q = quality.get().name
    isleTintK = look?.k ?? 0
    isleAmount = look?.flakes && q !== 'LOW' ? (look.amount ?? 0.3) * (q === 'MEDIUM' ? 0.7 : 1) : 0
    if (look?.flakes && look.flakes !== isleFlakesAt) {
      isleFlakesAt = look.flakes
      weather.isle.color.set(look.flakes)
    }
    weather.isle.dry = !!look?.dry
  }
  skyMood.tintK += (isleTintK - skyMood.tintK) * Math.min(1, delta * 0.6)
  if (skyMood.tintK < 0.002) skyMood.tintK = 0
  weather.isle.amount = isleAmount
}
// how deep under rock the eye is (sky/index.ts: cave fog, a nearer far plane, no sky): measured 4x a second
// from the height map (the eye 3+ blocks under the land's top over it and round it), eased
let caveTarget = 0
let caveTimer = 0
const CAVE_SAMPLES = [0, 0, 4, 0, -4, 0, 0, 4, 0, -4]
const caveDepth = (x: number, y: number, z: number) => {
  let sum = 0
  for (let k = 0; k < CAVE_SAMPLES.length; k += 2) sum += Math.min(1, Math.max(0, (terrain.world.topY(Math.floor(x + CAVE_SAMPLES[k]), Math.floor(z + CAVE_SAMPLES[k + 1])) - y - 3) / 10))
  return sum / (CAVE_SAMPLES.length / 2)
}
world.renderer.onSound = (type, kind, x, y, z) => audio.playMobSound(type, kind, x, y, z)
/** the ambience follows the place: a cave (no sky above, below sea level), else day or night */
let placeTimer = 0
const updatePlace = () => {
  const x = Math.floor(camera.position.x)
  const y = Math.floor(camera.position.y)
  const z = Math.floor(camera.position.z)
  let open = true
  for (let k = y + 1; k < HEIGHT; k++)
    if (OPAQUE[terrain.getBlock(x, k, z)]) {
      open = false
      break
    }
  const cave = !open && y < SEA_LEVEL + 2
  audio.setPlace(cave ? 'cave' : !open ? 'none' : isDaytime(world.skyTime) ? 'day' : 'night', daylight(world.skyTime))
  // the rain overhead: muffled under a roof, faint deep in a cave
  const far = cave ? 0.2 : 1
  audio.setWeather(weather.rain * far, weather.snow * far, weather.now.storm * far, !open)
}
/**
 * Every preset keeps under its triangle budget (on screen: LOW 100k, MEDIUM / HIGH 300k): a view
 * that stays heavy for a second (hilly worlds, the Cinderlands' caverns, big builds) pulls the render
 * distance in by half a chunk, again each second while it stays heavy (the fog follows). It steps back
 * out half a chunk at a time once the larger view would fit well (80 % of the budget, for 4 s), up to
 * the player's own distance. It lets go when anything else changes the distance or the preset.
 */
// a little under the hard budgets (100k / 300k): the guard sees a frame only after it was drawn, and
// a quick turn towards a busy view went 1 % past it for a frame before the trim
const TRI_BUDGET = { LOW: 95_000, MEDIUM: 285_000, HIGH: 285_000 } as const
const TRI_FLOOR = 2
let triHeavy = 0
let triLight = 0
/** the player's distance before the guard pulled in (0: the guard holds nothing) */
let trimmedFrom = 0
let trimmedPreset = ''
/** the distance the guard set */
let guardRadius = 0
const guardTriangles = (dt: number) => {
  const preset = quality.get()
  if (trimmedFrom && (preset.name !== trimmedPreset || terrain.radius !== guardRadius)) {
    // the preset or the distance changed: the guard lets go (and gives the distance back if it still holds it)
    if (terrain.radius === guardRadius) terrain.setRadius(trimmedFrom)
    trimmedFrom = 0
  }
  if (!ui.playing) return
  const budget = TRI_BUDGET[preset.name]
  const tris = renderer.info.render.triangles
  const r = terrain.radius
  triHeavy = tris > budget * 0.9 ? triHeavy + dt : 0
  // near the budget for a second, or past it in any frame (a turn towards a busy view): trim
  if ((triHeavy > 1 || tris > budget) && r > TRI_FLOOR) {
    if (!trimmedFrom) {
      trimmedFrom = r
      trimmedPreset = preset.name
    }
    guardRadius = Math.max(TRI_FLOOR, r - 0.5)
    terrain.setRadius(guardRadius)
    triHeavy = 0
    triLight = 0
    return
  }
  if (!trimmedFrom) return
  // what the view would cost half a chunk further out (the area grows with the square)
  const grown = tris * ((r + 0.5) / r) ** 2
  triLight = grown < budget * 0.8 ? triLight + dt : 0
  if (triLight > 4) {
    guardRadius = Math.min(trimmedFrom, r + 0.5)
    terrain.setRadius(guardRadius)
    if (guardRadius === trimmedFrom) trimmedFrom = 0
    triLight = 0
  }
}

// all the shaders at once while a world is entered (the models were just built): compiled and linked
// in the GPU process alongside the loading, instead of one stall per new kind of thing mid-play
let shadersWarm = false
ui.warmShaders = () => {
  if (shadersWarm) return
  shadersWarm = true
  // the block pictures finished first (normally long done in the menu's idle moments): the warm-up
  // draws with them, so the GPU copy made here is the final one
  paintAtlas()
  hand.setWarm(true)
  warmTerrain(renderer, scene, camera)
  hand.setWarm(false)
}

// the world list shows a small picture of where the player was (one extra frame, at save time only)
const thumb = document.createElement('canvas')
thumb.width = 160
thumb.height = 90
ui.snapshot = () => {
  // (no hand in the world list's picture)
  const handShown = hand.anchor.visible
  hand.anchor.visible = false
  // the picture is no frame on screen: renderer.info keeps the last frame's own counts (read between
  // frames by the Options' readout and the perf test, which saw the frame and the picture added up)
  const info = renderer.info.render
  const calls = info.calls
  const triangles = info.triangles
  const points = info.points
  const lines = info.lines
  renderer.render(scene, camera)
  info.calls = calls
  info.triangles = triangles
  info.points = points
  info.lines = lines
  hand.anchor.visible = handShown
  const src = renderer.domElement
  const g = thumb.getContext('2d')!
  // centre crop to 16:9
  const h = Math.min(src.height, (src.width * 9) / 16)
  const w = (h * 16) / 9
  g.drawImage(src, (src.width - w) / 2, (src.height - h) / 2, w, h, 0, 0, thumb.width, thumb.height)
  return thumb.toDataURL('image/jpeg', 0.7)
}


// Boxity ad breaks: freeze the simulation and mute; resume afterwards
boxity.onAdBreak.on(active => {
  audio.setMuted(active)
})

// Boxity emote picker: replicate it to other players
boxity.onEmote.on(id => {
  network.localEmote = id
  network.sendEmote(id)
})

// the local look changed in Boxity's customizer: replicate ids
boxity.onAvatar.on(() => network.sendAvatar())
boxity.onProportions.on(() => network.sendAvatar())

// another player hurt (a blow, an arrow, a fall...): their cry from where they are (they flash red: remotePlayers)
network.remotePlayers.onHurt = (x, y, z) => audio.playEffectAt('hurt', x, y, z, 16)
// another player's footstep, on what they walk on (their position is eased between updates: a little slack)
network.remotePlayers.onStep = (x, y, z) => {
  const kind = stepKindOf(supportBlock(terrain, x, y, z, 0.3))
  if (kind >= 0) audio.playStepAt(kind, x, y, z)
}
// other players are solid to this one: we bump into them (no walking through), no block is put inside them
control.others = network.remotePlayers.solids

// chat bubbles above the sender's head (Boxity draws the chat box; Options: Chat Bubbles)
boxity.onChat.on(m => {
  if (!m.isLocalPlayer && options.get().bubbles) network.remotePlayers.showChat(m)
})

// ------------------------------------------------------------ Boxity events (knobs)
/**
 * What a live Boxity event sets (events/index.ts, server/src/sim/knobs.ts): the look (sky, haze, light,
 * what falls, the hour the sky shows), the player's rules, and in single player the session's rules (in
 * multiplayer the world's server follows those itself). Applied when the values change; per frame only
 * the shown hour eases (no allocation: the colours are set, not made). Boxity draws the events' screens.
 */
const skyEvent: SkyEvent = { ...NO_SKY_EVENT, zenith: new Color(), horizon: new Color() }
const eventSkyColor = new Color()
const eventFogColor = new Color()
const eventTint = new Color()
/** where an event holds the sky (time of day, s): the sun on the horizon at dusk, midnight */
const EVENT_HOURS: Record<string, number> = { sunset: SUN_SETS, night: MIDNIGHT }
let eventHour: number | null = null
const applyKnobs = (v: KnobValues) => {
  setSkyColor(skyEvent, knobTurned(v, 'skyColor') ? eventSkyColor.set(knobString(v, 'skyColor')) : null)
  skyEvent.fog = knobTurned(v, 'fogColor') ? eventFogColor.set(knobString(v, 'fogColor')) : null
  skyEvent.tint = knobTurned(v, 'lightTint') ? eventTint.set(knobString(v, 'lightTint')) : null
  skyEvent.fogDensity = knobNumber(v, 'fogDensity')
  skyEvent.light = knobNumber(v, 'lightIntensity')
  eventHour = EVENT_HOURS[knobString(v, 'timeOfDay')] ?? null
  weather.event = knobString(v, 'weather') as EventWeather
  const r = control.rules
  r.moveSpeed = knobNumber(v, 'moveSpeed')
  r.jumpPower = knobNumber(v, 'jumpPower')
  r.gravity = knobNumber(v, 'gravity')
  r.miningSpeed = knobNumber(v, 'miningSpeed')
  r.fallDamage = knobNumber(v, 'fallDamage')
  world.setKnobs(v)
}
eventKnobs.onChange(applyKnobs)
network.onKnobs = m => eventKnobs.fromRoom(m)
/**
 * The hour the sky shows: the world's clock, or the event's hour. A change mid-game sweeps the sky
 * there over a few seconds (fast at first, settling gently); entering a world it is there at once.
 */
let shownHour: number | null = null
const easeEventHour = (realTime: number, delta: number, snap: boolean) => {
  const real = timeOfDay(realTime)
  if (shownHour === null) {
    if (eventHour === null) return (skyEvent.tod = null)
    shownHour = snap ? eventHour : real
  }
  const target = eventHour ?? real
  let diff = (((target - shownHour) % DAY_LENGTH) + DAY_LENGTH) % DAY_LENGTH
  if (diff > DAY_LENGTH / 2) diff -= DAY_LENGTH
  const step = Math.max(30 * delta, Math.abs(diff) * Math.min(1, delta * 0.9))
  if (snap || Math.abs(diff) <= step) shownHour = eventHour === null ? null : target
  else shownHour = (shownHour + Math.sign(diff) * step + DAY_LENGTH) % DAY_LENGTH
  return (skyEvent.tod = shownHour)
}

// the options the world draws (the rest: ui/index.ts)
const applyWorldOptions = () => {
  const o = options.get()
  sky.cloudsOn = o.clouds
  hand.bobbing = o.bobbing
  control.speedFovOn = o.speedFov
  network.remotePlayers.tags.hidden = !o.nameTags
}
applyWorldOptions()
options.onChange(applyWorldOptions)

// mid-game sign-in: rejoin the same room with the new identity
boxity.onUser.on(() => void network.onUserChanged())

// dev-only handle for local tooling (perf readouts, headless tests); stripped from production builds
if (import.meta.env.DEV) {
  ;(window as unknown as { __game: unknown }).__game = { renderer, scene, camera, terrain, control, network, ui, world, sky, weather, quality, hand, titleWorld, boxity, options, eventKnobs }
}

let loadingEnded = false
let lastFrame = performance.now()
/** the time between the screen's refreshes (ms), smoothed from the frames' timestamps */
let refreshMs = 1000 / 60
let lastTick = 0

// animation
;(function animate(frameTime?: number) {
  requestAnimationFrame(animate)

  // paused during ad breaks and while the WebGL context is lost
  if (boxity.adBreak || core.contextLost) return

  // the frame's own timestamp: frames are shown evenly, so moving by it keeps a walk smooth (the
  // moment this code runs varies by a few ms per frame)
  const now = frameTime ?? performance.now()
  const tick = now - lastTick
  lastTick = now
  // achievements that depend on where the player is, once a second
  if (now - featsAt > 1000) {
    featsAt = now
    renderJob()
    renderGoal()
    if (ui.playing) feats.tick(control.body.x, control.body.y, control.body.z)
    else {
      feats.flush()
      dailyOffered = false
      dailyServer = null
    }
  }
  if (tick > 2 && tick < 50) refreshMs += (tick - refreshMs) * 0.1
  // a phone with a fast screen (120 / 144 Hz): Android draws every refresh, twice the work of 60 Hz, so
  // the phone heats up within minutes and then slows itself down (the lag that comes after a while).
  // There at most every other refresh is drawn: 60 / 72 evenly spaced frames. A frame that took longer
  // than one refresh is never held back; 90 Hz phones and computers draw every refresh.
  if (isMobile && refreshMs < 10 && now - lastFrame < refreshMs * 1.5) return
  const delta = Math.max(0, Math.min(0.1, (now - lastFrame) / 1000))
  lastFrame = now
  frameClock.now = now

  control.update(now)
  titleWorld?.update(delta, core.contextLost)
  terrain.update()
  network.update()
  world.update(delta)
  if (ui.playing) world.effects.tick(delta)
  const cinder = isCinder(camera.position.x)
  // the map draws the land under the sky: none in the Cinderlands (only its stone sky)
  if (cinder !== skyMood.cinder) {
    document.body.classList.toggle('realm-cinder', cinder)
    ui.setRealm(cinder)
  }
  skyMood.cinder = cinder
  // content phase 12: the Drift's own sky (and no minimap there)
  const drift = !cinder && isDrift(camera.position.z)
  if (drift !== skyMood.drift) document.body.classList.toggle('realm-drift', drift)
  skyMood.drift = drift
  // players' asks (2026-12): the Skylands: the open sky of the world, never rain nor cave gloom up there
  const skylands = !cinder && !drift && isSky(camera.position.x)
  if (skylands !== inSkylands) document.body.classList.toggle('realm-sky', skylands)
  inSkylands = skylands
  skyMood.vision = world.effects.level('night_vision') > 0
  skyMood.dark = world.effects.level('darkness') > 0
  const eye = control.eyeInWater ? 'water' : control.eyeInLava ? 'lava' : 'air'
  if ((caveTimer -= delta) <= 0) {
    caveTimer = 0.25
    const p = camera.position
    caveTarget = ui.playing && !titleWorld?.active && !cinder && !drift && !skylands && terrain.isReady(p.x, p.z) ? caveDepth(p.x, p.y, p.z) : 0
  }
  skyMood.cave += (caveTarget - skyMood.cave) * Math.min(1, delta * 1.5)
  if (skyMood.cave < 0.001) skyMood.cave = 0
  isleMood(delta)
  // Boxity events: the world's server's values in multiplayer, the game server's in single player
  eventKnobs.use(!ui.playing ? 'none' : world.online ? 'room' : 'local')
  easeEventHour(world.skyTime, delta, !ui.playing)
  weather.light = 0.3 + 0.7 * sky.daylight
  weather.update(delta, now, world.time, terrain.world, ui.playing && terrain.active && !titleWorld?.active && !cinder && !drift && !skylands, eye === 'air')
  // (the sky's clock: Creative's sun / moon moves it apart from the world's time)
  sky.update(titleWorld?.active ? titleWorld.view.time : world.skyTime, terrain.radius, eye, skyMood, weather.sky, titleWorld?.active ? NO_SKY_EVENT : skyEvent)
  world.renderer.entityLight = Math.max(0.2, sky.ambient.intensity + sky.sunLight.intensity)
  halos.update(camera.position, terrainUniforms.uNight.value as number, ui.playing && !titleWorld?.active && quality.get().name !== 'LOW', now / 1000)
  setWaterView(control.eyeInWater)
  ui.setBurning(world.effects.burning)
  ui.update()

  particles.update(delta)
  drips.update(delta, camera.position.x, camera.position.y, camera.position.z, ui.playing && terrain.active && !titleWorld?.active)
  beams.update(delta, camera.position.x, camera.position.z)
  ghostEdge.update(delta, ui.playing && control.ghostEdges, control.body.x, control.body.y, control.body.z)
  audio.setPlaying(ui.playing && !control.survival.dead)
  if ((placeTimer -= delta) <= 0) {
    placeTimer = 0.5
    updatePlace()
  }

  // lights carried in hands: your own (a little below the eye, where the hand is), then other players'
  beginHeldLights(delta, quality.get().name === 'LOW' ? 1 : 4)
  if (ui.playing && !control.survival.dead) {
    const glow = Math.max(heldGlow(control.inventory.held?.id), heldGlow(control.inventory.offhand?.id))
    if (glow) addHeldLight(camera.position.x, camera.position.y - 0.45, camera.position.z, glow)
  }
  if (ui.playing) network.remotePlayers.addHeldLights()
  endHeldLights()

  const b = control.body
  const screenOpen = ui.anyScreenOpen()
  // One Block: the words over the island's block follow it on screen
  ui.oneBlock.holo.update(camera, now, ui.playing && !screenOpen && !ui.menuOpen, ui.oneBlock.bannerUp)
  handState.visible = ui.playing && !control.survival.dead && !ui.sleeping && !screenOpen
  handState.heldId = control.inventory.held?.id ?? null
  handState.mining = control.mining
  handState.speed = Math.hypot(b.vx, b.vz)
  handState.onGround = b.onGround
  handState.yaw = camera.rotation.y
  handState.pitch = camera.rotation.x
  handState.use = control.using
  handState.useTime = control.useTime
  handState.draw = control.bowDraw
  handState.offId = control.inventory.offhand?.id ?? null
  hand.update(delta, handState)
  // what others see this player doing (sent with the position)
  network.act =
    (control.keys.sneak ? ACT_SNEAK : 0) |
    (control.sprinting ? ACT_SPRINT : 0) |
    (control.mining ? ACT_MINE : 0) |
    (control.using === 'eat' ? ACT_EAT : 0) |
    (control.using === 'bow' ? ACT_BOW : 0) |
    (control.using === 'shield' ? ACT_GUARD : 0) |
    (control.sitting ? ACT_SIT : 0) |
    (control.survival.hurtFlash ? ACT_HURT : 0)

  renderer.info.reset()
  // on the title (no world, no live title world) there is nothing to draw behind the photo
  const idleTitle = !ui.playing && !terrain.active && !titleWorld?.active
  // the hand is drawn in the same pass, last (one render call a frame)
  hand.prepare()
  if (!idleTitle) renderer.render(scene, camera)
  if (ui.playing) network.remotePlayers.drawn(renderer.info.render.calls, renderer.info.render.triangles)
  guardTriangles(delta)
  // the world-entering screen: away once the land round the player is drawn (counted in drawn frames)
  ui.enterScreen.update()

  if (!loadingEnded) {
    loadingEnded = true
    performance.mark('mb:frame')
    // the block textures: painted now that the menu shows, a few at a time in idle moments (entering a
    // world first finishes them at once)
    paintAtlasIdle()
    // the sound system once the menu is up (the browser's audio engine held the menu back about 0.4 s
    // on a slow phone, and it stays silent until the first tap anyway; a tap before this makes it)
    setTimeout(() => audio.start(), 1000)
    // the painted title picture, for a slow line or offline: a quarter second on a slow phone, so only if
    // the photo (asked for at boot, 68 KB) is still not in a moment after the menu shows
    setTimeout(() => document.body.classList.contains('title-photo') || paintTitleBackground(), 1200)
    // the icons and creature models nobody has shown yet: built in idle moments once the title has settled
    // in the menus (title, pause); in play only when a frame leaves plenty of idle time (a fast
    // computer): one model or a few icons take longer than a frame on a slow phone
    const mayWarm = (idle?: IdleDeadline) => !ui.playing || ui.menuOpen || (!!idle && !idle.didTimeout && idle.timeRemaining() >= 10)
    // the creature models start soon: a player who taps Multiplayer within a few seconds would otherwise
    // meet all 39 being built at once when the world opens (about 0.9 s on a slow phone)
    setTimeout(() => world.renderer.warmModels(mayWarm), 600)
    // the shaders too, once the title has settled (half a second on a slow phone, off the way into a world)
    setTimeout(() => ui.playing || ui.warmShaders?.(), 2500)
    setTimeout(() => {
      warmIcons(mayWarm)
      preloadMultiplayer()
    }, 3000)
    // "N playing now" on the title: ask while on the menu, say hello once a minute while in a world
    const onlineEl = document.querySelector<HTMLElement>('#online-count')
    if (onlineEl) {
      startOnlineCount(
        () => ui.playing,
        () => ui.current !== null,
        n => {
          onlineEl.classList.toggle('hidden', !n || n < 1)
          if (n && n >= 1) onlineEl.querySelector('span')!.textContent = `${n} playing now`
        }
      )
    }
    boxity.loadingEnd()
    bootDone()
  }
})()
