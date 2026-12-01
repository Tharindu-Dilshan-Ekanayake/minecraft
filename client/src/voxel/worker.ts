/**
 * Terrain worker: generates chunk data (shared world generator) and builds
 * chunk meshes (mesher.ts) off the main thread.
 *
 * Main -> worker: init {seed, gen}, centre {cx, cz},
 *   want {chunks: [{cx, cz, mesh, edits}]}, drop {keys}, edit {x, y, z, id}
 * Worker -> main: data {cx, cz, data}, mesh {cx, cz, opaque, water, minY, maxY}
 */
import { generateChunk } from '../../../server/src/sim/worldgen.ts'
import { CHUNK_VOLUME, chunkKey, blockIndex } from '../../../server/src/sim/voxel.ts'
import { CHUNK } from '../../../server/src/sim/constants.ts'
import { meshChunk, type MeshArrays } from './mesher'

type Want = { cx: number; cz: number; mesh: boolean }
type Msg =
  | { type: 'init'; seed: number; gen: number }
  | { type: 'centre'; cx: number; cz: number }
  | { type: 'want'; chunks: { cx: number; cz: number; mesh: boolean; edits: [number, number][] }[] }
  | { type: 'drop'; keys: number[] }
  | { type: 'edit'; x: number; y: number; z: number; id: number }

const APRON = 8
let seed = 0
let gen = 0
const data = new Map<number, Uint8Array>()
const wanted = new Map<number, Want>()
const meshed = new Set<number>()
const dirty = new Set<number>()
const pendingEdits = new Map<number, [number, number][]>()
let centreX = 0
let centreZ = 0
let scheduled = false

const post = (msg: unknown, transfer: Transferable[] = []) =>
  (self as unknown as { postMessage(m: unknown, t: Transferable[]): void }).postMessage(msg, transfer)

self.onmessage = (e: MessageEvent<Msg>) => {
  const m = e.data
  if (m.type === 'init') {
    seed = m.seed
    gen = m.gen
    data.clear()
    wanted.clear()
    meshed.clear()
    dirty.clear()
    pendingEdits.clear()
  } else if (m.type === 'centre') {
    centreX = m.cx
    centreZ = m.cz
  } else if (m.type === 'want') {
    for (const c of m.chunks) {
      const key = chunkKey(c.cx, c.cz)
      const prev = wanted.get(key)
      wanted.set(key, { cx: c.cx, cz: c.cz, mesh: c.mesh })
      if (!prev && c.edits.length) pendingEdits.set(key, c.edits)
      if (!c.mesh) meshed.delete(key)
    }
  } else if (m.type === 'drop') {
    for (const key of m.keys) {
      data.delete(key)
      wanted.delete(key)
      meshed.delete(key)
      dirty.delete(key)
      pendingEdits.delete(key)
    }
  } else if (m.type === 'edit') {
    applyEdit(m.x, m.y, m.z, m.id)
  }
  schedule()
}

const applyEdit = (x: number, y: number, z: number, id: number) => {
  const cx = Math.floor(x / CHUNK)
  const cz = Math.floor(z / CHUNK)
  const key = chunkKey(cx, cz)
  const lx = x - cx * CHUNK
  const lz = z - cz * CHUNK
  const i = blockIndex(lx, y, lz)
  const d = data.get(key)
  if (d) d[i] = id
  else if (wanted.has(key)) {
    const list = pendingEdits.get(key) ?? []
    list.push([i, id])
    pendingEdits.set(key, list)
  }
  // remesh every meshed chunk whose light / face region contains the edit
  const xs = [0, lx < APRON ? -1 : 1]
  const zs = [0, lz < APRON ? -1 : 1]
  for (const dz of zs)
    for (const dx of xs) {
      const k = chunkKey(cx + dx, cz + dz)
      if (meshed.has(k)) dirty.add(k)
    }
}

const schedule = () => {
  if (scheduled) return
  scheduled = true
  setTimeout(work, 0)
}

const dist = (w: Want) => (w.cx - centreX) ** 2 + (w.cz - centreZ) ** 2

const neighboursReady = (cx: number, cz: number) => {
  for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) if (!data.has(chunkKey(cx + dx, cz + dz))) return false
  return true
}

const generate = (key: number, w: Want) => {
  const d = new Uint8Array(CHUNK_VOLUME)
  generateChunk(seed, w.cx, w.cz, d)
  const edits = pendingEdits.get(key)
  if (edits) {
    for (const [i, id] of edits) d[i] = id
    pendingEdits.delete(key)
  }
  data.set(key, d)
  const copy = d.slice()
  post({ type: 'data', gen, cx: w.cx, cz: w.cz, data: copy }, [copy.buffer])
}

const transferOf = (m: MeshArrays | null): Transferable[] =>
  m ? [m.position.buffer, m.uv.buffer, m.color.buffer, m.light.buffer, m.index.buffer] : []

const mesh = (key: number, w: Want) => {
  const r = meshChunk(seed, w.cx, w.cz, (dx, dz) => data.get(chunkKey(w.cx + dx, w.cz + dz)))
  meshed.add(key)
  dirty.delete(key)
  post(
    { type: 'mesh', gen, cx: w.cx, cz: w.cz, opaque: r.opaque, water: r.water, minY: r.minY, maxY: r.maxY },
    [...transferOf(r.opaque), ...transferOf(r.water)]
  )
}

/** one unit of work, closest chunks first: remesh edits > generate > mesh */
const step = () => {
  let best: [number, Want] | null = null
  let bestD = Infinity
  for (const key of dirty) {
    const w = wanted.get(key)
    if (!w || !w.mesh) {
      dirty.delete(key)
      continue
    }
    const d = dist(w)
    if (d < bestD) {
      bestD = d
      best = [key, w]
    }
  }
  if (best) {
    mesh(best[0], best[1])
    return true
  }
  for (const [key, w] of wanted) {
    if (data.has(key)) continue
    const d = dist(w)
    if (d < bestD) {
      bestD = d
      best = [key, w]
    }
  }
  if (best) {
    generate(best[0], best[1])
    return true
  }
  for (const [key, w] of wanted) {
    if (!w.mesh || meshed.has(key) || !neighboursReady(w.cx, w.cz)) continue
    const d = dist(w)
    if (d < bestD) {
      bestD = d
      best = [key, w]
    }
  }
  if (best) {
    mesh(best[0], best[1])
    return true
  }
  return false
}

const work = () => {
  scheduled = false
  const t0 = performance.now()
  let more = true
  // time slice so new messages (edits, moves) are handled quickly
  while (more && performance.now() - t0 < 12) more = step()
  if (more) schedule()
}
