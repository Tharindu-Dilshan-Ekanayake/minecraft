import * as THREE from 'three'
import type { SoundGroup } from '../../../server/src/sim/blocks.ts'
import { isMobile } from '../utils'
import { Ambient, type Place } from './ambient'
import { EFFECT_NAMES, makeEffect, type EffectName } from './effects'
import { Music } from './music'
import { STEP_KINDS, VARIANTS, makeBreak, makeSound, makeStep } from './sfx'
import SynthWorker from './synth.worker?worker'
import type { SynthJob, SynthRequest, SynthResult } from './synth.worker'

/**
 * Game audio: original block sounds (sfx.ts) for breaking, placing, footsteps and digging, effect
 * sounds (effects.ts: doors, pickups, clicks), the world's ambience (ambient.ts: birds, crickets, cave
 * drips and wind) and generative music (music.ts). No audio files; everything is made in idle time.
 * Browsers need a gesture first: the pointer-lock click on desktop, the first tap on phones.
 */
/** the old background track was mixed very quietly; the generated music matches its loudness */
const MUSIC_BASE = 0.06
const SFX_VOLUME = 0.15
/** footsteps (their own sounds, sfx.ts STEPS: about as loud as the quieter block sounds, under the rest) */
const STEP_VOLUME = 0.1
/** others' footsteps: heard this far (blocks), quieter with distance; at most this many at once */
const STEP_HEARING = 16
const STEPS_AT_ONCE = 6
const DIG_VOLUME = 0.07
const EFFECT_VOLUME: Record<EffectName, number> = {
  open: 0.2,
  close: 0.22,
  pop: 0.12,
  click: 0.08,
  hit: 0.22,
  crit: 0.24,
  munch: 0.16,
  draw: 0.14,
  shoot: 0.2,
  thunk: 0.16,
  block: 0.24,
  equip: 0.14,
  snap: 0.22,
  hurt: 0.18,
  moo: 0.2,
  oink: 0.18,
  baa: 0.16,
  cluck: 0.14,
  snort: 0.14,
  neigh: 0.15,
  bark: 0.2,
  meow: 0.14,
  growl: 0.2,
  groan: 0.2,
  rattle: 0.16,
  hiss: 0.22,
  chitter: 0.15,
  squelch: 0.18,
  // content phase 8
  xp: 0.1,
  levelup: 0.2,
  enchant: 0.2,
  anvil: 0.18,
  grind: 0.16,
  fireball: 0.22,
  splash: 0.2,
  crackle: 0.14,
  wail: 0.18,
  // content phase 10
  hmm: 0.16,
  trade: 0.18,
  deny: 0.16,
  horn: 0.3,
  fanfare: 0.22,
  fangs: 0.22,
  cackle: 0.16,
  roar: 0.24,
  grunt: 0.18,
  // content phase 11
  piston: 0.2,
  launch: 0.18,
  craft: 0.16,
  fizz: 0.14,
  // content phase 12
  blink: 0.16,
  shatter: 0.24,
  brush: 0.14,
  slurp: 0.2,
  squeeze: 0.2,
  steam: 0.17,
  drip: 0.12,
  isle_pop: 0.13,
  isle_chest: 0.2,
  isle_lucky: 0.2,
  isle_phase: 0.24,
  isle_reward: 0.24,
  isle_rare: 0.24,
  isle_epic: 0.28,
  isle_warn: 0.22,
  achieve: 0.22,
  reward: 0.24,
}
/** each creature's sound (by mob type); a hurt one sounds the same, higher */
const MOB_SOUND: Record<number, EffectName> = { 0: 'groan', 1: 'rattle', 2: 'squelch', 3: 'moo', 4: 'oink', 5: 'baa', 6: 'cluck', 7: 'snort', 8: 'bark', 33: 'neigh', 34: 'meow', 9: 'chitter', 10: 'squelch', 11: 'squelch', 12: 'groan', 13: 'rattle', 14: 'crackle', 15: 'wail', 16: 'squelch', 17: 'squelch', 18: 'groan', 19: 'hmm', 20: 'groan', 21: 'grunt', 22: 'grunt', 23: 'grunt', 24: 'cackle', 25: 'roar', 26: 'hmm', 30: 'blink', 31: 'roar', 32: 'groan' }
/** creature sounds fade out over this distance (blocks) */
const MOB_HEARING = 18
// scratch
const earPos = new THREE.Vector3()

