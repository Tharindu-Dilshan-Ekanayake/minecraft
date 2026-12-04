import * as THREE from 'three'
import { RemoteAvatar, type AvatarPose } from '../bloxity/avatar'
import { boxity } from '../bloxity'
import { quality } from '../bloxity/quality'
import { ACT_SNEAK, EYE_HEIGHT as SHARED_EYE, SNEAK_EYE_HEIGHT } from '../../../server/src/sim/constants.ts'
import NameTags from './nameTags'
import { addHeldLight, heldGlow } from '../voxel/heldLight'
import { Track, type Pose } from './interp'
import { frameNow } from '../utils'

// Rendering for other players.
//  - Everybody: 2 instanced meshes (body + head) = 2 draw calls, always.
//  - The nearest N players (N from the quality preset) get a fully dressed
//    Boxity avatar instead; the box instance is hidden for them.
// Each player also owns a lightweight Group (no draw call) at their feet that
// carries the rig and chat bubbles.
const MAX_PLAYERS = 25
const BODY_HEIGHT = 1.35
const HEAD_SIZE = 0.45
const EYE_HEIGHT = SHARED_EYE
/** a sneaking player's eye is this much lower: their feet stay on the ground */
const SNEAK_DROP = SHARED_EYE - SNEAK_EYE_HEIGHT
// re-evaluate who gets a dressed avatar this often
const LOD_INTERVAL = 1000
/** name tags: within this distance (blocks; they fade out before it, nameTags.ts) */
const NAME_FAR = 48
/** dressed players further than this (blocks) keep their last pose (walking legs are too small to see) */
const ANIMATE_FAR = 40
/** the tag floats this far above the eye (over the head) */
const NAME_UP = 0.48

// shared, module-level resources
const bodyGeometry = new THREE.BoxGeometry(0.6, BODY_HEIGHT, 0.3)
const headGeometry = new THREE.BoxGeometry(HEAD_SIZE, HEAD_SIZE, HEAD_SIZE)
const bodyMaterial = new THREE.MeshLambertMaterial({ color: 0x2f6fd6 })
const headMaterial = new THREE.MeshLambertMaterial({ color: 0xe0b48a })

// scratch objects reused every frame (no allocation in the render loop)
const dummy = new THREE.Object3D()
const hidden = new THREE.Matrix4().makeScale(0, 0, 0)
const ndc = new THREE.Vector3()
/** where a player is drawn this frame (reused) */
const drawn: Pose = { x: 0, y: 0, z: 0, ry: 0 }

export type PlayerSnapshot = {
  x: number
  y: number
  z: number
  ry: number
  playerId?: string
  username?: string
  displayName?: string
  equipped?: string
  proportions?: string
  emote?: string
  emoteAt?: number
  rx?: number
  held?: string
  off?: string
  act?: number
  swing?: number
}

type Tracked = {
  x: number
  y: number
  z: number
  ry: number
  /** the server's snapshots: drawn a little in the past, evenly between two (network/interp.ts) */
  track: Track
  seen: number
  root: THREE.Group
  avatar: RemoteAvatar | null
  dist: number
  equipped: string
  proportions: string
  emote: string
  emoteAt: number
  playerId: string
  moving: boolean
  /** the name over the head: its cell in the name tag atlas (-1 none), the name drawn there */
  cell: number
  name: string
  /** what the dressed avatar shows (walk, look, actions, held items); filled every frame */
  pose: AvatarPose
  /** how bright what they hold glows (a torch, a lantern...: heldLight.ts; 0 none) */
  glow: number
}

const parseJson = (s: string | undefined): Record<string, never> => {
  if (!s) return {}
  try {
    return JSON.parse(s)
  } catch {
    return {}
  }
}

export default class RemotePlayers {
  constructor(scene: THREE.Scene, camera: THREE.Camera) {
    this.scene = scene
    this.camera = camera
    this.body = new THREE.InstancedMesh(bodyGeometry, bodyMaterial, MAX_PLAYERS)
    this.head = new THREE.InstancedMesh(headGeometry, headMaterial, MAX_PLAYERS)
    this.body.count = 0
    this.head.count = 0
    // instances move around the whole world, skip per-mesh frustum culling
    this.body.frustumCulled = false
    this.head.frustumCulled = false
    // the instances are placed: the meshes stay at the origin (no matrix work per frame)
    this.body.matrixAutoUpdate = this.head.matrixAutoUpdate = false
    scene.add(this.body, this.head)
    this.tags = new NameTags(scene)
  }

  /** every player's name over their head: one draw call */
  tags: NameTags

