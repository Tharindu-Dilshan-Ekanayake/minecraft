import * as THREE from 'three'
import MapTiles from '../../map/tiles'
import type Control from '../../control'
import type GameWorld from '../../world'
import type Network from '../../network'
import Waypoints, { WAYPOINT_COLORS } from '../../waypoints'
import { MOB_DEFS } from '../../../../server/src/sim/mobs.ts'
import { quality } from '../../bloxity/quality'

/** map pixels across the view (one block each) */
const SIZE = 128
const HALF = SIZE / 2
/** extra blocks painted round the view, so the picture slides a few blocks either way before it is
 *  painted again (walking: a repaint every 5 blocks, not every block) */
const MARGIN = 6
/** the painted picture's side (pixels = blocks) */
const W = SIZE + MARGIN * 2
/** unexplored ground */
const EMPTY = 0x99000000
// scratch (no allocation per frame)
const dir = new THREE.Vector3()

/**
 * Minimap (mod-style): north-up, one pixel per block, on 2D canvases (no WebGL draw calls).
 *
 * Smooth: the painted ground is one canvas a little larger than the view, slid every frame by the
 * player's position within the block (a CSS transform: the compositor moves it, nothing is redrawn),
 * and the player's arrow turns every frame (CSS too). The ground is repainted only when the player
 * steps into another block (the slide then starts again from the other side: no jump) or the map
 * changed; creatures, players and waypoints are drawn on a second canvas sliding with it, 10 times a
 * second (7 on LOW). Before, all of it was redrawn 4 times a second on LOW and moved a whole block
 * at a time: it jerked along while walking.
 */
export default class Minimap {
  constructor(tiles: MapTiles, control: Control, world: GameWorld, network: Network, waypoints: Waypoints) {
    this.tiles = tiles
    this.control = control
    this.world = world
    this.network = network
    this.waypoints = waypoints
    this.root.className = 'minimap hidden'
    this.view.className = 'minimap-view'
    this.layer.className = 'minimap-layer'
    this.arrow.className = 'minimap-arrow'
    this.arrow.innerHTML = '<svg viewBox="-6 -6 12 12"><path d="M0 -5L4 4L0 2L-4 4Z" /></svg>'
    this.north.className = 'minimap-n'
    this.north.textContent = 'N'
    this.coords.className = 'minimap-coords'
    for (const c of [this.base, this.marks]) {
      c.width = W
      c.height = W
      this.layer.append(c)
    }
    this.view.append(this.layer, this.arrow, this.north)
    this.coords.append(this.coordNode)
    this.root.append(this.view, this.coords)
    document.body.appendChild(this.root)
    this.baseCtx = this.base.getContext('2d')!
    this.ctx = this.marks.getContext('2d')!
    this.img = this.baseCtx.createImageData(W, W)
    this.buf = new Uint32Array(this.img.data.buffer)
    // the view's size comes from the CSS (128 px; smaller on a phone or a small window): read when it
    // changes, never per frame (that would make the browser lay the page out every frame)
    new ResizeObserver(e => {
      const px = e[0]?.contentRect.width
      if (px) this.viewPx = px
    }).observe(this.view)
  }

  tiles: MapTiles
  control: Control
  world: GameWorld
  network: Network
  waypoints: Waypoints
  root = document.createElement('div')
  private view = document.createElement('div')
  /** the two canvases, slid together */
  private layer = document.createElement('div')
  private arrow = document.createElement('div')
  private north = document.createElement('div')
  coords = document.createElement('div')
  /** its one text node, changed in place: replacing it (textContent) makes the browser check the styles
   *  of the whole page again (the body:has(...) rules), a dozen times a second while running */
  private coordNode = document.createTextNode('')
  /** the painted ground */
  private base = document.createElement('canvas')
  private baseCtx: CanvasRenderingContext2D
  /** creatures, players, waypoints */
  private marks = document.createElement('canvas')
  private ctx: CanvasRenderingContext2D
  private img: ImageData
  private buf: Uint32Array
  /** the player turned it off (N) */
  enabled = true
  private shown = false
  private lastMarks = 0
  private lastPaint = 0
  /** the block the ground was painted round (its west / north edge is the picture's centre) */
  private paintedX = NaN
  private paintedZ = NaN
  private paintedVersion = -1
  /** the block the coordinates show (the text is made only when it changes) */
  private coordX = NaN
  private coordY = NaN
  private coordZ = NaN
  /** what the CSS was last set to, in whole px and half degrees (set again only when it changes: a block
   *  is about a pixel, so walking touches it a few times a second, not every frame) */
  private shownX = NaN
  private shownZ = NaN
  private shownTurn = NaN
  private scale = 0
  /** the view's inner size in CSS pixels */
  private viewPx = SIZE

  /** shown while playing (and enabled; never in One Block) */
  setShown(on: boolean) {
    this.shown = on
    this.root.classList.toggle('hidden', !(on && this.enabled && !this.barred))
  }

  /** One Block: the void has nothing to map (the island's panel takes the corner); not painted either */
  private barred = false
  setBarred(on: boolean) {
    if (on === this.barred) return
    this.barred = on
    this.setShown(this.shown)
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
    this.paintedX = NaN
  }