/** creature sounds (a third copy each: several creatures may call at once) */
const MOB_SOUNDS = new Set<EffectName>(['moo', 'oink', 'baa', 'cluck', 'snort', 'neigh', 'bark', 'meow', 'growl', 'groan', 'rattle', 'hiss', 'chitter', 'squelch', 'crackle', 'wail', 'hmm', 'grunt', 'cackle', 'roar'])

export default class Audio {
  constructor(camera: THREE.PerspectiveCamera) {
    this.camera = camera
    // play / pause music and ambience (audio is only unlocked by a gesture); the first gesture also makes
    // the sound system if the menu's quiet moment has not yet
    document.addEventListener('pointerlockchange', () => this.syncBgm())
    const unlock = () => {
      this.start()
      const ctx = this.listener.context
      if (ctx.state === 'suspended') void ctx.resume()
      this.syncBgm()
    }
    window.addEventListener('pointerdown', unlock, { passive: true })
    window.addEventListener('touchend', unlock, { passive: true })
    window.addEventListener('keydown', unlock, { passive: true })
  }

  /** the sound system is made (start): until then sounds are skipped and settings kept for it */
  private ready = false

  /**
   * Make the sound system: the browser's audio engine (about 0.4 s on a slow phone, and silent until a
   * tap anyway), the music, the ambience and the sounds (made in a worker). Called once the menu shows,
   * or by the first tap / key if that comes sooner; nothing the second time.
   */
  start() {
    if (this.ready) return
    this.ready = true
    // not added to the camera: in the scene it re-schedules nine audio-position ramps every frame (three's
    // AudioListener), and nothing here uses its position (no panners: distance is worked out in play())
    const listener = new THREE.AudioListener()
    this.listener = listener

    this.music = new Music(listener.context, listener.getInput())
    this.music.setVolume(MUSIC_BASE * this.musicVolume)
    // block sounds, effects and the ambience go through one gain: the Sound Effects volume (Options)
    this.sfx = listener.context.createGain()
    this.sfx.connect(listener.getInput())
    this.ambient = new Ambient(listener.context, this.sfx)
    const route = (a: THREE.Audio) => {
      a.gain.disconnect()
      a.gain.connect(this.sfx)
      return a
    }

    // block sounds (4 variants per group, for breaking / placing and, quieter, for digging), the
    // effects, then the footsteps (4 per kind of ground): made in a worker (plain sample math), each
    // installed as it arrives
    this.soundSet = this.groups.map(() => [])
    this.digSet = this.groups.map(() => [])
    this.breakSet = this.groups.map(() => [])
    this.stepBuffers = STEP_KINDS.map(() => [])
    const installSound = (g: number, buffer: AudioBuffer) => {
      const audio = route(new THREE.Audio(listener))
      audio.setBuffer(buffer)
      audio.setVolume(SFX_VOLUME)
      this.soundSet[g].push(audio)
      const dig = route(new THREE.Audio(listener))
      dig.setBuffer(buffer)
      dig.setVolume(DIG_VOLUME)
      this.digSet[g].push(dig)
    }
    const installBreak = (g: number, buffer: AudioBuffer) => {
      const audio = route(new THREE.Audio(listener))
      audio.setBuffer(buffer)
      audio.setVolume(SFX_VOLUME)
      this.breakSet[g].push(audio)
    }
    const installEffect = (name: EffectName, buffer: AudioBuffer) => {
      this.effects[name] = (MOB_SOUNDS.has(name) ? [0, 1, 2] : [0, 1]).map(() => {
        const a = route(new THREE.Audio(listener))
        a.setBuffer(buffer)
        a.setVolume(EFFECT_VOLUME[name])
        return a
      })
    }
    const jobs: SynthJob[] = []
    this.groups.forEach((group, g) => {
      for (let v = 0; v < VARIANTS; v++) jobs.push({ id: g * VARIANTS + v, kind: 'sound', group, variant: v })
    })
    EFFECT_NAMES.forEach((name, i) => jobs.push({ id: this.groups.length * VARIANTS + i, kind: 'effect', name }))
    for (const step of STEP_KINDS) for (let v = 0; v < VARIANTS; v++) jobs.push({ id: jobs.length, kind: 'step', step, variant: v })
    // the breaking sounds last: the placing ones stand in until they are made
    this.groups.forEach(group => {
      for (let v = 0; v < VARIANTS; v++) jobs.push({ id: jobs.length, kind: 'break', group, variant: v })
    })
    const install = (job: SynthJob, buffer: AudioBuffer) => {
      if (job.kind === 'sound') installSound(this.groups.indexOf(job.group), buffer)
      else if (job.kind === 'break') installBreak(this.groups.indexOf(job.group), buffer)
      else if (job.kind === 'step') this.stepBuffers[STEP_KINDS.indexOf(job.step)].push(buffer)
      else installEffect(job.name, buffer)
    }
    const ctx = listener.context
    let worker: Worker | null = null
    try {
      worker = new SynthWorker()
    } catch {
      worker = null
    }
    if (worker) {
      worker.onmessage = (e: MessageEvent<SynthResult>) => {
        const job = jobs[e.data.id]
        const buffer = ctx.createBuffer(1, e.data.samples.length, ctx.sampleRate)
        buffer.copyToChannel(e.data.samples, 0)
        install(job, buffer)
        if (e.data.id === jobs.length - 1) worker?.terminate()
      }
      worker.postMessage({ sampleRate: ctx.sampleRate, jobs } satisfies SynthRequest)
    } else {
      // no workers: one small buffer per idle slot on the main thread
      const idle = (fn: () => void) =>
        typeof requestIdleCallback === 'function' ? requestIdleCallback(fn, { timeout: 2000 }) : setTimeout(fn, 50)
      const next = (i: number) => {
        const job = jobs[i]
        if (!job) return
        install(
          job,
          job.kind === 'sound'
            ? makeSound(ctx, job.group, job.variant)
            : job.kind === 'break'
              ? makeBreak(ctx, job.group, job.variant)
              : job.kind === 'step'
              ? makeStep(ctx, job.step, job.variant)
              : makeEffect(ctx, job.name)
        )
        idle(() => next(i + 1))
      }
      idle(() => next(0))
    }
    // what was set before it existed
    this.sfx.gain.value = this.effectsVolume
    this.applyMaster()
    if (this.place) this.ambient.setPlace(this.place, this.light)
    this.syncBgm()
  }

