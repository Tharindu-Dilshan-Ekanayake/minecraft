/**
 * Player body vs voxel grid: an axis-aligned box (0.6 x 1.8) moved one axis
 * at a time (Y, X, Z like Java) in small sub-steps so it never tunnels.
 * Unloaded chunks count as solid, so the player cannot fall out of the world.
 */
import { B, LIQUID, SOLID } from '../../../server/src/sim/blocks.ts'
import { PLAYER_HALF_WIDTH, PLAYER_HEIGHT } from '../../../server/src/sim/constants.ts'

export type BlockSource = { getBlock(x: number, y: number, z: number): number }

export type Body = {
  x: number
  y: number
  z: number
  vx: number
  vy: number
  vz: number
  onGround: boolean
  hitWall: boolean
  hitCeiling: boolean
}

const HW = PLAYER_HALF_WIDTH
const H = PLAYER_HEIGHT
const EPS = 1e-3

const solid = (w: BlockSource, x: number, y: number, z: number) => SOLID[w.getBlock(x, y, z)] === 1

/** any solid block overlapping the box with feet at (x, y, z)? */
export const boxBlocked = (w: BlockSource, x: number, y: number, z: number) => {
  const x0 = Math.floor(x - HW + EPS)
  const x1 = Math.floor(x + HW - EPS)
  const y0 = Math.floor(y + EPS)
  const y1 = Math.floor(y + H - EPS)
  const z0 = Math.floor(z - HW + EPS)
  const z1 = Math.floor(z + HW - EPS)
  for (let by = y0; by <= y1; by++) for (let bz = z0; bz <= z1; bz++) for (let bx = x0; bx <= x1; bx++) if (solid(w, bx, by, bz)) return true
  return false
}

/** solid ground directly under the box? (sneak edge check) */
export const hasSupport = (w: BlockSource, x: number, y: number, z: number) => {
  const by = Math.floor(y - 0.05)
  const x0 = Math.floor(x - HW + EPS)
  const x1 = Math.floor(x + HW - EPS)
  const z0 = Math.floor(z - HW + EPS)
  const z1 = Math.floor(z + HW - EPS)
  for (let bz = z0; bz <= z1; bz++) for (let bx = x0; bx <= x1; bx++) if (solid(w, bx, by, bz)) return true
  return false
}

const moveY = (w: BlockSource, b: Body, dy: number) => {
  if (dy === 0) return
  const ny = b.y + dy
  const edge = dy > 0 ? Math.floor(ny + H - EPS) : Math.floor(ny + EPS)
  const x0 = Math.floor(b.x - HW + EPS)
  const x1 = Math.floor(b.x + HW - EPS)
  const z0 = Math.floor(b.z - HW + EPS)
  const z1 = Math.floor(b.z + HW - EPS)
  for (let bz = z0; bz <= z1; bz++)
    for (let bx = x0; bx <= x1; bx++) {
      if (!solid(w, bx, edge, bz)) continue
      if (dy < 0) {
        b.y = edge + 1
        b.onGround = true
      } else {
        b.y = edge - H - EPS
        b.hitCeiling = true
      }
      b.vy = 0
      return
    }
  b.y = ny
}

const moveX = (w: BlockSource, b: Body, dx: number) => {
  if (dx === 0) return
  const nx = b.x + dx
  const edge = dx > 0 ? Math.floor(nx + HW - EPS) : Math.floor(nx - HW + EPS)
  const y0 = Math.floor(b.y + EPS)
  const y1 = Math.floor(b.y + H - EPS)
  const z0 = Math.floor(b.z - HW + EPS)
  const z1 = Math.floor(b.z + HW - EPS)
  for (let by = y0; by <= y1; by++)
    for (let bz = z0; bz <= z1; bz++) {
      if (!solid(w, edge, by, bz)) continue
      b.x = dx > 0 ? edge - HW - EPS : edge + 1 + HW + EPS
      b.vx = 0
      b.hitWall = true
      return
    }
  b.x = nx
}

const moveZ = (w: BlockSource, b: Body, dz: number) => {
  if (dz === 0) return
  const nz = b.z + dz
  const edge = dz > 0 ? Math.floor(nz + HW - EPS) : Math.floor(nz - HW + EPS)
  const y0 = Math.floor(b.y + EPS)
  const y1 = Math.floor(b.y + H - EPS)
  const x0 = Math.floor(b.x - HW + EPS)
  const x1 = Math.floor(b.x + HW - EPS)
  for (let by = y0; by <= y1; by++)
    for (let bx = x0; bx <= x1; bx++) {
      if (!solid(w, bx, by, edge)) continue
      b.z = dz > 0 ? edge - HW - EPS : edge + 1 + HW + EPS
      b.vz = 0
      b.hitWall = true
      return
    }
  b.z = nz
}

/**
 * Move the body by its velocity for dt seconds. `sneakEdges` keeps a
 * sneaking player from walking off a ledge (Java behaviour).
 */
export const moveBody = (w: BlockSource, b: Body, dt: number, sneakEdges: boolean) => {
  const dx = b.vx * dt
  const dy = b.vy * dt
  const dz = b.vz * dt
  const steps = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz)) / 0.35))
  const wasGround = b.onGround
  b.onGround = false
  b.hitWall = false
  b.hitCeiling = false
  for (let i = 0; i < steps; i++) {
    moveY(w, b, dy / steps)
    const sx = dx / steps
    const sz = dz / steps
    if (sneakEdges && wasGround) {
      // only move along an axis if there is still ground under the box afterwards
      if (sx && hasSupport(w, b.x + sx, b.y, b.z)) moveX(w, b, sx)
      else if (sx) b.vx = 0
      if (sz && hasSupport(w, b.x, b.y, b.z + sz)) moveZ(w, b, sz)
      else if (sz) b.vz = 0
    } else {
      moveX(w, b, sx)
      moveZ(w, b, sz)
    }
  }
}

/** liquid (1 water, 2 lava, 0 none) in the cell at a point */
export const liquidAt = (w: BlockSource, x: number, y: number, z: number) => LIQUID[w.getBlock(Math.floor(x), Math.floor(y), Math.floor(z))]

/** any cactus touching the box (Java: 1 damage per hit) */
export const touchingCactus = (w: BlockSource, x: number, y: number, z: number) => {
  const pad = 0.07
  const x0 = Math.floor(x - HW - pad)
  const x1 = Math.floor(x + HW + pad)
  const z0 = Math.floor(z - HW - pad)
  const z1 = Math.floor(z + HW + pad)
  const y0 = Math.floor(y - 0.01)
  const y1 = Math.floor(y + H)
  for (let by = y0; by <= y1; by++) for (let bz = z0; bz <= z1; bz++) for (let bx = x0; bx <= x1; bx++) if (w.getBlock(bx, by, bz) === B.cactus) return true
  return false
}
