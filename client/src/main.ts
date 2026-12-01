import { boxity } from './bloxity'
import Core from './core'
import Control from './control'
import Player from './player'
import VoxelTerrain from './voxel'
import { atlasReady, renderBlockIcons } from './voxel/atlas'
import Sky from './sky'
import UI from './ui'
import Audio from './audio'
import Network from './network'
import GameWorld from './world'
import { setBlockIcons } from './items'

import './style.css'

// Boxity first: init() once, before any other SDK namespace is used
boxity.init()
boxity.loadingStep('Starting engine...')

const core = new Core()
const camera = core.camera
const scene = core.scene
const renderer = core.renderer

const player = new Player()
const audio = new Audio(camera)

boxity.loadingStep('Preparing the world...')
const terrain = new VoxelTerrain(scene, camera)
const sky = new Sky(scene, camera, core.ambient, core.sun)
const control = new Control(scene, camera, player, terrain, audio)

// multiplayer (Colyseus through the Boxity matchmaker)
const network = new Network(scene, camera)
// blocks, mobs, items, furnaces: server rules online, the same rules locally offline
const world = new GameWorld(scene, camera, terrain, control, network)

boxity.loadingStep('Preparing menu...')
const ui = new UI(terrain, control, network, world, renderer)

// block item icons are rendered from the texture atlas once it has loaded
void atlasReady.then(() => {
  setBlockIcons(renderBlockIcons())
  control.inventory.changed()
})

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

// chat bubbles above the sender's head (Boxity draws the chat box)
boxity.onChat.on(m => {
  if (!m.isLocalPlayer) network.remotePlayers.showChat(m)
})

// mid-game sign-in: rejoin the same room with the new identity
boxity.onUser.on(() => void network.onUserChanged())

// dev-only handle for local tooling (perf readouts, headless tests); stripped from production builds
if (import.meta.env.DEV) {
  ;(window as unknown as { __game: unknown }).__game = { renderer, scene, camera, terrain, control, network, ui, world, sky }
}

let loadingEnded = false
let lastFrame = performance.now()

// animation
;(function animate() {
  requestAnimationFrame(animate)

  // paused during ad breaks and while the WebGL context is lost
  if (boxity.adBreak || core.contextLost) return

  const now = performance.now()
  const delta = Math.min(0.1, (now - lastFrame) / 1000)
  lastFrame = now

  control.update()
  terrain.update()
  network.update()
  world.update(delta)
  sky.update(world.time, terrain.radius, control.eyeInWater ? 'water' : control.eyeInLava ? 'lava' : 'air')
  ui.update()

  renderer.render(scene, camera)

  if (!loadingEnded) {
    loadingEnded = true
    boxity.loadingEnd()
  }
})()