  listener!: THREE.AudioListener
  camera: THREE.PerspectiveCamera
  music!: Music
  ambient!: Ambient
  /** the Sound Effects volume: block sounds, effects, creatures and the ambience */
  private sfx!: GainNode
  private effectsVolume = 1
  private place: Place | null = null
  private light: number | undefined

  /** music slider in the game's own settings (0 = off) */
  disabled = false
  /** Boxity master_volume / music_volume (0..1) */
  masterVolume = 0.8
  musicVolume = 0.8
  /** true during Boxity ad breaks: everything muted */
  muted = false
  /** the player is in a world (not in the menus) */
  playing = false

  // one sound set per block sound group (see server/src/sim/blocks.ts)
  groups: SoundGroup[] = ['grass', 'sand', 'wood', 'leaf', 'dirt', 'stone', 'glass']

  soundSet: THREE.Audio[][] = []
  /** the block sounds again, quieter: the ticks while digging */
  digSet: THREE.Audio[][] = []
  /** a block breaking: fuller than placing (the pieces coming apart) */
  breakSet: THREE.Audio[][] = []
  /** footsteps: 4 variants per kind of ground (sfx.ts STEP_KINDS) */
  private stepBuffers: AudioBuffer[][] = []
  effects: Partial<Record<EffectName, THREE.Audio[]>> = {}

  index = 0
  private digIndex = 0
  /** the last footstep's variant (the next is another) and others' steps sounding now */
  private lastStep = -1
  private stepsSounding = 0

