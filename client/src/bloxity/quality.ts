/**
 * Quality presets. LOW / MEDIUM / HIGH, auto-detected on start (mobile or
 * few cores -> LOW), driven by Boxity's graphics_quality setting afterwards,
 * and dropped one step automatically when the frame rate stays under 45.
 *
 * Every visual feature asks this store before rendering.
 */
import { isMobile } from '../utils'

export type Quality = 'LOW' | 'MEDIUM' | 'HIGH'

export type QualityPreset = {
  name: Quality
  /** device pixel ratio cap */
  dpr: number
  /** terrain render distance in 16-block chunks */
  renderDistance: number
  /** how many nearby players get a fully dressed Boxity avatar (rest: boxes) */
  dressedAvatars: number
  /** beyond this distance (blocks) remote players are plain boxes */
  avatarDistance: number
}

const PRESETS: Record<Quality, QualityPreset> = {
  LOW: { name: 'LOW', dpr: 1, renderDistance: 3, dressedAvatars: 2, avatarDistance: 20 },
  MEDIUM: { name: 'MEDIUM', dpr: 1.5, renderDistance: 4, dressedAvatars: 4, avatarDistance: 28 },
  HIGH: { name: 'HIGH', dpr: 2, renderDistance: 5, dressedAvatars: 8, avatarDistance: 40 }
}

const detect = (): Quality => {
  const cores = navigator.hardwareConcurrency || 4
  if (isMobile || cores <= 4) return 'LOW'
  return 'HIGH'
}

type Listener = (preset: QualityPreset) => void

class QualityStore {
  current: QualityPreset = PRESETS[detect()]
  private listeners = new Set<Listener>()
  private lowFpsSince = 0

  get = () => this.current

  /** Explicit choice (settings menu or Boxity graphics_quality). */
  set = (q: Quality) => {
    this.apply(q)
  }

  onChange = (cb: Listener) => {
    this.listeners.add(cb)
    cb(this.current)
    return () => {
      this.listeners.delete(cb)
    }
  }

  /** Call once a second with the measured FPS; drops a preset after 5 s < 45. */
  reportFps = (fps: number, now: number) => {
    if (fps >= 45) {
      this.lowFpsSince = 0
      return
    }
    if (!this.lowFpsSince) this.lowFpsSince = now
    if (now - this.lowFpsSince > 5000) {
      this.lowFpsSince = 0
      if (this.current.name === 'HIGH') this.apply('MEDIUM')
      else if (this.current.name === 'MEDIUM') this.apply('LOW')
    }
  }

  private apply(q: Quality) {
    if (this.current.name === q) return
    this.current = PRESETS[q]
    for (const l of this.listeners) l(this.current)
  }
}

export const quality = new QualityStore()

/** Boxity graphics_quality ('Low'|'Medium'|'High'|'Ultra') -> preset */
export const qualityFromSetting = (value: string): Quality => {
  switch ((value || '').toLowerCase()) {
    case 'low':
      return 'LOW'
    case 'medium':
      return 'MEDIUM'
    default:
      return 'HIGH'
  }
}
