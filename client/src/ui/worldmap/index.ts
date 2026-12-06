import MapTiles from '../../map/tiles'
import type Control from '../../control'
import type Network from '../../network'
import Waypoints, { WAYPOINT_COLORS } from '../../waypoints'

/** screen pixels per block (0.5: zoomed out, every 2nd block) */
const ZOOMS = [0.5, 1, 2, 4, 8]
/** unexplored ground */
const EMPTY = 0xff1b1b1b

/**
 * World map screen (M): every explored chunk and, a little dimmed, a preview of
 * the land round them worked out from the seed (map/preview.worker.ts), drag to move, wheel / buttons
 * to zoom, players and waypoints with names, and the waypoint list (add here,
 * show / hide, colour, delete). Drawn on demand on a 2D canvas.
 */
export default class WorldMap {
  constructor(tiles: MapTiles, control: Control, network: Network, waypoints: Waypoints) {
    this.tiles = tiles
    this.control = control
    this.network = network
    this.waypoints = waypoints
    this.root.className = 'worldmap-screen hidden'
    this.root.innerHTML = `
      <div class="wm-map">
        <canvas></canvas>
        <div class="wm-zoom">
          <button class="wm-btn" data-z="in">+</button>
          <button class="wm-btn" data-z="out">-</button>
          <button class="wm-btn" data-z="home" title="Back to me">&#8982;</button>
        </div>
      </div>
      <div class="wm-side">
        <div class="inv-title">Waypoints</div>
        <div class="wm-add">
          <input class="wm-name" maxlength="24" placeholder="Name" />
          <button class="wm-btn wm-add-btn">Add here</button>
        </div>
        <div class="wm-list"></div>
        <button class="button wm-close">Close</button>
      </div>`
    document.body.appendChild(this.root)
    this.canvas = this.root.querySelector('canvas') as HTMLCanvasElement
    this.ctx = this.canvas.getContext('2d')!
    this.list = this.root.querySelector('.wm-list') as HTMLElement
    this.nameInput = this.root.querySelector('.wm-name') as HTMLInputElement

    this.root.querySelector('.wm-close')!.addEventListener('click', () => this.close())
    this.root.querySelector('.wm-add-btn')!.addEventListener('click', () => this.addHere())
    this.nameInput.addEventListener('keydown', e => {
      if (e.key === 'Enter') this.addHere()
    })
    this.root.querySelectorAll<HTMLButtonElement>('.wm-zoom .wm-btn').forEach(b =>
      b.addEventListener('click', () => {
        if (b.dataset.z === 'in') this.zoomBy(1)
        else if (b.dataset.z === 'out') this.zoomBy(-1)
        else {
          this.panX = 0
          this.panZ = 0
          this.draw()
        }
      })
    )

    // drag to move (mouse and touch)
    this.canvas.addEventListener('pointerdown', e => {
      this.drag = { x: e.clientX, y: e.clientY, panX: this.panX, panZ: this.panZ }
      this.canvas.setPointerCapture(e.pointerId)
    })
    this.canvas.addEventListener('pointermove', e => {
      if (!this.drag) return
      const z = ZOOMS[this.zoom]
      this.panX = this.drag.panX - (e.clientX - this.drag.x) / z
      this.panZ = this.drag.panZ - (e.clientY - this.drag.y) / z
      this.draw()
    })
    const end = () => (this.drag = null)
    this.canvas.addEventListener('pointerup', end)
    this.canvas.addEventListener('pointercancel', end)
    this.canvas.addEventListener('wheel', e => {
      e.preventDefault()
      this.zoomBy(e.deltaY < 0 ? 1 : -1)
    })
    window.addEventListener('resize', () => this.isOpen && this.resize())

    waypoints.onChange(() => this.isOpen && (this.renderList(), this.draw()))
  }

  tiles: MapTiles
  control: Control
  network: Network
  waypoints: Waypoints
  root = document.createElement('div')
  canvas: HTMLCanvasElement
  ctx: CanvasRenderingContext2D
  list: HTMLElement
  nameInput: HTMLInputElement
  isOpen = false
  onClose: (() => void) | null = null
  zoom = 2
  panX = 0
  panZ = 0
  private drag: { x: number; y: number; panX: number; panZ: number } | null = null
  private base = document.createElement('canvas')
  private img: ImageData | null = null
  private buf: Uint32Array | null = null
  private lastDraw = 0
  private lastList = 0

  open() {
    if (this.isOpen) return
    this.isOpen = true
    this.panX = 0
    this.panZ = 0
    this.root.classList.remove('hidden')
    this.resize()
    this.renderList()
  }

  close() {
    if (!this.isOpen) return
    this.isOpen = false
    this.drag = null
    this.nameInput.blur()
    this.root.classList.add('hidden')
    this.onClose?.()
  }

  /** markers move: redraw a few times a second while open */
  update() {
    if (!this.isOpen) return
    this.tiles.flush()
    const now = performance.now()
    if (now - this.lastDraw > 250) this.draw()
    if (now - this.lastList > 1000) this.renderList()
  }

  private resize() {
    const r = this.canvas.getBoundingClientRect()
    this.canvas.width = Math.max(64, Math.floor(r.width))
    this.canvas.height = Math.max(64, Math.floor(r.height))
    this.draw()
  }

  private zoomBy(d: number) {
    this.zoom = Math.max(0, Math.min(ZOOMS.length - 1, this.zoom + d))
    this.draw()
  }

  private addHere() {
    const b = this.control.body
    if (!this.waypoints.add(this.nameInput.value, b.x, b.y, b.z)) return
    this.nameInput.value = ''
  }

