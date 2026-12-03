/**
 * The title screen's background. First (at once, no download): an original pixel-art hill town at golden
 * hour, painted in code at 480 x 270 and scaled up pixelated by CSS (`--title-bg`, see .start in
 * style.css). Then, once it has downloaded, the title picture fades in over it: a still of the game's
 * own world at its most beautiful spot (the village under the snowy peaks: TITLE_VIEW in ui/titleworld,
 * rendered at HIGH; `title-1920.webp`, phones and LOW `title-1280.webp`). No moving world behind the
 * menu: nothing is generated or drawn in 3D on the title screen.
 *
 * Back to front: a warm dithered sky with a low sun and blocky clouds, hazy mountains, then a big town
 * built up a hill: a castle with towers and flags on the top, three terraces of timber / plank / stone
 * houses with lit windows and smoking chimneys, a church spire on the left, a windmill on the right,
 * trees between. A road climbs from the bottom to the castle gate between wheat fields, lanterns along
 * it, a pond mirrors the sky. The centre column (castle, road, nearest houses) is what a portrait phone
 * sees; the sides fill out a wide screen. A few ms, once.
 */
import { hash, type Rgb } from '../../voxel/textures'
import photoLarge from './title-1920.webp'
import photoSmall from './title-1280.webp'

const W = 480
const H = 270
/** the road's centre line */
const ROAD = 240

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5]
const mix = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
const smooth = (t: number) => t * t * (3 - 2 * t)
/** smooth value noise */
const vnoise = (x: number, y: number, seed: number) => {
  const gx = Math.floor(x)
  const gy = Math.floor(y)
  const fx = smooth(x - gx)
  const fy = smooth(y - gy)
  const a = hash(gx, gy, seed) + (hash(gx + 1, gy, seed) - hash(gx, gy, seed)) * fx
  const b = hash(gx, gy + 1, seed) + (hash(gx + 1, gy + 1, seed) - hash(gx, gy + 1, seed)) * fx
  return a + (b - a) * fy
}
const fbm = (x: number, y: number, seed: number, octaves: number) => {
  let sum = 0
  let amp = 0.5
  let norm = 0
  for (let o = 0; o < octaves; o++) {
    sum += vnoise(x * 2 ** o, y * 2 ** o, seed + o) * amp
    norm += amp
    amp *= 0.5
  }
  return sum / norm
}

// palette
const SKY_TOP: Rgb = [46, 74, 146]
const SKY_MID: Rgb = [132, 150, 206]
const SKY_LOW: Rgb = [250, 186, 128]
const SUN: Rgb = [255, 238, 196]
const HAZE: Rgb = [214, 168, 160]
const GRASS: Rgb = [96, 158, 62]
const GRASS_DARK: Rgb = [66, 122, 46]
const DIRT: Rgb = [118, 84, 56]
const PATH: Rgb = [186, 152, 100]
const PLANK: Rgb = [178, 134, 84]
const LOG: Rgb = [96, 68, 42]
const PLASTER: Rgb = [232, 222, 200]
const STONE: Rgb = [146, 146, 150]
const ROOF_RED: Rgb = [164, 66, 44]
const ROOF_DARK: Rgb = [84, 58, 42]
const ROOF_BLUE: Rgb = [70, 88, 120]
const ROOF_GREEN: Rgb = [70, 110, 74]
const GLASS_LIT: Rgb = [255, 214, 110]
const DOOR: Rgb = [70, 46, 28]
const LEAF: Rgb = [58, 124, 48]
const LEAF_LIGHT: Rgb = [90, 156, 62]
const WHEAT: Rgb = [222, 186, 82]
const WATER: Rgb = [58, 104, 168]
const GOLD: Rgb = [240, 200, 80]
const FLAG: Rgb = [196, 48, 52]

type Wall = 'plank' | 'plaster' | 'stone'
const WALLS: Wall[] = ['plank', 'plaster', 'stone', 'plaster']
const ROOFS: Rgb[] = [ROOF_RED, ROOF_DARK, ROOF_RED, ROOF_BLUE, ROOF_GREEN]