  /** every frame while playing */
  update() {
    if (!this.shown || !this.enabled || this.barred) return
    this.tiles.flush()
    const b = this.control.body
    const bx = Math.floor(b.x)
    const bz = Math.floor(b.z)
    const now = performance.now()
    // CSS pixels per block (a phone's view is smaller)
    const scale = this.viewPx / SIZE
    if (scale !== this.scale) {
      this.scale = scale
      for (const c of [this.base, this.marks]) c.style.width = c.style.height = `${W * scale}px`
      this.shownX = NaN
    }
    // the ground: repainted at once on walking near the painted margin's edge; for map changes (chunks arriving
    // while walking) at most 5 times a second
    const moved = !(Math.abs(bx - this.paintedX) < MARGIN - 1 && Math.abs(bz - this.paintedZ) < MARGIN - 1)
    if (moved || (this.tiles.version !== this.paintedVersion && now - this.lastPaint >= 200)) {
      this.paintedX = bx
      this.paintedZ = bz
      this.paintedVersion = this.tiles.version
      this.lastPaint = now
      this.tiles.paint(this.buf, W, W, bx - HALF - MARGIN, bz - HALF - MARGIN, EMPTY)
      this.baseCtx.putImageData(this.img, 0, 0)
    }
    // the markers: with the ground (they share its position) or 10 / 7 times a second
    if (moved || now - this.lastMarks >= (quality.get().name === 'LOW' ? 140 : 100)) {
      this.lastMarks = now
      this.drawMarks()
    }
    // slide both by where the player is inside the block: the player stays at the view's centre
    // (standing still: nothing is touched)
    const sx = Math.round(-(MARGIN + b.x - this.paintedX) * scale)
    const sz = Math.round(-(MARGIN + b.z - this.paintedZ) * scale)
    if (sx !== this.shownX || sz !== this.shownZ) {
      this.shownX = sx
      this.shownZ = sz
      this.layer.style.transform = `translate3d(${sx}px,${sz}px,0)`
    }
    // the arrow points where the camera looks (north = up), in half degree steps
    this.control.camera.getWorldDirection(dir)
    const turn = Math.round(Math.atan2(dir.x, -dir.z) * (360 / Math.PI))
    if (turn !== this.shownTurn) {
      this.shownTurn = turn
      this.arrow.style.transform = `rotate(${turn / 2}deg)`
    }
    const by = Math.floor(b.y)
    if (bx !== this.coordX || by !== this.coordY || bz !== this.coordZ) {
      this.coordX = bx
      this.coordY = by
      this.coordZ = bz
      const text = `${bx}, ${by}, ${bz}`
      this.coordNode.data = text
    }
  }

  /** a world position on the marker canvas (painted round paintedX / paintedZ) */
  private dot = (x: number, z: number, color: string, r: number) => {
    const sx = x - this.paintedX + HALF + MARGIN
    const sy = z - this.paintedZ + HALF + MARGIN
    if (sx < 0 || sy < 0 || sx >= W || sy >= W) return
    this.ctx.fillStyle = color
    this.ctx.fillRect(sx - r, sy - r, r * 2, r * 2)
  }

  private mob = (type: number, x: number, z: number) => this.dot(x, z, MOB_DEFS[type as keyof typeof MOB_DEFS]?.hostile ? '#ff4040' : '#f0f0f0', 1)

  private drawMarks() {
    const g = this.ctx
    g.clearRect(0, 0, W, W)
    // mobs and other players
    this.world.forEachMob(this.mob)
    const room = this.network.room
    if (room) {
      const self = room.sessionId
      room.state.players.forEach((p: { x: number; z: number }, id: string) => {
        if (id !== self) this.dot(p.x, p.z, '#4fa3ff', 2)
      })
    }
    const b = this.control.body
    // creative: the players too far away to be in the state, at the edge of the view on their side
    if (room && this.network.mapPlayers.length) {
      const self = room.sessionId
      for (const q of this.network.mapPlayers) {
        if (q.id === self || room.state.players.has(q.id)) continue
        let sx = q.x + 0.5 - b.x
        let sy = q.z + 0.5 - b.z
        const m = Math.max(Math.abs(sx), Math.abs(sy))
        if (m > HALF - 3) {
          sx = (sx / m) * (HALF - 3)
          sy = (sy / m) * (HALF - 3)
        }
        sx += HALF + MARGIN + (b.x - this.paintedX)
        sy += HALF + MARGIN + (b.z - this.paintedZ)
        g.fillStyle = '#000'
        g.fillRect(sx - 3, sy - 3, 6, 6)
        g.fillStyle = '#4fa3ff'
        g.fillRect(sx - 2, sy - 2, 4, 4)
      }
    }
    // waypoints: clamped to the edge of the view when out of range
    for (const w of this.waypoints.list) {
      if (!w.visible) continue
      let sx = w.x + 0.5 - b.x
      let sy = w.z + 0.5 - b.z
      const m = Math.max(Math.abs(sx), Math.abs(sy))
      if (m > HALF - 4) {
        sx = (sx / m) * (HALF - 4)
        sy = (sy / m) * (HALF - 4)
      }
      // view position -> marker canvas position (the canvas is slid by the player's place in the block)
      sx += HALF + MARGIN + (b.x - this.paintedX)
      sy += HALF + MARGIN + (b.z - this.paintedZ)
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
  }
}
