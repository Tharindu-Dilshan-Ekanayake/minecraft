/**
 * The world's background sounds, made of WebAudio nodes (no sound files) and scheduled by a slow
 * timer (never per frame): birdsong in the day, crickets at night under the open sky, drips and a low
 * wind in caves. Each call is a couple of oscillators or a short noise burst, so it costs next to
 * nothing; quiet, under the music.
 */

export type Place = 'day' | 'night' | 'cave' | 'none'

export class Ambient {
  private readonly out: GainNode
  private readonly noise: AudioBuffer
  private timer = 0
  private place: Place = 'none'
  private wind: { src: AudioBufferSourceNode; gain: GainNode } | null = null
  private level = 1

  constructor(private readonly ctx: BaseAudioContext, destination: AudioNode) {
    this.out = ctx.createGain()
    this.out.gain.value = 0
    this.out.connect(destination)
    // one second of noise, reused for drips' splashes and the cave wind
    this.noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate)
    const d = this.noise.getChannelData(0)
    let seed = 99
    for (let i = 0; i < d.length; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0
      d[i] = (seed / 4294967296) * 2 - 1
    }
  }

  /** 0..1 (the master and the game's own music / sound settings apply on top) */
  setVolume(v: number) {
    this.level = v
    this.out.gain.setTargetAtTime(this.timer ? v : 0, this.ctx.currentTime, 0.5)
  }

  start() {
    if (this.timer) return
    this.out.gain.setTargetAtTime(this.level, this.ctx.currentTime, 1)
    this.timer = window.setInterval(() => this.tick(), 400)
  }

  stop() {
    if (!this.timer) return
    clearInterval(this.timer)
    this.timer = 0
    this.out.gain.setTargetAtTime(0, this.ctx.currentTime, 0.4)
  }

  /** where the player is (the game tells it a few times a second) */
  setPlace(place: Place) {
    if (place === this.place) return
    this.place = place
    this.setWind(place === 'cave')
  }

  private tick() {
    const t = this.ctx.currentTime + 0.05
    const r = Math.random()
    if (this.place === 'day' && r < 0.22) this.bird(t)
    else if (this.place === 'night' && r < 0.5) this.cricket(t)
    else if (this.place === 'cave' && r < 0.12) this.drip(t)
  }

  /** a bird: two to five quick whistles gliding down or up */
  private bird(t: number) {
    const ctx = this.ctx
    const base = 2200 + Math.random() * 1600
    const notes = 2 + Math.floor(Math.random() * 4)
    const up = Math.random() < 0.5
    for (let i = 0; i < notes; i++) {
      const at = t + i * (0.09 + Math.random() * 0.05)
      const o = ctx.createOscillator()
      const g = ctx.createGain()
      const f0 = base * (1 + (Math.random() - 0.5) * 0.15)
      o.frequency.setValueAtTime(f0, at)
      o.frequency.exponentialRampToValueAtTime(f0 * (up ? 1.35 : 0.72), at + 0.07)
      g.gain.setValueAtTime(0, at)
      g.gain.linearRampToValueAtTime(0.05, at + 0.01)
      g.gain.exponentialRampToValueAtTime(0.0005, at + 0.08)
      o.connect(g).connect(this.out)
      o.start(at)
      o.stop(at + 0.09)
    }
  }

  /** a cricket: a few fast pulses of a high tone */
  private cricket(t: number) {
    const ctx = this.ctx
    const o = ctx.createOscillator()
    const g = ctx.createGain()
    o.frequency.value = 4300 + Math.random() * 500
    g.gain.setValueAtTime(0, t)
    const pulses = 3 + Math.floor(Math.random() * 3)
    for (let i = 0; i < pulses; i++) {
      const at = t + i * 0.045
      g.gain.setValueAtTime(0.018, at)
      g.gain.setValueAtTime(0, at + 0.022)
    }
    o.connect(g).connect(this.out)
    o.start(t)
    o.stop(t + pulses * 0.045 + 0.05)
  }

  /** a drip: a falling plink with a little splash, echoing */
  private drip(t: number) {
    const ctx = this.ctx
    const o = ctx.createOscillator()
    const g = ctx.createGain()
    const f = 900 + Math.random() * 700
    o.frequency.setValueAtTime(f * 1.5, t)
    o.frequency.exponentialRampToValueAtTime(f, t + 0.05)
    g.gain.setValueAtTime(0, t)
    g.gain.linearRampToValueAtTime(0.06, t + 0.004)
    g.gain.exponentialRampToValueAtTime(0.0005, t + 0.25)
    const echo = ctx.createDelay(0.5)
    echo.delayTime.value = 0.18
    const fb = ctx.createGain()
    fb.gain.value = 0.35
    o.connect(g)
    g.connect(this.out)
    g.connect(echo).connect(fb).connect(echo)
    fb.connect(this.out)
    o.start(t)
    o.stop(t + 0.3)
    // the echo loop fades by itself; its nodes go when nothing references them
  }

  /** a soft low wind in caves: looping filtered noise */
  private setWind(on: boolean) {
    const ctx = this.ctx
    if (on && !this.wind) {
      const src = ctx.createBufferSource()
      src.buffer = this.noise
      src.loop = true
      const f = ctx.createBiquadFilter()
      f.type = 'lowpass'
      f.frequency.value = 260
      const gain = ctx.createGain()
      gain.gain.value = 0
      gain.gain.setTargetAtTime(0.05, ctx.currentTime, 2)
      src.connect(f).connect(gain).connect(this.out)
      src.start()
      this.wind = { src, gain }
    } else if (!on && this.wind) {
      const w = this.wind
      this.wind = null
      w.gain.gain.setTargetAtTime(0, ctx.currentTime, 0.8)
      w.src.stop(ctx.currentTime + 3)
    }
  }
}