  draw() {
    if (!this.isOpen) return
    this.lastDraw = performance.now()
    const z = ZOOMS[this.zoom]
    const W = this.canvas.width
    const H = this.canvas.height
    // one pixel per block (zoomed out: every `step`th block), then scaled up without smoothing
    const step = z < 1 ? Math.round(1 / z) : 1
    const per = z * step
    const bw = Math.ceil(W / per) + 1
    const bh = Math.ceil(H / per) + 1
    if (!this.img || this.img.width !== bw || this.img.height !== bh) {
      this.base.width = bw
      this.base.height = bh
      this.img = this.base.getContext('2d')!.createImageData(bw, bh)
      this.buf = new Uint32Array(this.img.data.buffer)
    }
    const b = this.control.body
    const cx = b.x + this.panX
    const cz = b.z + this.panZ
    // (on the step's grid: panning does not make the picture shimmer)
    const x0 = Math.floor((cx - W / z / 2) / step) * step
    const z0 = Math.floor((cz - H / z / 2) / step) * step
    this.tiles.paint(this.buf!, bw, bh, x0, z0, EMPTY, step)
    this.tiles.wantPreview(x0, z0, x0 + bw * step, z0 + bh * step, z >= 1)
    this.base.getContext('2d')!.putImageData(this.img, 0, 0)
    const g = this.ctx
    g.imageSmoothingEnabled = false
    const ox = -(cx - W / z / 2 - x0) * z
    const oy = -(cz - H / z / 2 - z0) * z
    g.drawImage(this.base, ox, oy, bw * per, bh * per)

    const sx = (x: number) => (x - (cx - W / z / 2)) * z
    const sy = (wz: number) => (wz - (cz - H / z / 2)) * z
    g.font = '12px monospace'
    g.textAlign = 'center'
    g.lineWidth = 3
    const label = (text: string, x: number, y: number, color: string) => {
      g.strokeStyle = '#000'
      g.strokeText(text, x, y)
      g.fillStyle = color
      g.fillText(text, x, y)
    }

    // other players: those near by (live), and in creative everyone else in the world too (network.mapPlayers)
    const room = this.network.room
    if (room) {
      const self = room.sessionId
      const drawPlayer = (px: number, pz: number, name: string) => {
        const x = sx(px)
        const y = sy(pz)
        g.fillStyle = '#4fa3ff'
        g.fillRect(x - 3, y - 3, 6, 6)
        label(name, x, y - 6, '#bfe0ff')
      }
      room.state.players.forEach((p: { x: number; z: number; displayName?: string; username?: string }, id: string) => {
        if (id !== self) drawPlayer(p.x, p.z, p.displayName || p.username || 'Player')
      })
      for (const q of this.network.mapPlayers) if (q.id !== self && !room.state.players.has(q.id)) drawPlayer(q.x, q.z, q.n)
    }

    // waypoints
    for (const w of this.waypoints.list) {
      if (!w.visible) continue
      const x = sx(w.x + 0.5)
      const y = sy(w.z + 0.5)
      g.fillStyle = WAYPOINT_COLORS[w.color]
      g.strokeStyle = '#000'
      g.lineWidth = 1.5
      g.beginPath()
      g.moveTo(x, y - 6)
      g.lineTo(x + 6, y)
      g.lineTo(x, y + 6)
      g.lineTo(x - 6, y)
      g.closePath()
      g.fill()
      g.stroke()
      g.lineWidth = 3
      label(w.name, x, y - 9, WAYPOINT_COLORS[w.color])
    }

    // the player
    const px = sx(b.x)
    const py = sy(b.z)
    g.fillStyle = '#fff'
    g.strokeStyle = '#000'
    g.lineWidth = 1.5
    g.beginPath()
    g.arc(px, py, 5, 0, Math.PI * 2)
    g.fill()
    g.stroke()
    g.fillStyle = '#fff'
    g.font = 'bold 14px monospace'
    g.lineWidth = 3
    label('N', W / 2, 18, '#fff')
    g.font = '12px monospace'
    label(`${Math.floor(cx)}, ${Math.floor(cz)}  x${z}`, W / 2, H - 10, '#ddd')
  }

  /** the waypoint list with distances, rebuilt on change and once a second while open */
  renderList() {
    this.lastList = performance.now()
    const b = this.control.body
    this.list.textContent = ''
    if (!this.waypoints.list.length) {
      const empty = document.createElement('div')
      empty.className = 'wm-empty'
      empty.textContent = 'No waypoints yet: Add here (or B).'
      this.list.appendChild(empty)
      return
    }
    this.waypoints.list.forEach((w, i) => {
      const row = document.createElement('div')
      row.className = `wm-row${w.visible ? '' : ' off'}`
      const dot = document.createElement('button')
      dot.className = 'wm-dot'
      dot.style.background = WAYPOINT_COLORS[w.color]
      dot.title = 'Change colour'
      dot.addEventListener('click', () => this.waypoints.recolor(i))
      const name = document.createElement('span')
      name.className = 'wm-wp-name'
      name.textContent = w.name
      const dist = document.createElement('span')
      dist.className = 'wm-dist'
      dist.textContent = `${Math.round(Math.hypot(w.x + 0.5 - b.x, w.z + 0.5 - b.z))} m`
      const eye = document.createElement('button')
      eye.className = 'wm-btn'
      eye.textContent = w.visible ? 'Hide' : 'Show'
      eye.addEventListener('click', () => this.waypoints.toggle(i))
      const del = document.createElement('button')
      del.className = 'wm-btn'
      del.textContent = 'X'
      del.title = 'Delete'
      del.addEventListener('click', () => this.waypoints.remove(i))
      row.append(dot, name, dist, eye, del)
      this.list.appendChild(row)
    })
  }
}
