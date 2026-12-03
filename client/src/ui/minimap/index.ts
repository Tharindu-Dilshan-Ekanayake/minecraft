import * as THREE from 'three'
import MapTiles from '../../map/tiles'
import type Control from '../../control'
import type GameWorld from '../../world'
import type Network from '../../network'
import Waypoints, { WAYPOINT_COLORS } from '../../waypoints'
import { MOB_DEFS } from '../../../../server/src/sim/mobs.ts'
import { quality } from '../../bloxity/quality'

/** map pixels (one block each) */
const SIZE = 128
const HALF = SIZE / 2
/** unexplored ground */
const EMPTY = 0x99000000
// scratch (no allocation per draw)
const dir = new THREE.Vector3()

/**
 * Minimap (mod-style): north-up, one pixel per block, drawn on a 2D canvas
 * (no WebGL draw calls). The terrain layer is repainted only when the player
 * moves to another block or a tile changes; markers (players, mobs,
 * waypoints, the player's arrow) at most 10 times a second (4 on LOW).
 */
export default class Minimap {
  constructor(tiles: MapTiles, control: Control, world: GameWorld, network: Network, waypoints: Waypoints) {
    this.tiles = tiles
    this.control = control
    this.world = world
    this.network = network
    this.waypoints = waypoints
    this.root.className = 'minimap hidden'
    this.canvas.width = SIZE
    this.canvas.height = SIZE
    this.coords.className = 'minimap-coords'
    this.root.append(this.canvas, this.coords)
    document.body.appendChild(this.root)
    this.ctx = this.canvas.getContext('2d')!
    this.base.width = SIZE
    this.base.height = SIZE
    this.baseCtx = this.base.getContext('2d')!
    this.img = this.baseCtx.createImageData(SIZE, SIZE)
    this.buf = new Uint32Array(this.img.data.buffer)
  }

  tiles: MapTiles
  control: Control
  world: GameWorld
  network: Network
  waypoints: Waypoints
  root = document.createElement('div')
  canvas = document.createElement('canvas')
  coords = document.createElement('div')
  ctx: CanvasRenderingContext2D
  /** the painted terrain, copied under the markers every draw */
  private base = document.createElement('canvas')
  private baseCtx: CanvasRenderingContext2D
  private img: ImageData
  private buf: Uint32Array
  /** the player turned it off (N) */
  enabled = true
  private shown = false
  private lastDraw = 0
  private paintedX = NaN
  private paintedZ = NaN
  private paintedVersion = -1
  private coordText = ''
  private px = 0
  private pz = 0

  /** shown while playing (and enabled) */
  setShown(on: boolean) {
    this.shown = on
    this.root.classList.toggle('hidden', !(on && this.enabled))
  }

  toggle() {
    this.setEnabled(!this.enabled)
  }

  /** Options: Minimap (N toggles it too) */
  setEnabled(on: boolean) {
    this.enabled = on
    this.setShown(this.shown)
  }

  /** forget the painted area (another world) */
  reset() {
    this.paintedVersion = -1
  }

  update() {
    if (!this.shown || !this.enabled) return
    this.tiles.flush()
    const now = performance.now()
    if (now - this.lastDraw < (quality.get().name === 'LOW' ? 250 : 100)) return
    this.lastDraw = now
    this.draw()
  }

  private dot = (x: number, z: number, color: string, r: number) => {
    const sx = x - this.px + HALF
    const sy = z - this.pz + HALF
    if (sx < 0 || sy < 0 || sx >= SIZE || sy >= SIZE) return
    this.ctx.fillStyle = color
    this.ctx.fillRect(sx - r, sy - r, r * 2, r * 2)
  }

  private mob = (type: number, x: number, z: number) => this.dot(x, z, MOB_DEFS[type as keyof typeof MOB_DEFS]?.hostile ? '#ff4040' : '#f0f0f0', 1)

  private draw() {
    const b = this.control.body
    const bx = Math.floor(b.x)
    const bz = Math.floor(b.z)
    this.px = b.x
    this.pz = b.z
    // terrain layer: only when the view moved or a tile changed
    if (bx !== this.paintedX || bz !== this.paintedZ || this.tiles.version !== this.paintedVersion) {
      this.paintedX = bx
      this.paintedZ = bz
      this.paintedVersion = this.tiles.version
      this.tiles.paint(this.buf, SIZE, SIZE, bx - HALF, bz - HALF, EMPTY)
      this.baseCtx.putImageData(this.img, 0, 0)
    }
    const g = this.ctx
    g.clearRect(0, 0, SIZE, SIZE)
    g.drawImage(this.base, 0, 0)

    // mobs and other players
    this.world.forEachMob(this.mob)
    const room = this.network.room
    if (room) {
      const self = room.sessionId
      room.state.players.forEach((p: { x: number; z: number }, id: string) => {
        if (id !== self) this.dot(p.x, p.z, '#4fa3ff', 2)
      })
    }

    // waypoints: clamped to the edge when out of range
    for (const w of this.waypoints.list) {
      if (!w.visible) continue
      let sx = w.x + 0.5 - b.x
      let sy = w.z + 0.5 - b.z
      const m = Math.max(Math.abs(sx), Math.abs(sy))
      if (m > HALF - 4) {
        sx = (sx / m) * (HALF - 4)
        sy = (sy / m) * (HALF - 4)
      }
      sx += HALF
      sy += HALF
      g.fillStyle = WAYPOINT_COLORS[w.color]
      g.strokeStyle = '#000'
      g.lineWidth = 1
      g.beginPath()
      g.moveTo(sx, sy - 3.5)
      g.lineTo(sx + 3.5, sy)
      g.lineTo(sx, sy + 3.5)
      g.lineTo(sx - 3.5, sy)
      g.closePath()
      g.fill()
      g.stroke()
    }

    // the player: an arrow pointing where the camera looks (north = up)
    this.control.camera.getWorldDirection(dir)
    const a = Math.atan2(dir.x, -dir.z)
    g.save()
    g.translate(HALF, HALF)
    g.rotate(a)
    g.fillStyle = '#fff'
    g.strokeStyle = '#000'
    g.lineWidth = 1
    g.beginPath()
    g.moveTo(0, -5)
    g.lineTo(4, 4)
    g.lineTo(0, 2)
    g.lineTo(-4, 4)
    g.closePath()
    g.fill()
    g.stroke()
    g.restore()

    g.fillStyle = '#fff'
    g.font = 'bold 10px monospace'
    g.textAlign = 'center'
    g.fillText('N', HALF, 10)

    const text = `${bx}, ${Math.floor(b.y)}, ${bz}`
    if (text !== this.coordText) {
      this.coordText = text
      this.coords.textContent = text
    }
  }
}
