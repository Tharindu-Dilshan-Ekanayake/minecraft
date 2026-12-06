/**
 * The title screen shows a real world behind the menu: a fixed seed and spot (a village by the water with
 * mountains around), the camera panning slowly from side to side. It uses the game's own terrain at the
 * player's own graphics level and render distance, so it costs what playing does and the Options screen
 * previews its changes live. The painted picture (ui/titlebg) shows until enough chunks are meshed, then
 * fades out (`body.title-live`); it comes back while the WebGL context is lost.
 *
 * It owns the terrain only while nobody else does: a world started from the menu (single player, a save,
 * multiplayer) calls `terrain.newWorld`, which changes `terrain.gen`, and the title world lets go.
 * Back at the title (`terrain.stop`), it starts again.
 */
import type * as THREE from 'three'
import type VoxelTerrain from '../../voxel'
import { SUNRISE_SECONDS } from '../../../../server/src/sim/time.ts'

/** the view: seed, generation version (pinned: the spot was chosen for it), eye, look, sweep */
export const TITLE_VIEW = {
  seed: 0.26172921481235556,
  gen: 4,
  // above the village's east edge, looking west at it and the snowy peak behind (inside LOW's 4 chunks)
  x: 112,
  y: 54,
  z: 60,
  /** looking this way (radians, three.js yaw), slightly down */
  yaw: 1.8,
  pitch: -0.14,
  /** the camera pans +- this much around `yaw` ... */
  sweep: 0.32,
  /** ... once per this many seconds */
  period: 120,
  /** world time shown: a bright morning, the sun a third of the way up */
  time: SUNRISE_SECONDS + 60
}

export default class TitleWorld {
  constructor(
    private terrain: VoxelTerrain,
    private camera: THREE.PerspectiveCamera,
    /** true while the title screen is up (not playing, not joining) */
    private onTitle: () => boolean
  ) {
    this.home = camera.rotation.clone()
  }

  /** the camera's facing before the title world turned it (a world started later faces this way, as before) */
  private home: THREE.Euler

  /** the view shown (dev tooling may change it, then `terrain.stop()` restarts the title world) */
  view = { ...TITLE_VIEW }
  /** the title world holds the terrain */
  active = false
  /** the terrain generation it started (another `newWorld` / `stop` changes it) */
  private gen = -1
  private t = 0
  private live = false
  private readySince = 0

  /** per frame, before `terrain.update` (it loads around the camera) */
  update(dt: number, contextLost: boolean) {
    if (this.active && (this.terrain.gen !== this.gen || !this.terrain.active)) this.release()
    if (!this.active) {
      if (!this.terrain.active && this.onTitle() && !contextLost) this.start()
      return
    }
    if (!this.onTitle()) {
      // left the title some other way (a join on its way): stop panning, keep the terrain for whoever comes
      this.setLive(false)
      return
    }
    const v = this.view
    this.t += dt
    this.camera.position.set(v.x, v.y, v.z)
    this.camera.rotation.set(v.pitch, v.yaw + Math.sin((this.t / v.period) * Math.PI * 2) * v.sweep, 0, 'YXZ')
    if (contextLost) {
      this.setLive(false)
      return
    }
    // fade the painted picture out once most of the view has meshes (and a moment for the merges)
    if (!this.live) {
      const r = this.terrain.radius
      const ready = this.terrain.meshedChunks >= Math.PI * r * r * 0.8
      if (ready && !this.readySince) this.readySince = performance.now()
      if (this.readySince && performance.now() - this.readySince > 600) this.setLive(true)
    }
  }

  /** boot: start loading the title world before the menu is built (the worker works meanwhile) */
  preload() {
    if (!this.active && !this.terrain.active) this.start()
  }

  private start() {
    const v = this.view
    this.camera.position.set(v.x, v.y, v.z)
    this.terrain.newWorld(v.seed, [], false, v.gen)
    this.gen = this.terrain.gen
    this.active = true
    this.t = 0
    this.readySince = 0
  }

  private release() {
    this.active = false
    this.setLive(false)
    // the world started now faces the way a new world always did (the pan is the title's, not the player's)
    this.camera.rotation.copy(this.home)
  }

  private setLive(on: boolean) {
    if (on === this.live) return
    this.live = on
    if (!on) this.readySince = 0
    document.body.classList.toggle('title-live', on)
    if (on && !performance.getEntriesByName('mb:title-live').length) performance.mark('mb:title-live')
  }
}