export const paintTitleBackground = () => {
  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const g = canvas.getContext('2d', { willReadFrequently: true })!
  const img = g.createImageData(W, H)
  const d = img.data
  /** haze: things far away are blended toward the warm horizon (0 = none) */
  let haze = 0
  const put = (x: number, y: number, c: Rgb, k = 1) => {
    x = Math.round(x)
    y = Math.round(y)
    if (x < 0 || y < 0 || x >= W || y >= H) return
    const i = (y * W + x) * 4
    const r = Math.min(255, c[0] * k)
    const gg = Math.min(255, c[1] * k)
    const b = Math.min(255, c[2] * k)
    d[i] = r + (HAZE[0] - r) * haze
    d[i + 1] = gg + (HAZE[1] - gg) * haze
    d[i + 2] = b + (HAZE[2] - b) * haze
    d[i + 3] = 255
  }
  const tint = (x: number, y: number, c: Rgb, t: number) => {
    x = Math.round(x)
    y = Math.round(y)
    if (x < 0 || y < 0 || x >= W || y >= H) return
    const i = (y * W + x) * 4
    d[i] += (c[0] - d[i]) * t
    d[i + 1] += (c[1] - d[i + 1]) * t
    d[i + 2] += (c[2] - d[i + 2]) * t
  }
  const rect = (x0: number, y0: number, w: number, h: number, c: Rgb, noise = 0.08, seed = 1) => {
    for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) put(x, y, c, 1 - noise / 2 + hash(x, y, seed) * noise)
  }
  /** stone blocks: offset courses, lit on the left, shaded on the right */
  const stones = (x0: number, y0: number, w: number, h: number, seed: number, light = true) => {
    for (let y = y0; y < y0 + h; y++)
      for (let x = x0; x < x0 + w; x++) {
        const joint = y % 3 === 0 || (x + ((Math.floor(y / 3) & 1) * 3)) % 6 === 0
        const side = !light ? 1 : x < x0 + 2 ? 1.1 : x > x0 + w - 3 ? 0.8 : 1
        put(x, y, STONE, (joint ? 0.84 : 1) * side * (0.9 + hash(x, y, seed) * 0.16))
      }
  }
  /** a warm glow around a lit pixel (dithered) */
  const glow = (cx: number, cy: number, r: number, t: number) => {
    for (let y = cy - r; y <= cy + r; y++)
      for (let x = cx - r; x <= cx + r; x++) {
        const q = Math.hypot(x - cx, y - cy) / r
        if (q < 1 && BAYER[(y & 3) * 4 + (x & 3)] / 16 < (1 - q) * 1.2) tint(x, y, GLASS_LIT, t * (1 - q))
      }
  }
  /** a lit window: frame cross, glow */
  const pane = (x: number, y: number, w = 3, h = 3, lit = true) => {
    rect(x, y, w, h, lit ? GLASS_LIT : [60, 70, 96], 0.1, 7)
    if (w >= 3) for (let k = 0; k < h; k++) put(x + (w >> 1), y + k, [196, 140, 64])
    if (lit) glow(x + (w >> 1), y + (h >> 1), 5, 0.28)
  }
  /** a pointed roof (cone in 2D): from half-width `half` at `base` up `rows` rows, lit left, shaded right */
  const spire = (cx: number, base: number, half: number, rows: number, c: Rgb, seed: number) => {
    for (let r = 0; r < rows; r++) {
      const hw = Math.max(0.5, half * (1 - r / rows))
      for (let x = Math.round(cx - hw); x < Math.round(cx + hw); x++) put(x, base - r, c, (x < cx ? 1.1 : 0.82) * (0.94 + hash(x, r, seed) * 0.1))
    }
  }
  const flag = (x: number, top: number, wave: number) => {
    for (let k = 0; k < 7; k++) put(x, top + k, LOG)
    for (let fx = 1; fx <= 6; fx++) for (let fy = 0; fy < 3; fy++) put(x + fx, top + fy + Math.round(Math.sin(fx * 0.9 + wave) * 0.6), FLAG, fy === 0 ? 1.1 : 0.9)
  }

  // ---- sky: dithered bands from deep blue to a golden horizon
  const bands = Array.from({ length: 10 }, (_, b) => {
    const q = b / 9
    return q < 0.5 ? mix(SKY_TOP, SKY_MID, q / 0.5) : mix(SKY_MID, SKY_LOW, (q - 0.5) / 0.5)
  })
  for (let y = 0; y < H; y++) {
    const t = Math.min(1, y / 170)
    for (let x = 0; x < W; x++) {
      const dither = (BAYER[(y & 3) * 4 + (x & 3)] / 16 - 0.5) / 9
      put(x, y, bands[Math.max(0, Math.min(9, Math.round((t + dither) * 9)))])
    }
  }
  // the low sun with a wide glow
  const sx = 366
  const sy = 120
  for (let y = sy - 48; y <= sy + 48; y++)
    for (let x = sx - 64; x <= sx + 64; x++) {
      const r = Math.max(Math.abs(x - sx), Math.abs(y - sy))
      if (r <= 11) put(x, y, r <= 8 ? SUN : [255, 214, 150])
      else if (BAYER[(y & 3) * 4 + (x & 3)] / 16 < (48 - Math.hypot((x - sx) * 0.75, y - sy)) / 40) tint(x, y, [255, 214, 160], 0.3)
    }
  // blocky clouds, lit gold from below
  for (let cy = 0; cy < 26; cy++)
    for (let cx = 0; cx < W / 8; cx++) {
      const n = fbm(cx * 0.13, cy * 0.42, 17, 3) - cy * 0.011
      if (n < 0.58) continue
      const below = fbm(cx * 0.13, (cy + 1) * 0.42, 17, 3) - (cy + 1) * 0.011 >= 0.58
      for (let y = 0; y < 3; y++)
        for (let x = 0; x < 8; x++) put(cx * 8 + x, 8 + cy * 3 + y, !below && y === 2 ? [246, 184, 150] : cy > 14 ? [255, 228, 206] : [244, 240, 250])
    }

  // ---- hazy mountains
  const ridgeAt = (x: number, base: number, amp: number, seed: number) => Math.round((base - fbm(Math.floor(x / 5) * 0.06, 0.5, seed, 3) * amp) / 3) * 3
  for (const [base, amp, seed, col] of [
    [166, 60, 11, [176, 150, 176]],
    [180, 48, 23, [148, 128, 160]]
  ] as const)
    for (let x = 0; x < W; x++) for (let y = ridgeAt(x, base, amp, seed); y < 214; y++) put(x, y, col as Rgb, 0.97 + hash(x >> 2, y >> 2, seed) * 0.06)

  // ---- the town hill: a broad mound, highest in the middle where the castle stands
  const hill = Array.from({ length: W }, (_, x) => {
    const mound = 32 * Math.exp(-(((x - ROAD) / 150) ** 2))
    return Math.round((202 - mound + (fbm(x * 0.03, 2.5, 31, 3) - 0.5) * 10) / 2) * 2
  })
  const ground = (x: number) => hill[Math.max(0, Math.min(W - 1, Math.round(x)))]
  for (let x = 0; x < W; x++)
    for (let y = hill[x]; y < H; y++) {
      const depth = y - hill[x]
      put(x, y, depth === 0 ? GRASS : hash(x, y, 34) > 0.72 ? GRASS_DARK : GRASS, (depth === 0 ? 1.12 : 0.9 + hash(x, y, 35) * 0.2) * Math.max(0.78, 1 - depth * 0.0025))
    }

  // ---- trees
  const tree = (x: number, base: number, size: number, seed: number) => {
    const trunkH = size + 2
    rect(x, base - trunkH, 2, trunkH, LOG, 0.1, seed)
    const cy = base - trunkH - size + 1
    for (let y = -size - 1; y <= size; y++)
      for (let dx = -size - 2; dx <= size + 3; dx++) {
        const q = ((dx - 0.5) / (size + 2.5)) ** 2 + (y / (size + 1)) ** 2
        if (q > 1 || hash(x + dx, y, seed) > 0.95 - q * 0.3) continue
        put(x + dx, cy + y, y < -size / 3 && dx < size ? LEAF_LIGHT : LEAF, 0.85 + hash(x + dx, y, seed + 1) * 0.25)
      }
  }

  // ---- the castle on the hilltop: curtain wall, four towers, the keep, flags
  const castle = () => {
    haze = 0.1
    const base = ground(ROAD) + 2
    const wallTop = base - 18
    // the keep (behind the wall)
    stones(ROAD - 15, wallTop - 34, 30, 36, 51)
    for (const wx of [ROAD - 9, ROAD + 6]) pane(wx, wallTop - 26, 3, 5)
    pane(ROAD - 2, wallTop - 14, 4, 6)
    spire(ROAD, wallTop - 35, 18, 22, ROOF_BLUE, 52)
    for (let k = 0; k < 3; k++) put(ROAD, wallTop - 57 - k, GOLD)
    flag(ROAD, wallTop - 66, 0.3)
    // the curtain wall with merlons
    stones(ROAD - 66, wallTop, 132, base - wallTop, 53, false)
    for (let x = ROAD - 66; x < ROAD + 66; x++) {
      put(x, wallTop, STONE, 0.75)
      if (((x - ROAD + 66) >> 2) % 2 === 0) for (let y = wallTop - 3; y < wallTop; y++) put(x, y, STONE, 0.95 + hash(x, y, 54) * 0.1)
    }
    // towers: two big outer ones, two smaller inner ones
    for (const [cx, w, h, roof, seed] of [
      [ROAD - 70, 16, 40, ROOF_BLUE, 55],
      [ROAD + 70, 16, 40, ROOF_BLUE, 56],
      [ROAD - 36, 12, 30, ROOF_RED, 57],
      [ROAD + 36, 12, 30, ROOF_RED, 58]
    ] as const) {
      stones(cx - w / 2, base - h, w, h, seed)
      pane(cx - 1, base - h + 8, 3, 4)
      if (h > 32) pane(cx - 1, base - h + 20, 3, 4)
      for (let x = cx - w / 2 - 1; x < cx + w / 2 + 1; x++) put(x, base - h, STONE, 0.7)
      spire(cx, base - h - 1, w / 2 + 2, Math.round(w * 1.1), roof as Rgb, seed)
      flag(cx, base - h - Math.round(w * 1.1) - 6, seed)
    }
    // the gate: an arch with a lit inside and a portcullis
    for (let y = base - 14; y < base; y++)
      for (let x = ROAD - 6; x < ROAD + 6; x++) {
        const arch = y < base - 10 && Math.hypot(x + 0.5 - ROAD, y - (base - 10)) > 6
        if (!arch) put(x, y, (x - ROAD + 6) % 3 === 0 || y % 3 === 0 ? [60, 46, 34] : [232, 176, 96])
      }
    haze = 0
  }

  // ---- houses
  const house = (x: number, base: number, w: number, h: number, wall: Wall, roof: Rgb, seed: number) => {
    // foundation and walls
    rect(x - 1, base - 2, w + 2, 3, STONE, 0.18, seed)
    const top = base - 2 - h
    for (let y = top; y < base - 2; y++)
      for (let xx = x; xx < x + w; xx++) {
        if (wall === 'plank') put(xx, y, PLANK, ((y - top) % 3 === 2 ? 0.82 : 1) * (0.94 + hash(xx >> 2, y, seed) * 0.1))
        else if (wall === 'stone') put(xx, y, STONE, ((xx + ((y >> 1) & 1) * 2) % 4 === 0 || y % 2 === 0 ? 0.86 : 1) * (0.9 + hash(xx, y, seed) * 0.16))
        else put(xx, y, PLASTER, 0.95 + hash(xx, y, seed) * 0.06)
      }
    // timber frame / log corners, the right side a little shaded
    for (let y = top; y < base - 2; y++) {
      put(x, y, LOG)
      put(x + w - 1, y, LOG)
      tint(x + w - 2, y, [0, 0, 0], 0.12)
      if (wall === 'plaster' && w > 16) put(x + Math.floor(w / 2), y, LOG)
    }
    if (wall === 'plaster') for (let xx = x; xx < x + w; xx++) put(xx, top + Math.floor(h / 2), LOG)
    // door and lit windows
    const door = x + Math.floor(w / 2) - 1 + (wall === 'plaster' && w > 16 ? 2 : 0)
    rect(door, base - 8, 3, 6, DOOR, 0.1, seed)
    put(door + 2, base - 5, GOLD)
    for (let wx = x + 2; wx + 3 < x + w - 1; wx += 6) {
      if (wx + 3 > door - 1 && wx < door + 4) continue
      for (const wy of h > 14 ? [top + 3, top + h - 8] : [top + Math.max(2, h - 9)]) pane(wx, wy, 3, 3, hash(wx, wy, seed) > 0.15)
    }
    // a stepped gable roof with eaves
    const rh = Math.ceil((w + 4) / 2)
    for (let r = 0; r < rh; r++)
      for (let xx = x - 2 + r; xx <= x + w + 1 - r; xx++) put(xx, top - 1 - r, roof, (r === 0 ? 0.72 : 1) * ((xx + r) % 3 === 0 ? 0.9 : 1) * (xx > x + w / 2 + 1 ? 0.88 : 1) * (0.94 + hash(xx, r, seed) * 0.1))
    // chimney and smoke
    if (hash(seed, 9, 74) > 0.4) {
      const cx = x + w - 5
      rect(cx, top - rh + 2, 2, rh - 1, STONE, 0.2, seed)
      for (let k = 0; k < 7; k++) {
        const py = top - rh - k * 3
        const px = cx + Math.round(Math.sin(k * 0.9 + seed) * 1.5) + Math.floor(k / 2)
        for (const [ox, oy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) if (hash(k, ox + oy * 2, seed) > k * 0.1) tint(px + ox, py + oy, [210, 206, 214], 0.7 - k * 0.08)
      }
    }
  }
  /** one terrace of houses along the hill, `off` below the hill line; keeps the road (and `skip`) clear */
  const terrace = (off: number, scale: number, gap: number, seed: number, skip: (x0: number, x1: number) => boolean) => {
    let x = 2 + Math.floor(hash(seed, 0, 1) * 10)
    for (let i = 0; x < W; i++) {
      const w = Math.round((16 + hash(i, 1, seed) * 14) * scale)
      const h = Math.round((11 + hash(i, 2, seed) * 9) * scale)
      const roadHalf = 9 + off * 0.5
      if (!(x + w + 2 > ROAD - roadHalf && x - 2 < ROAD + roadHalf) && !skip(x, x + w)) {
        const base = ground(x + w / 2) + off
        house(x, base, w, h, WALLS[Math.floor(hash(i, 3, seed) * 4)], ROOFS[Math.floor(hash(i, 4, seed) * 5)], seed + i * 7)
        if (hash(i, 5, seed) > 0.55) tree(x + w + Math.floor(gap / 2), base + 1, 3 + Math.floor(hash(i, 6, seed) * 2), seed + i)
      }
      x += w + gap + Math.floor(hash(i, 7, seed) * 6)
    }
  }

  // the church (left)
  const church = (x: number) => {
    const base = ground(x + 9) + 6
    const w = 18
    const h = 58
    const top = base - h
    stones(x, top, w, h, 81)
    for (const wy of [top + 34, top + 18]) {
      pane(x + 7, wy, 4, 7)
      put(x + 7, wy, STONE)
      put(x + 10, wy, STONE)
    }
    rect(x + 5, top + 4, 8, 8, [40, 34, 40], 0.05, 83)
    rect(x + 7, top + 6, 4, 5, [214, 170, 70], 0.15, 84)
    rect(x + 6, base - 10, 6, 10, DOOR, 0.1, 85)
    spire(x + 9, top - 1, 11, 30, ROOF_BLUE, 86)
    for (let k = 0; k < 4; k++) put(x + 9, top - 31 - k, GOLD)
    put(x + 8, top - 33, GOLD)
    put(x + 10, top - 33, GOLD)
    // the nave to its right
    house(x + w, base, 26, 16, 'stone', ROOF_DARK, 87)
  }

  // the windmill (right)
  const windmill = (x: number) => {
    const base = ground(x) + 4
    const h = 46
    for (let y = 0; y < h; y++) {
      const half = 9 - (y / h) * 4
      for (let xx = Math.round(x - half); xx < Math.round(x + half); xx++) put(xx, base - y, PLASTER, (xx < x - half + 2 ? 1.04 : xx > x + half - 3 ? 0.84 : 0.96) * (0.95 + hash(xx, y, 91) * 0.07))
    }
    for (let r = 0; r < 8; r++) for (let xx = x - 7 + r; xx < x + 7 - r; xx++) put(xx, base - h - r, ROOF_DARK, 0.9 + hash(xx, r, 92) * 0.15)
    rect(x - 2, base - 9, 4, 9, DOOR, 0.1, 93)
    pane(x - 1, base - 30, 3, 3)
    // four sails on a hub
    const hx = x
    const hy = base - h + 4
    for (let s = 0; s < 4; s++) {
      const a = 0.35 + (s * Math.PI) / 2
      const ux = Math.cos(a)
      const uy = Math.sin(a)
      for (let t = 2; t < 30; t++) {
        put(hx + ux * t, hy + uy * t, LOG)
        if (t > 6) for (let k = 1; k <= 4; k++) put(hx + ux * t - uy * k, hy + uy * t + ux * k, (t + k) % 4 === 0 ? LOG : [236, 226, 206], 0.92 + hash(t, k, 95 + s) * 0.1)
      }
    }
    rect(hx - 1, hy - 1, 3, 3, LOG, 0.1, 96)
  }

  // back to front: trees on the ridge, the castle, the back terrace (hazy), landmarks, two front terraces
  for (let i = 0; i < 16; i++) {
    const x = 6 + i * 30 + Math.floor(hash(i, 1, 61) * 14)
    if (Math.abs(x - ROAD) < 80) continue
    tree(x, ground(x) - 1, 4 + Math.floor(hash(i, 2, 62) * 3), 60 + i)
  }
  castle()
  haze = 0.08
  terrace(1, 0.8, 4, 200, (a, b) => b > ROAD - 80 && a < ROAD + 80)
  haze = 0
  church(50)
  windmill(422)
  const nearLandmark = (a: number, b: number) => (b > 46 && a < 98) || (b > 408 && a < 436)
  terrace(12, 0.95, 6, 300, nearLandmark)
  terrace(25, 1.12, 10, 400, nearLandmark)

  // ---- the road from the bottom up to the castle gate, wheat fields beside it, lanterns along it
  const gateY = ground(ROAD) + 2
  const roadAt = (y: number) => {
    const t = (y - gateY) / (H - gateY)
    return { mid: ROAD + Math.sin(t * 3.4) * 7 * (1 - t), half: 5 + t * t * 34 + t * 6 }
  }
  for (let y = gateY; y < H; y++) {
    const { mid, half } = roadAt(y)
    for (let x = Math.floor(mid - half); x <= Math.ceil(mid + half); x++) {
      const edge = Math.abs(x - mid) > half - 1.5
      put(x, y, edge ? DIRT : PATH, (0.9 + hash(x >> 1, y >> 1, 141) * 0.16) * (edge ? 1.1 : 1))
    }
  }
  // wheat in the foreground on both sides of the road
  for (let y = 232; y < 254; y++)
    for (let x = 132; x < 348; x++) {
      const { mid, half } = roadAt(y)
      if (Math.abs(x - mid) < half + 6) continue
      const edge = Math.min(x - 132, 348 - x)
      if (edge < (254 - y) * 0.4) continue
      const row = (y - 232) % 4
      put(x, y, row === 3 ? DIRT : WHEAT, (row === 0 ? 1.12 : 0.95) * (0.88 + hash(x, y, 36) * 0.22))
    }
  // fences in front of the fields
  for (let x = 128; x < 352; x++) {
    const { mid, half } = roadAt(256)
    if (Math.abs(x - mid) < half + 4) continue
    put(x, 252, LOG, 1.15)
    put(x, 255, LOG)
    if (x % 6 === 0) rect(x, 249, 1, 9, LOG, 0.1, 161)
  }
  const lantern = (x: number, y: number) => {
    rect(x, y - 9, 1, 9, LOG, 0.1, 131)
    rect(x - 1, y - 12, 3, 3, GLASS_LIT, 0.1, 132)
    put(x, y - 13, LOG)
    glow(x, y - 11, 8, 0.45)
  }
  for (const y of [208, 226, 248]) {
    const { mid, half } = roadAt(y)
    lantern(Math.round(mid - half - 4), y)
    lantern(Math.round(mid + half + 4), y)
  }

  // ---- the pond (bottom right): the sky and the town mirrored
  const PY = 236
  for (let y = PY; y < H; y++)
    for (let x = 340; x < W; x++) {
      const q = ((x - 422) / 86) ** 2 + ((y - 258) / 22) ** 2
      if (q > 1) continue
      const i = (y * W + x) * 4
      const m = ((2 * PY - y) * W + x) * 4
      const rip = (y + (x >> 3)) % 4 === 0 ? 1.12 : 1
      d[i] = (WATER[0] * 0.5 + d[m] * 0.5) * rip
      d[i + 1] = (WATER[1] * 0.5 + d[m + 1] * 0.5) * rip
      d[i + 2] = (WATER[2] * 0.5 + d[m + 2] * 0.5) * rip
      if (q > 0.84) put(x, y, [196, 176, 122], 0.9 + hash(x, y, 151) * 0.15)
    }

  // ---- the meadow: flowers and tufts
  const FLOWERS: Rgb[] = [
    [220, 46, 52],
    [250, 214, 40],
    [244, 244, 236],
    [150, 110, 210],
    [236, 132, 24]
  ]
  const inMeadow = (x: number, y: number) => {
    if (y < ground(x) + 30) return false
    const { mid, half } = roadAt(y)
    if (Math.abs(x - mid) < half + 3) return false
    if (y >= 230 && y < 258 && x > 128 && x < 352) return false
    return ((x - 422) / 90) ** 2 + ((y - 258) / 26) ** 2 > 1
  }
  for (let i = 0; i < 420; i++) {
    const x = Math.floor(hash(i, 1, 171) * W)
    const y = 200 + Math.floor(hash(i, 2, 172) * (H - 202))
    if (!inMeadow(x, y)) continue
    put(x, y + 1, GRASS_DARK)
    put(x, y, FLOWERS[i % FLOWERS.length], 1.05)
  }
  for (let i = 0; i < 700; i++) {
    const x = Math.floor(hash(i, 3, 173) * W)
    const y = 210 + Math.floor(hash(i, 4, 174) * (H - 210))
    if (!inMeadow(x, y)) continue
    put(x, y, GRASS_DARK, 0.9)
    put(x, y - 1, GRASS_DARK, 0.85)
  }
  // two big trees framing the bottom corners
  tree(16, H + 2, 10, 181)
  tree(338, H + 4, 8, 182)

  // warm evening light from the sun's side, and a darker bottom for the menu
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4
      const warm = Math.max(0, 1 - Math.hypot(x - sx, (y - sy) * 1.4) / 300) * 0.16
      d[i] = Math.min(255, d[i] * (1 + warm))
      d[i + 1] = Math.min(255, d[i + 1] * (1 + warm * 0.5))
      if (y > H * 0.78) {
        const k = 1 - ((y - H * 0.78) / (H * 0.22)) * 0.25
        d[i] *= k
        d[i + 1] *= k
        d[i + 2] *= k
      }
    }
  g.putImageData(img, 0, 0)
  document.documentElement.style.setProperty('--title-bg', `url(${canvas.toDataURL()})`)
}

/** fade the title picture in over the painted one once it has downloaded and decoded (small: phones, LOW) */
export const showTitlePhoto = (small: boolean) => {
  const url = small ? photoSmall : photoLarge
  const img = new Image()
  img.src = url
  img
    .decode()
    .then(() => {
      document.documentElement.style.setProperty('--title-photo', `url(${url})`)
      document.body.classList.add('title-photo')
    })
    .catch(() => {
      // offline or blocked: the painted picture stays
    })
}