  private syncBgm() {
    // desktop: while the game holds the pointer; phones: while in a world
    if (!this.ready) return
    const inGame = this.playing && (isMobile || !!document.pointerLockElement)
    const ctx = this.listener.context
    if (inGame && !this.muted && ctx.state === 'suspended') void ctx.resume()
    if (inGame && !this.disabled && !this.muted) this.music.start()
    else this.music.stop()
    if (inGame && !this.muted) this.ambient.start()
    else this.ambient.stop()
  }

  /** in a world or in the menus (the UI tells it) */
  setPlaying(playing: boolean) {
    if (playing === this.playing) return
    this.playing = playing
    this.syncBgm()
  }

  /** where the player is: the ambience follows (birds by day, crickets at night, caves); light: the daylight 0..1 */
  setPlace(place: Place, light?: number) {
    this.place = place
    this.light = light
    if (this.ready) this.ambient.setPlace(place, light)
  }

  /** the weather where the player is (twice a second): rain / snow / storm 0..1, a roof overhead */
  setWeather(rain: number, snow: number, storm: number, covered: boolean) {
    if (this.disabled || !this.ready) return
    this.ambient.setWeather(rain, snow, storm, covered)
  }

  /** thunder after a lightning strike `distance` blocks away (later and quieter further off) */
  thunder(distance: number) {
    if (this.disabled || this.muted || !this.ready) return
    this.ambient.thunder(Math.min(3.5, distance / 45), Math.max(0.25, Math.min(1, 1.25 - distance / 110)))
  }

  setMasterVolume(v: number) {
    this.masterVolume = Math.max(0, Math.min(1, v))
    this.applyMaster()
  }

  setMusicVolume(v: number) {
    this.musicVolume = Math.max(0, Math.min(1, v))
    if (this.ready) this.music.setVolume(MUSIC_BASE * this.musicVolume)
  }

  /** the Sound Effects volume (0..1) */
  setEffectsVolume(v: number) {
    this.effectsVolume = Math.max(0, Math.min(1, v))
    if (this.ready) this.sfx.gain.value = this.effectsVolume
  }

  /** ad break: mute everything; restore afterwards */
  setMuted(muted: boolean) {
    this.muted = muted
    this.applyMaster()
    this.syncBgm()
  }

  setDisabled(disabled: boolean) {
    this.disabled = disabled
    this.syncBgm()
  }

  private applyMaster() {
    if (this.ready) this.listener.setMasterVolume(this.muted ? 0 : this.masterVolume)
  }

  playSound(group: SoundGroup) {
    if (this.muted) return
    this.index = (this.index + 1) & 3
    const set = this.soundSet[this.groups.indexOf(group)]
    const sound = set?.[this.index % (set.length || 1)]
    if (!sound || sound.isPlaying) return
    // a little different each time (building fast no longer sounds like one sample over and over)
    sound.detune = (Math.random() - 0.5) * 220
    sound.play()
  }

  /**
   * A footstep on this kind of ground (STEP_KINDS index; underfoot.ts): never the same variant twice
   * running, a little different in pitch and strength each time. `loud` and `rate` for a landing
   * (louder, lower). Each step is its own short-lived source: none is skipped for a busy one, and the
   * pitch is set before it starts (a three.js Audio's detune glides in over its first 30 ms).
   */
  playStep(kind: number, loud = 1, rate = 1) {
    if (this.muted || !this.ready) return
    this.startStep(kind, STEP_VOLUME * loud * (0.9 + Math.random() * 0.2), rate)
  }

  /** another player's footstep at (x, y, z) (their feet): quieter with distance, unheard past STEP_HEARING */
  playStepAt(kind: number, x: number, y: number, z: number) {
    if (this.muted || !this.ready || !this.playing || this.stepsSounding >= STEPS_AT_ONCE) return
    this.camera.getWorldPosition(earPos)
    const d = Math.hypot(x - earPos.x, y - earPos.y, z - earPos.z)
    if (d > STEP_HEARING) return
    const near = 1 - d / STEP_HEARING
    this.startStep(kind, STEP_VOLUME * near * near * (0.9 + Math.random() * 0.2), 1, true)
  }

