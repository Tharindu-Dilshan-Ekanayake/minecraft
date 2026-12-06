/**
 * Monster pathfinding: A* over the block grid, the way a walking mob can really go - a step up of one
 * block (with room overhead), a drop of up to three, diagonals only past two open sides, never into
 * water or lava, never onto a fence or wall top. Bounded (MAX_NODES cells, MAX_RANGE blocks), so one
 * search is a fraction of a millisecond; the mob sim allows a few searches per tick and each mob keeps
 * its path a while. When the goal cannot be reached it returns the way to the reachable cell nearest it
 * (round the wall, as close as it gets). Runs on the server only, never per frame in a browser.
 */
import type { SimWorld } from './mobs.ts'
import { LIQUID } from './blocks.ts'

const MAX_NODES = 420
const MAX_RANGE = 32
/** the most a path may drop in one step (a mob's fall does not hurt below 3.5) */
const MAX_DROP = 3
const DIRS = [
  [1, 0], [-1, 0], [0, 1], [0, -1],
  [1, 1], [1, -1], [-1, 1], [-1, -1]
]

type Node = { x: number; y: number; z: number; g: number; f: number; parent: Node | null; closed: boolean; heap: number }

const keyOf = (x: number, y: number, z: number) => ((x + 512) * 1024 + (z + 512)) * 512 + y

/**
 * The cells (feet x, y, z) from next to (sx, sy, sz) to (gx, gy, gz), flat [x, y, z, x, y, z...];
 * empty when no step can be made at all. `tall(id)` says which blocks are too high to step onto.
 */
export const findPath = (world: SimWorld, sx: number, sy: number, sz: number, gx: number, gy: number, gz: number, tall: (id: number) => boolean): number[] => {
  sx = Math.floor(sx)
  sy = Math.floor(sy + 0.01)
  sz = Math.floor(sz)
  gx = Math.floor(gx)
  gy = Math.floor(gy + 0.01)
  gz = Math.floor(gz)
  const ox = sx
  const oz = sz
  const nodes = new Map<number, Node>()
  const heap: Node[] = []
  const h = (x: number, y: number, z: number) => {
    const dx = Math.abs(x - gx)
    const dz = Math.abs(z - gz)
    return Math.max(dx, dz) + 0.414 * Math.min(dx, dz) + Math.abs(y - gy) * 0.5
  }
  const push = (n: Node) => {
    n.heap = heap.length
    heap.push(n)
    up(n.heap)
  }
  const up = (i: number) => {
    const n = heap[i]
    while (i > 0) {
      const p = (i - 1) >> 1
      if (heap[p].f <= n.f) break
      heap[i] = heap[p]
      heap[i].heap = i
      i = p
    }
    heap[i] = n
    n.heap = i
  }
  const pop = () => {
    const top = heap[0]
    const last = heap.pop()!
    if (heap.length) {
      let i = 0
      const n = last
      for (;;) {
        const l = i * 2 + 1
        if (l >= heap.length) break
        const r = l + 1
        const c = r < heap.length && heap[r].f < heap[l].f ? r : l
        if (heap[c].f >= n.f) break
        heap[i] = heap[c]
        heap[i].heap = i
        i = c
      }
      heap[i] = n
      n.heap = i
    }
    return top
  }

  /** where a mob at feet height y that steps into column (x, z) stands, or -1 */
  const standIn = (x: number, z: number, y: number, fromX: number, fromZ: number) => {
    const g = world.groundY(x, z, y + 1) + 1
    if (g - y > 1 || y - g > MAX_DROP) return -1
    const below = world.getBlock(x, g - 1, z)
    if (LIQUID[below] || LIQUID[world.getBlock(x, g, z)]) return -1
    if (world.isSolid(x, g + 1, z)) return -1
    if (g > y) {
      // a step up: not onto a fence or a wall, and room to jump where it stands
      if (tall(below)) return -1
      if (world.isSolid(fromX, y + 2, fromZ)) return -1
    }
    return g
  }

  const start: Node = { x: sx, y: sy, z: sz, g: 0, f: h(sx, sy, sz), parent: null, closed: false, heap: 0 }
  nodes.set(keyOf(sx, sy, sz), start)
  push(start)
  let best = start
  let bestH = start.f
  let expanded = 0
  while (heap.length && expanded < MAX_NODES) {
    const n = pop()
    n.closed = true
    expanded++
    const hn = n.f - n.g
    if (hn < bestH) {
      best = n
      bestH = hn
    }
    // there (next to it is enough: the mob closes the last step itself)
    if (Math.abs(n.x - gx) <= 1 && Math.abs(n.z - gz) <= 1 && Math.abs(n.y - gy) <= 1) {
      best = n
      break
    }
    for (let d = 0; d < 8; d++) {
      const dx = DIRS[d][0]
      const dz = DIRS[d][1]
      const x = n.x + dx
      const z = n.z + dz
      if (Math.abs(x - ox) > MAX_RANGE || Math.abs(z - oz) > MAX_RANGE) continue
      const y = standIn(x, z, n.y, n.x, n.z)
      if (y < 0) continue
      // diagonals: both sides open at the same level (no cutting a corner through a wall)
      if (dx && dz && (standIn(n.x + dx, n.z, n.y, n.x, n.z) !== y || standIn(n.x, n.z + dz, n.y, n.x, n.z) !== y)) continue
      const k = keyOf(x, y, z)
      let m = nodes.get(k)
      if (m?.closed) continue
      // a drop costs a little more (they would rather walk round than jump down)
      const g = n.g + (dx && dz ? 1.414 : 1) + (y < n.y ? 0.4 * (n.y - y) : y > n.y ? 0.3 : 0)
      if (!m) {
        m = { x, y, z, g, f: g + h(x, y, z), parent: n, closed: false, heap: 0 }
        nodes.set(k, m)
        push(m)
      } else if (g < m.g) {
        m.g = g
        m.f = g + h(x, y, z)
        m.parent = n
        up(m.heap)
      }
    }
  }
  const out: number[] = []
  for (let n: Node | null = best; n && n.parent; n = n.parent) out.push(n.z, n.y, n.x)
  return out.reverse()
}
