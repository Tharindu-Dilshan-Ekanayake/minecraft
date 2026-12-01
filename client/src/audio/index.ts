import * as THREE from 'three'
import hal3 from './musics/hal3.ogg'
import type { SoundGroup } from '../../../server/src/sim/blocks.ts'

import grass1 from './blocks/grass1.ogg'
import grass2 from './blocks/grass2.ogg'
import grass3 from './blocks/grass3.ogg'
import grass4 from './blocks/grass4.ogg'

import sand1 from './blocks/sand1.ogg'
import sand2 from './blocks/sand2.ogg'
import sand3 from './blocks/sand3.ogg'
import sand4 from './blocks/sand4.ogg'

import stone1 from './blocks/stone1.ogg'
import stone2 from './blocks/stone2.ogg'
import stone3 from './blocks/stone3.ogg'
import stone4 from './blocks/stone4.ogg'

import dirt1 from './blocks/dirt1.ogg'
import dirt2 from './blocks/dirt2.ogg'
import dirt3 from './blocks/dirt3.ogg'
import dirt4 from './blocks/dirt4.ogg'

import tree1 from './blocks/tree1.ogg'
import tree2 from './blocks/tree2.ogg'
import tree3 from './blocks/tree3.ogg'
import tree4 from './blocks/tree4.ogg'

import leaf1 from './blocks/leaf1.ogg'
import leaf2 from './blocks/leaf2.ogg'
import leaf3 from './blocks/leaf3.ogg'
import leaf4 from './blocks/leaf4.ogg'
import { isMobile } from '../utils'

const BGM_BASE = 0.1

export default class Audio {
  constructor(camera: THREE.PerspectiveCamera) {
    if (isMobile) return

    const listener = new THREE.AudioListener()
    const audioLoader = new THREE.AudioLoader()
    camera.add(listener)
    this.listener = listener

    // load bgm
    const bgm = new THREE.Audio(listener)
    bgm.autoplay = false
    this.bgm = bgm
    audioLoader.load(hal3, buffer => {
      bgm.setBuffer(buffer)
      bgm.setVolume(BGM_BASE * this.musicVolume)
      bgm.setLoop(true)
      if (bgm.isPlaying) {
        bgm.pause()
        bgm.play()
      }
    })

    // play / pause bgm (audio is only unlocked by the pointer-lock click)
    document.addEventListener('pointerlockchange', () => this.syncBgm())

    // load sound effect
    for (const types of this.sourceSet) {
      const audios: THREE.Audio[] = []
      for (const type of types) {
        audioLoader.load(type, buffer => {
          const audio = new THREE.Audio(listener!)
          audio.setBuffer(buffer)
          audio.setVolume(0.15)
          audios.push(audio)
        })
      }
      this.soundSet.push(audios)
    }
  }

  listener: THREE.AudioListener | null = null
  bgm: THREE.Audio | null = null

  /** music slider in the game's own settings (0 = off) */
  disabled = false
  /** Boxity master_volume / music_volume (0..1) */
  masterVolume = 0.8
  musicVolume = 0.8
  /** true during Boxity ad breaks: everything muted */
  muted = false

  // one sound set per block sound group (see server/src/sim/blocks.ts)
  groups: SoundGroup[] = ['grass', 'sand', 'wood', 'leaf', 'dirt', 'stone', 'glass']
  sourceSet = [
    [grass1, grass2, grass3, grass4],
    [sand1, sand2, sand3, sand4],
    [tree1, tree2, tree3, tree4],
    [leaf1, leaf2, leaf3, leaf4],
    [dirt1, dirt2, dirt3, dirt4],
    [stone1, stone2, stone3, stone4],
    [stone1, stone2, stone3, stone4]
  ]

  soundSet: THREE.Audio[][] = []

  index = 0

  private syncBgm() {
    const bgm = this.bgm
    if (!bgm) return
    const wantPlaying = !!document.pointerLockElement && !this.disabled && !this.muted
    if (wantPlaying && !bgm.isPlaying && bgm.buffer) bgm.play()
    else if (!wantPlaying && bgm.isPlaying) bgm.pause()
  }

  setMasterVolume(v: number) {
    this.masterVolume = Math.max(0, Math.min(1, v))
    this.applyMaster()
  }

  setMusicVolume(v: number) {
    this.musicVolume = Math.max(0, Math.min(1, v))
    this.bgm?.setVolume(BGM_BASE * this.musicVolume)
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
    this.listener?.setMasterVolume(this.muted ? 0 : this.masterVolume)
  }

  playSound(group: SoundGroup) {
    if (this.disabled || this.muted || isMobile) return
    this.index = (this.index + 1) & 3
    const set = this.soundSet[this.groups.indexOf(group)]
    const sound = set?.[this.index]
    if (sound && !sound.isPlaying) sound.play()
  }
}