  private startStep(kind: number, volume: number, rate: number, others = false) {
    const set = this.stepBuffers[kind]
    if (!set?.length || volume <= 0.001) return false
    let v = Math.floor(Math.random() * set.length)
    if (v === this.lastStep && set.length > 1) v = (v + 1 + Math.floor(Math.random() * (set.length - 1))) % set.length
    this.lastStep = v
    const ctx = this.listener.context
    const source = ctx.createBufferSource()
    source.buffer = set[v]
    // about a semitone either way
    source.playbackRate.value = rate * (0.95 + Math.random() * 0.1)
    const gain = ctx.createGain()
    gain.gain.value = volume
    source.connect(gain)
    gain.connect(this.sfx)
    source.onended = () => {
      gain.disconnect()
      if (others) this.stepsSounding--
    }
    source.start()
    if (others) this.stepsSounding++
    return true
  }

  /** a tick while digging at a block */
  /** a block broken: its breaking sound (the placing one until that is made) */
  playBreak(group: SoundGroup) {
    if (this.muted) return
    const g = this.groups.indexOf(group)
    if (!this.breakSet[g]?.length) return this.playSound(group)
    this.index = (this.index + 1) & 3
    const set = this.breakSet[g]
    const sound = set[this.index % set.length]
    if (sound.isPlaying) return
    sound.detune = (Math.random() - 0.5) * 160
    sound.play()
  }

  playDig(group: SoundGroup) {
    if (this.muted) return
    this.digIndex = (this.digIndex + 1) & 3
    const set = this.digSet[this.groups.indexOf(group)]
    const sound = set?.[this.digIndex % (set.length || 1)]
    if (!sound || sound.isPlaying) return
    // the detune applies when it starts (setDetune needs a playing source)
    sound.detune = (Math.random() - 0.5) * 300
    sound.play()
  }

  /**
   * A creature's sound at (x, y, z): quieter with distance (silent beyond MOB_HEARING), a little
   * different each time; hurt ones higher, a boomer's fuse hisses.
   */
  playMobSound(type: number, kind: 'idle' | 'hurt' | 'fuse', x: number, y: number, z: number) {
    if (this.muted || !this.playing) return
    const name: EffectName | undefined = kind === 'fuse' ? 'hiss' : type === 8 && kind === 'hurt' ? 'growl' : MOB_SOUND[type]
    if (!name) return
    this.camera.getWorldPosition(earPos)
    const d = Math.hypot(x - earPos.x, y - earPos.y, z - earPos.z)
    if (d > MOB_HEARING) return
    const sound = this.effects[name]?.find(a => !a.isPlaying)
    if (!sound) return
    const near = 1 - d / MOB_HEARING
    sound.setVolume(EFFECT_VOLUME[name] * near * near * (kind === 'hurt' ? 1.2 : 1))
    sound.detune = (kind === 'hurt' ? 350 : 0) + (Math.random() - 0.5) * 240
    sound.play()
  }

  /**
   * a short effect from a place in the world: fainter with distance, unheard past `hearing` blocks, a
   * little higher or lower each time (its own volume each play: only for effects played this way)
   */
  playEffectAt(name: EffectName, x: number, y: number, z: number, hearing: number) {
    if (this.muted || !this.playing) return
    this.camera.getWorldPosition(earPos)
    const d = Math.hypot(x - earPos.x, y - earPos.y, z - earPos.z)
    if (d > hearing) return
    const sound = this.effects[name]?.find(a => !a.isPlaying)
    if (!sound) return
    const near = 1 - d / hearing
    sound.setVolume(EFFECT_VOLUME[name] * near * near)
    sound.detune = (Math.random() - 0.5) * 300
    sound.play()
  }

  /** play a short effect; detune in cents (experience orbs chime at random pitches) */
  playEffect(name: EffectName, detune = 0) {
    if (this.muted) return
    const list = this.effects[name]
    const sound = list?.find(a => !a.isPlaying)
    if (!sound) return
    sound.detune = detune
    sound.play()
  }
}
