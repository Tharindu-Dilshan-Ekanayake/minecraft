/**
 * Worlds to and from the player's account, off the main thread: a big world is megabytes, and packing,
 * gzip and base64 here never cost the game a frame. The main thread side is saves/cloud.ts; the server
 * side server/src/api/saves.ts. A world travels as its backup text (saves/format.ts), gzipped, as
 * base64; one bigger than a piece goes in pieces, then is put in place.
 *
 *   { t: 'up', job, api, token, id, upload, base, device, meta, save, partChars, maxBytes }
 *       -> { job, ok: true, updatedAt } | { job, ok: false, status, error }
 *   { t: 'down', job, api, token, id }
 *       -> { job, ok: true, updatedAt, dataAt, meta, save } (save.edits is handed over) | { job, ok: false, status, error }
 *
 * status: the server's answer (409 conflict / full / missing, 413 too big...), 0 no answer (offline, timed
 * out), -1 broken here (not a world, no gzip in this browser).
 */
import { decodeBackup, encodeBackup, fromBase64, toBase64, type WorldInfo, type WorldSave } from './format'

export type CloudUp = {
  t: 'up'
  job: number
  api: string
  token: string
  id: string
  upload: string
  base: number
  device: string
  meta: WorldInfo
  save: WorldSave
  partChars: number
  maxBytes: number
}
export type CloudDown = { t: 'down'; job: number; api: string; token: string; id: string }
export type CloudReply =
  | { job: number; ok: true; updatedAt: number; dataAt?: number; meta?: WorldInfo; save?: WorldSave }
  | { job: number; ok: false; status: number; error: string }

/** one request at most (a piece is ~0.5 MB: slow mobile data still makes it) */
const TIMEOUT_MS = 60_000

class Failed extends Error {
  constructor(
    public status: number,
    message: string
  ) {
    super(message)
  }
}

const call = async <T>(api: string, token: string, path: string, body?: unknown): Promise<T> => {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS)
  try {
    let res: Response
    try {
      res = await fetch(api + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: ctrl.signal,
        cache: 'no-store'
      })
    } catch {
      throw new Failed(0, 'no answer')
    }
    const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null
    if (!res.ok || !data) throw new Failed(res.status || 0, data?.error ?? `error ${res.status}`)
    return data
  } finally {
    clearTimeout(timer)
  }
}

const gzip = async (text: string): Promise<Uint8Array | null> => {
  if (typeof CompressionStream === 'undefined') return null
  try {
    const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))
    return new Uint8Array(await new Response(stream).arrayBuffer())
  } catch {
    return null
  }
}
const gunzip = async (data: Uint8Array) => {
  if (typeof DecompressionStream === 'undefined') throw new Failed(-1, 'this browser cannot unpack the world')
  const stream = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('gzip'))
  return new Response(stream).text()
}

const up = async (m: CloudUp) => {
  const text = encodeBackup(m.meta, m.save)
  const gz = await gzip(text)
  const bytes = gz ?? new TextEncoder().encode(text)
  if (bytes.byteLength > m.maxBytes) throw new Failed(413, 'too big')
  const data = toBase64(bytes)
  const commit = { id: m.id, upload: m.upload, base: m.base, device: m.device, meta: m.meta, gz: !!gz, size: bytes.byteLength }
  // most worlds: one request in all
  if (data.length <= m.partChars) return call<{ updatedAt: number }>(m.api, m.token, '/api/me/save', { ...commit, parts: 1, data })
  // a piece is a whole number of base64 quads (partChars is one), so each stands alone
  const parts = Math.ceil(data.length / m.partChars)
  for (let n = 0; n < parts; n++)
    await call(m.api, m.token, '/api/me/save/part', { id: m.id, upload: m.upload, n, data: data.slice(n * m.partChars, (n + 1) * m.partChars) })
  return call<{ updatedAt: number }>(m.api, m.token, '/api/me/save', { ...commit, parts })
}

type Stored = { meta: WorldInfo; updatedAt: number; dataAt?: number; gz: boolean; upload: string; parts: number; data?: string }

const down = async (m: CloudDown) => {
  const s = await call<Stored>(m.api, m.token, `/api/me/save?id=${encodeURIComponent(m.id)}`)
  let data = s.data
  if (data === undefined) {
    const pieces: string[] = []
    for (let n = 0; n < s.parts; n++)
      pieces.push((await call<{ data: string }>(m.api, m.token, `/api/me/save/part?id=${encodeURIComponent(m.id)}&upload=${encodeURIComponent(s.upload)}&n=${n}`)).data)
    data = pieces.join('')
  }
  const bytes = fromBase64(data)
  const text = s.gz ? await gunzip(bytes) : new TextDecoder().decode(bytes)
  const w = decodeBackup(text, s.meta?.name || 'World')
  if (!w) throw new Failed(-1, 'not a world')
  return { updatedAt: s.updatedAt, dataAt: s.dataAt ?? s.updatedAt, meta: s.meta, save: w.save }
}

const post = (reply: CloudReply, transfer: Transferable[] = []) =>
  (self as unknown as { postMessage(m: unknown, t: Transferable[]): void }).postMessage(reply, transfer)

self.onmessage = async (e: MessageEvent<CloudUp | CloudDown>) => {
  const m = e.data
  try {
    if (m.t === 'up') {
      const r = await up(m)
      post({ job: m.job, ok: true, updatedAt: r.updatedAt })
    } else {
      const r = await down(m)
      post({ job: m.job, ok: true, updatedAt: r.updatedAt, dataAt: r.dataAt, meta: r.meta, save: r.save }, [r.save.edits.buffer as ArrayBuffer])
    }
  } catch (err) {
    post({ job: m.job, ok: false, status: err instanceof Failed ? err.status : -1, error: String((err as Error)?.message ?? err) })
  }
}