  scene: THREE.Scene
  camera: THREE.Camera
  body: THREE.InstancedMesh
  head: THREE.InstancedMesh
  tracked = new Map<string, Tracked>()
  frame = 0
  index = 0
  alpha = 0
  delta = 0
  selfId = ''
  now = 0
  lastLod = 0
  // sorted scratch list for LOD selection (reused)
  private byDistance: Tracked[] = []

  /**
   * Smoothly move every remote player toward its latest server position.
   * `players` is the Colyseus MapSchema (anything with forEach works).
   */
  update(
    players: { forEach(cb: (p: PlayerSnapshot, id: string) => void): void },
    selfId: string,
    delta: number
  ) {
    this.frame++
    this.index = 0
    this.selfId = selfId
    this.now = frameNow()
    this.delta = delta
    // frame-rate independent smoothing
    this.alpha = 1 - Math.exp(-delta * 12)
    this.tags.begin()
    players.forEach(this.updateOne)
    this.tags.end()

    // forget players that left
    if (this.tracked.size > this.index) {
      for (const [id, s] of this.tracked) {
        if (s.seen !== this.frame) this.remove(id, s)
      }
    }

    if (this.now - this.lastLod > LOD_INTERVAL) {
      this.lastLod = this.now
      this.chooseDressed()
    }

    this.body.count = this.index
    this.head.count = this.index
    this.body.instanceMatrix.needsUpdate = true
    this.head.instanceMatrix.needsUpdate = true
  }

  /** other players near holding a light light the ground round them (heldLight.ts; as many as it takes) */
  addHeldLights() {
    this.tracked.forEach(this.addHeldLightOf)
  }

  private addHeldLightOf = (s: Tracked) => {
    if (s.glow && s.seen === this.frame && s.dist < 40 * 40) addHeldLight(s.x, s.y - 0.45, s.z, s.glow, s.x * 0.37 + s.z)
  }

  // class-field arrow so forEach doesn't allocate a closure each frame
  updateOne = (p: PlayerSnapshot, id: string) => {
    if (id === this.selfId || this.index >= MAX_PLAYERS) return

    let s = this.tracked.get(id)
    if (!s) {
      const root = new THREE.Group()
      this.scene.add(root)
      s = {
        x: p.x, y: p.y, z: p.z, ry: p.ry, track: new Track(this.now, p.x, p.y, p.z, p.ry), seen: 0, root, avatar: null, dist: Infinity,
        equipped: '', proportions: '', emote: '', emoteAt: 0, playerId: p.playerId || id, moving: false,
        cell: -1, name: '', glow: 0,
        pose: { speed: 0, pitch: 0, act: 0, swing: 0, crouch: 0, held: '', off: '' }
      }
      this.tracked.set(id, s)
    }
    s.seen = this.frame
    s.playerId = p.playerId || id
    s.glow = Math.max(heldGlow(p.held), heldGlow(p.off))

    const a = this.alpha
    // a new snapshot from the server; then the place to draw, evenly between two snapshots
    if (s.track.changed(p.x, p.y, p.z, p.ry)) s.track.push(this.now, p.x, p.y, p.z, p.ry)
    s.track.sample(this.now, drawn)
    const dx = p.x - drawn.x
    const dy = p.y - drawn.y
    const dz = p.z - drawn.z
    s.moving = dx * dx + dy * dy + dz * dz > 0.0004
    // walking speed (blocks / s, eased) from how far it is drawn moving, and the sneak (eased like the eye's own drop)
    const pose = s.pose
    const run = this.delta > 0 ? Math.hypot(drawn.x - s.x, drawn.z - s.z) / this.delta : 0
    pose.speed += (Math.min(8, run) - pose.speed) * a
    pose.crouch += ((p.act ?? 0) & ACT_SNEAK ? 1 - pose.crouch : -pose.crouch) * a
    const lift = pose.crouch * SNEAK_DROP
    s.x = drawn.x
    s.y = drawn.y
    s.z = drawn.z
    s.ry = drawn.ry

    // squared distance to the local camera (for LOD)
    const cx = this.camera.position.x - s.x
    const cy = this.camera.position.y - s.y
    const cz = this.camera.position.z - s.z
    s.dist = cx * cx + cy * cy + cz * cz

    // feet-anchored root carries the rig and the chat bubbles
    s.root.position.set(s.x, s.y - EYE_HEIGHT + lift, s.z)
    s.root.rotation.y = s.ry
    // a dressed avatar out of view is not drawn (its skeleton is not worked out either)
    ndc.set(s.x, s.y - 0.8, s.z).project(this.camera)
    s.root.visible = s.dist < 9 || (ndc.z < 1 && ndc.x > -1.3 && ndc.x < 1.3 && ndc.y > -1.4 && ndc.y < 1.4)
    this.nameTag(s, p)

    // look / emote replication (ids only)
    if (s.avatar) {
      if (p.equipped !== s.equipped || p.proportions !== s.proportions) {
        s.equipped = p.equipped || ''
        s.proportions = p.proportions || ''
        s.avatar.setLook(parseJson(s.equipped), parseJson(s.proportions))
      }
      const emote = p.emote || ''
      const emoteAt = p.emoteAt || 0
      if (emote !== s.emote || emoteAt !== s.emoteAt) {
        s.emote = emote
        s.emoteAt = emoteAt
        if (emote) s.avatar.playEmote(emote, this.now)
        else s.avatar.stopEmote()
      }
      s.avatar.update(this.now, s.moving)
      if (s.root.visible && s.dist < ANIMATE_FAR * ANIMATE_FAR) {
        // the head's tilt arrives 10 times a second like the position: eased, not jumping between them
        pose.pitch += ((p.rx ?? 0) - pose.pitch) * a
        pose.act = p.act ?? 0
        pose.swing = p.swing ?? 0
        pose.held = p.held ?? ''
        pose.off = p.off ?? ''
        s.avatar.animate(this.delta, this.now, pose)
      }
    }

    // positions are the remote camera (eye); build the body below it
    if (s.avatar && s.avatar.model) {
      // dressed: hide the box instance
      this.body.setMatrixAt(this.index, hidden)
      this.head.setMatrixAt(this.index, hidden)
    } else {
      dummy.rotation.set(0, s.ry, 0)
      dummy.position.set(s.x, s.y + lift - HEAD_SIZE - BODY_HEIGHT / 2, s.z)
      dummy.updateMatrix()
      this.body.setMatrixAt(this.index, dummy.matrix)

      dummy.position.set(s.x, s.y - HEAD_SIZE / 2, s.z)
      dummy.updateMatrix()
      this.head.setMatrixAt(this.index, dummy.matrix)
    }

    this.index++
  }

  /** the name over a player's head (the GPU places, sizes and fades it) */
  private nameTag(s: Tracked, p: PlayerSnapshot) {
    const name = p.displayName || p.username || ''
    if (name !== s.name) {
      s.name = name
      if (!name) {
        this.tags.release(s.cell)
        s.cell = -1
      } else if (s.cell < 0) s.cell = this.tags.take(name)
      else this.tags.rename(s.cell, name)
    }
    if (s.cell >= 0 && s.dist < NAME_FAR * NAME_FAR) this.tags.add(s.cell, s.x, s.y + NAME_UP, s.z)
  }

  /** Nearest N players within the preset's distance get a dressed avatar. */
  private chooseDressed() {
    const preset = quality.get()
    const dressed = quality.dressedNow(this.now)
    const maxDist = preset.avatarDistance * preset.avatarDistance
    // building a rig is the costly part: at most one new avatar per second
    let built = 0
    const list = this.byDistance
    list.length = 0
    for (const s of this.tracked.values()) list.push(s)
    list.sort((a, b) => a.dist - b.dist)
    for (let i = 0; i < list.length; i++) {
      const s = list[i]
      const want = i < dressed && s.dist <= maxDist * 1.2
      if (want && !s.avatar && built < 1) {
        built++
        s.avatar = new RemoteAvatar(s.root)
        s.equipped = ''
        s.proportions = ''
        s.emote = ''
      } else if (!want && s.avatar && (dressed === 0 || i >= dressed + 1 || s.dist > maxDist * 1.5)) {
        // hysteresis: only undress when clearly out of range (a preset without avatars undresses everyone)
        s.avatar.dispose()
        s.avatar = null
      }
    }
  }

  /** Chat: bubble above the sender's head (keyed by Boxity account id). */
  showChat(m: LegionChatMessage) {
    const wanted = `legion_${m.userId}`
    for (const s of this.tracked.values()) {
      if (s.playerId === wanted || s.playerId === m.userId) {
        boxity.attachBubble(THREE, s.root, m)
        return
      }
    }
  }

  /** a world chat line over the speaker's head (session id; Boxity draws the bubble) */
  showLine(sessionId: string, name: string, text: string) {
    const s = this.tracked.get(sessionId)
    if (!s) return
    boxity.attachBubble(THREE, s.root, { userId: '', username: name, text, isGif: false, at: Date.now(), isLocalPlayer: false })
  }

  private remove(id: string, s: Tracked) {
    s.avatar?.dispose()
    this.tags.release(s.cell)
    this.scene.remove(s.root)
    this.tracked.delete(id)
  }

  clear() {
    for (const [id, s] of this.tracked) this.remove(id, s)
    this.body.count = 0
    this.head.count = 0
    this.tags.begin()
    this.tags.end()
  }

  dispose() {
    this.clear()
    this.body.parent?.remove(this.body)
    this.head.parent?.remove(this.head)
    this.body.dispose()
    this.head.dispose()
    this.tags.dispose()
  }
}
