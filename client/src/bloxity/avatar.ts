/**
 * Boxity avatars for other players.
 *
 * Preferred path: the platform character kit (Legion.SDK.character.dress)
 * draws the whole look on a cloned player.glb rig. Fallback (kit off, old
 * SDK, custom character): the manual path below draws skin texture (with
 * pants/shirt/face/makeup), the six body parts, proportions, hat, back and
 * every accessory slot from getAccessorySlots(), or the player's own
 * uploaded character GLB.
 *
 * Also plays Boxity emotes (degree deltas over the bind pose) on the rig.
 *
 * Performance: player.glb is loaded once and cloned per player; OBJ meshes
 * and textures are cached by URL; no allocation in per-frame code.
 */
import * as THREE from 'three'
import { GLTFLoader, GLTF } from 'three/examples/jsm/loaders/GLTFLoader'
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader'
import * as SkeletonUtilsModule from 'three/examples/jsm/utils/SkeletonUtils'

// the r137 typings declare a namespace, the runtime exports `clone` directly
const skeletonClone = (SkeletonUtilsModule as unknown as { clone(o: THREE.Object3D): THREE.Object3D }).clone
import { avatarCdn } from './env'

const sdk = () => window.Legion?.SDK ?? null

/** player.glb is a 6.4-unit rig with feet at y 0; the game's player is 1.8 */
export const RIG_SCALE = 1.8 / 6.4
/** yaw offset if player.glb faces -Z in model space (0 = faces +Z) */
const MODEL_YAW_OFFSET = 0

export const isEquippedId = (id: unknown): id is string =>
  typeof id === 'string' && id !== '' && id !== '-1' && id !== 'undefined'

// ---------------------------------------------------------------- caches

const gltfLoader = new GLTFLoader()
const objLoader = new OBJLoader()
const textureLoader = new THREE.TextureLoader()

let basePromise: Promise<GLTF> | null = null
/** rest transform inverses of every player.glb bone, captured once before any animation */
let baseRestInverse: Record<string, THREE.Matrix4> = {}
let baseBindPos: Map<string, THREE.Vector3> = new Map()

const loadBase = () => {
  if (!basePromise) {
    basePromise = gltfLoader.loadAsync(`${avatarCdn()}/player.glb`).then(gltf => {
      const model = gltf.scene
      model.updateMatrixWorld(true)
      const modelInverse = model.matrixWorld.clone().invert()
      baseRestInverse = {}
      model.traverse(c => {
        if ((c as THREE.Bone).isBone) {
          baseRestInverse[c.name] = modelInverse.clone().multiply(c.matrixWorld).invert()
        }
        const sm = c as THREE.SkinnedMesh
        if (sm.isSkinnedMesh && sm.skeleton && baseBindPos.size === 0) {
          sm.skeleton.bones.forEach((b, i) => {
            const p = new THREE.Vector3()
            p.setFromMatrixPosition(sm.skeleton.boneInverses[i].clone().invert())
            baseBindPos.set(b.name, p)
          })
        }
      })
      return gltf
    })
    basePromise.catch(() => {
      basePromise = null
    })
  }
  return basePromise
}

const MAX_CACHE = 64
const objCache = new Map<string, Promise<THREE.Group>>()
const texCache = new Map<string, THREE.Texture>()
const glbCache = new Map<string, Promise<GLTF>>()

const lru = <V>(map: Map<string, V>, key: string, make: () => V): V => {
  const hit = map.get(key)
  if (hit) {
    map.delete(key)
    map.set(key, hit)
    return hit
  }
  const v = make()
  map.set(key, v)
  if (map.size > MAX_CACHE) {
    const oldest = map.keys().next().value as string
    const old = map.get(oldest)
    map.delete(oldest)
    if (old instanceof THREE.Texture) old.dispose()
  }
  return v
}

const loadObj = (url: string) =>
  lru(objCache, url, () => {
    const p = objLoader.loadAsync(url)
    p.catch(() => objCache.delete(url))
    return p
  })

const loadTexture = (url: string) =>
  lru(texCache, url, () => {
    const t = textureLoader.load(url)
    t.magFilter = THREE.NearestFilter
    t.minFilter = THREE.NearestFilter
    return t
  })

const loadGlb = (url: string) =>
  lru(glbCache, url, () => {
    const p = gltfLoader.loadAsync(url)
    p.catch(() => glbCache.delete(url))
    return p
  })

// ---------------------------------------------------------------- emotes

export type EmoteClip = LegionEmoteClip

const emoteClips = new Map<string, EmoteClip>()
let emotesLoaded = false

/** Fetch {apiUrl}/v1/avatar/emotes once at startup. */
export const loadEmotes = async (apiUrl: string) => {
  if (emotesLoaded) return
  emotesLoaded = true
  try {
    const res = await fetch(`${apiUrl}/v1/avatar/emotes`)
    if (!res.ok) return
    const data = await res.json()
    const list: LegionEmote[] = Array.isArray(data) ? data : data?.emotes ?? []
    for (const e of list) {
      if (e && typeof e.id === 'string' && e.clip && e.clip.tracks) emoteClips.set(e.id, e.clip)
    }
  } catch (e) {
    console.warn('[bloxity] emotes unavailable', e)
  }
}

export const getEmoteClip = (id: string) => emoteClips.get(id) ?? null

const BLEND_IN = 0.1
const _eul = new THREE.Euler(0, 0, 0, 'XYZ')
const _q = new THREE.Quaternion()
const _q2 = new THREE.Quaternion()
const DEG = Math.PI / 180

/** Plays one emote clip on a set of bones; unknown bones are ignored. */
class EmotePlayer {
  clip: EmoteClip | null = null
  startedAt = 0
  private bones: Map<string, THREE.Bone>
  private bind: Map<string, THREE.Quaternion>

  constructor(bones: Map<string, THREE.Bone>, bind: Map<string, THREE.Quaternion>) {
    this.bones = bones
    this.bind = bind
  }

  play(clip: EmoteClip | null, now: number) {
    this.clip = clip
    this.startedAt = now
  }

  stop() {
    if (!this.clip) return
    this.clip = null
    for (const [name, bone] of this.bones) {
      const b = this.bind.get(name)
      if (b) bone.quaternion.copy(b)
    }
  }

  update(now: number) {
    const clip = this.clip
    if (!clip) return
    const elapsed = (now - this.startedAt) / 1000
    const len = clip.len > 0 ? clip.len : 1
    let t = elapsed
    if (clip.loop) t = elapsed % len
    else if (t > len) t = len
    const blend = Math.min(1, elapsed / BLEND_IN)

    for (const name in clip.tracks) {
      const bone = this.bones.get(name)
      const bind = this.bind.get(name)
      if (!bone || !bind) continue
      const keys = clip.tracks[name]
      if (!keys || keys.length === 0) continue

      let x: number, y: number, z: number
      if (t <= keys[0][0]) {
        x = keys[0][1]
        y = keys[0][2]
        z = keys[0][3]
      } else if (t >= keys[keys.length - 1][0]) {
        const k = keys[keys.length - 1]
        x = k[1]
        y = k[2]
        z = k[3]
      } else {
        let i = 0
        while (i < keys.length - 2 && keys[i + 1][0] <= t) i++
        const k0 = keys[i]
        const k1 = keys[i + 1]
        const span = k1[0] - k0[0]
        let s = span > 0 ? (t - k0[0]) / span : 1
        s = s * s * (3 - 2 * s)
        x = k0[1] + (k1[1] - k0[1]) * s
        y = k0[2] + (k1[2] - k0[2]) * s
        z = k0[3] + (k1[3] - k0[3]) * s
      }
      _eul.set(x * DEG, y * DEG, z * DEG)
      _q.setFromEuler(_eul)
      _q2.copy(bind).multiply(_q)
      if (blend < 1) bone.quaternion.slerp(_q2, blend)
      else bone.quaternion.copy(_q2)
    }
  }
}

// ---------------------------------------------------------------- rig

type Look = { equipped: LegionEquipped; proportions: Partial<LegionProportions> }

type AccessoryEntry = {
  object: THREE.Object3D
  bone: string
  side: 1 | -1
  mirrored: boolean
  local: THREE.Matrix4
  followOnly: boolean
  type: string
  origin: [number, number, number]
  torso: boolean
  widen: number
}

const _m = new THREE.Matrix4()
const _p = new THREE.Vector3()
const _wq = new THREE.Quaternion()
const _one = new THREE.Vector3(1, 1, 1)
const _dx = new THREE.Vector3()
const PART_MESH_NAMES: Record<string, string> = {
  head: 'default_head',
  arm_L: 'default_arm_L',
  arm_R: 'default_arm_R',
  leg_L: 'default_leg_L',
  leg_R: 'default_leg_R',
  torso: 'default_torso'
}
const PART_SLOT: Record<string, { dir: string; suffix: string; field: string }> = {
  head: { dir: 'head', suffix: '', field: 'headId' },
  arm_L: { dir: 'arms', suffix: '_L', field: 'armLId' },
  arm_R: { dir: 'arms', suffix: '_R', field: 'armRId' },
  leg_L: { dir: 'legs', suffix: '_L', field: 'legLId' },
  leg_R: { dir: 'legs', suffix: '_R', field: 'legRId' },
  torso: { dir: 'torso', suffix: '', field: 'torsoId' }
}
const ABOVE_SPINE = new Set([
  'Spine2', 'ArmL_Offset', 'ArmL1', 'ArmL2', 'ArmR_Offset', 'ArmR1', 'ArmR2', 'Neck_Offset', 'Neck1'
])
const CS = 0.8

/**
 * One other player's visible avatar. `root` is positioned by RemotePlayers
 * (feet position + yaw); the rig lives in a scaled child group.
 */
export class RemoteAvatar {
  root: THREE.Group
  model: THREE.Group | null = null
  private holder = new THREE.Group()
  private disposed = false
  private revision = 0
  private look: Look | null = null
  private handle: LegionDressHandle | null = null
  private manual = false
  private customCharacterId: string | null = null
  private bones = new Map<string, THREE.Bone>()
  private bind = new Map<string, THREE.Quaternion>()
  private boneRest = new Map<string, { p: THREE.Vector3; q: THREE.Quaternion; s: THREE.Vector3 }>()
  private emote: EmotePlayer | null = null
  private skeleton: THREE.Skeleton | null = null
  private partMeshes: Record<string, THREE.SkinnedMesh> = {}
  private origGeos: Record<string, THREE.BufferGeometry> = {}
  private materials: THREE.Material[] = []
  private hat: THREE.Object3D | null = null
  private back: THREE.Object3D | null = null
  private accessories: Record<string, AccessoryEntry[] | null> = {}
  private current: LegionEquipped = {}
  private props: Partial<LegionProportions> = {}
  private neckOffsetBindY = 0
  private character: LegionCharacter | null = null
  /** set while an emote is playing so the owner can stop it on movement */
  emoteId = ''

  constructor(root: THREE.Group) {
    this.root = root
    this.holder.scale.setScalar(RIG_SCALE)
    this.holder.rotation.y = MODEL_YAW_OFFSET
    root.add(this.holder)
  }

  /** Apply a (possibly new) look. Safe to call often; no-op when unchanged. */
  setLook(equipped: LegionEquipped, proportions: Partial<LegionProportions>) {
    const next: Look = { equipped: { ...equipped }, proportions: { ...proportions } }
    const same =
      this.look &&
      JSON.stringify(this.look.equipped) === JSON.stringify(next.equipped) &&
      JSON.stringify(this.look.proportions) === JSON.stringify(next.proportions)
    this.look = next
    if (same) return
    void this.apply(next, ++this.revision)
  }

  private async apply(look: Look, rev: number) {
    const s = sdk()
    if (!s || this.disposed) return
    const characterId = look.equipped.characterId
    const custom = isEquippedId(characterId) ? characterId : null

    // custom character: its own GLB instead of player.glb
    if (custom !== this.customCharacterId || !this.model) {
      await this.buildRig(custom, rev)
      if (rev !== this.revision || this.disposed || !this.model) return
    }

    if (!custom) {
      const key = this.outfitKey(look)
      if (key && s.character?.canDress(key)) {
        if (this.manual) this.clearManual()
        this.manual = false
        if (this.handle) {
          await this.handle.update(key)
        } else {
          const handle = await s.character.dress({
            THREE,
            GLTFLoader,
            root: this.model,
            outfitKey: key
          })
          if (rev !== this.revision || this.disposed) {
            handle?.dispose()
            return
          }
          this.handle = handle
        }
        if (this.handle) return
      }
    }

    // manual path
    if (this.handle) {
      this.handle.dispose()
      this.handle = null
    }
    this.manual = true
    this.props = look.proportions
    this.applyEquipped(look.equipped, rev)
  }

  private outfitKey(look: Look) {
    const s = sdk()
    if (!s?.avatar.getOutfitKeyFor) return ''
    try {
      return s.avatar.getOutfitKeyFor({ ...look.equipped, proportions: look.proportions } as unknown as LegionEquipped) || ''
    } catch {
      return ''
    }
  }

  private async buildRig(customId: string | null, rev: number) {
    const s = sdk()
    this.teardownRig()
    let scene: THREE.Group | null = null
    this.character = null

    if (customId && s) {
      try {
        const ch = await s.avatar.getCharacterFor({ characterId: customId })
        if (ch?.glbUrl) {
          const gltf = await loadGlb(ch.glbUrl)
          scene = skeletonClone(gltf.scene) as THREE.Group
          this.character = ch
        }
      } catch (e) {
        console.warn('[bloxity] custom character failed, using regular avatar', e)
      }
    }
    if (!scene) {
      try {
        const base = await loadBase()
        scene = skeletonClone(base.scene) as THREE.Group
        customId = null
      } catch (e) {
        console.warn('[bloxity] player.glb failed to load', e)
        return
      }
    }
    if (rev !== this.revision || this.disposed) return

    this.customCharacterId = customId
    this.model = scene
    this.holder.add(scene)

    scene.traverse(c => {
      const b = c as THREE.Bone
      if (b.isBone) {
        this.bones.set(b.name, b)
        this.bind.set(b.name, b.quaternion.clone())
        this.boneRest.set(b.name, { p: b.position.clone(), q: b.quaternion.clone(), s: b.scale.clone() })
        if (b.name === 'Neck_Offset') this.neckOffsetBindY = b.position.y
      }
      const sm = c as THREE.SkinnedMesh
      if (sm.isSkinnedMesh) {
        sm.frustumCulled = false
        if (!this.skeleton) this.skeleton = sm.skeleton
        const mat = new THREE.MeshLambertMaterial({ color: 0xffffff })
        sm.material = mat
        this.materials.push(mat)
        for (const slot in PART_MESH_NAMES) {
          if (sm.name.toLowerCase() === PART_MESH_NAMES[slot].toLowerCase()) {
            this.partMeshes[slot] = sm
            this.origGeos[slot] = sm.geometry
          }
        }
      }
    })
    if (this.skeleton && !this.character) this.patchSkeleton(this.skeleton)
    this.emote = new EmotePlayer(this.bones, this.bind)
    // the custom character gets its own texture, nothing else
    if (this.character?.textureUrl) {
      const tex = loadTexture(this.character.textureUrl)
      tex.flipY = false
      for (const m of this.materials) {
        ;(m as THREE.MeshLambertMaterial).map = tex
        m.needsUpdate = true
      }
    }
  }

  // ------------------------------------------------------------ manual look

  private applyEquipped(eq: LegionEquipped, rev: number) {
    const s = sdk()
    if (!s || !this.model) return
    const prev = this.current
    this.current = { ...eq }
    const custom = !!this.character

    if (!custom) {
      if (['skinId', 'pantsId', 'shirtId', 'faceId', 'makeupId'].some(f => eq[f] !== prev[f])) {
        const tex = loadTexture(s.avatar.getSkinTextureUrlFor(eq))
        tex.flipY = false
        for (const m of this.materials) {
          ;(m as THREE.MeshLambertMaterial).map = tex
          m.needsUpdate = true
        }
      }
      for (const slot in PART_SLOT) {
        const f = PART_SLOT[slot].field
        if (eq[f] !== prev[f]) this.swapPart(slot, eq[f], rev)
      }
    }
    if (eq.hatId !== prev.hatId || !this.hat) this.loadHeadItem('hat', eq.hatId, rev)
    if (eq.backId !== prev.backId || !this.back) this.loadBack(eq.backId, rev)
    for (const slot of s.avatar.getAccessorySlots()) {
      if (eq[slot.field] !== prev[slot.field] || !(slot.field in this.accessories)) {
        this.loadAccessory(slot, eq[slot.field], rev)
      }
    }
  }

  private material(url: string) {
    const tex = loadTexture(url)
    const mat = new THREE.MeshLambertMaterial({ map: tex, transparent: true, alphaTest: 0.5, side: THREE.DoubleSide })
    this.materials.push(mat)
    return mat
  }

  private swapPart(slot: string, itemId: string | null | undefined, rev: number) {
    const target = this.partMeshes[slot]
    if (!target) return
    if (!isEquippedId(itemId)) {
      target.geometry = this.origGeos[slot]
      return
    }
    const info = PART_SLOT[slot]
    loadGlb(`${avatarCdn()}/parts/${info.dir}/${itemId}${info.suffix}.glb`)
      .then(gltf => {
        if (rev !== this.revision || this.disposed || this.current[info.field] !== itemId) return
        let sm: THREE.SkinnedMesh | null = null
        let rm: THREE.Mesh | null = null
        gltf.scene.traverse(c => {
          if ((c as THREE.SkinnedMesh).isSkinnedMesh && !sm) sm = c as THREE.SkinnedMesh
          else if ((c as THREE.Mesh).isMesh && !rm) rm = c as THREE.Mesh
        })
        const skinned = sm as THREE.SkinnedMesh | null
        if (!skinned) {
          if (rm) target.geometry = (rm as THREE.Mesh).geometry
          return
        }
        if (this.skeleton && skinned.skeleton) {
          const geo = skinned.geometry.clone()
          const nameMap = new Map<string, number>()
          this.skeleton.bones.forEach((b, i) => nameMap.set(b.name, i))
          const idxMap = new Map<number, number>()
          skinned.skeleton.bones.forEach((b, i) => {
            const ci = nameMap.get(b.name)
            if (ci !== undefined) idxMap.set(i, ci)
          })
          const si = geo.getAttribute('skinIndex') as THREE.BufferAttribute | undefined
          if (si) {
            const arr = si.array as unknown as number[]
            for (let i = 0; i < arr.length; i++) {
              const m = idxMap.get(arr[i])
              if (m !== undefined) arr[i] = m
            }
            si.needsUpdate = true
          }
          target.geometry = geo
        } else {
          target.geometry = skinned.geometry
        }
      })
      .catch(e => console.warn(`[bloxity] part ${slot} failed`, e))
  }

  /** hat / hair / mask share placement: Neck1, local (0, 0.8, 0) in player.glb */
  private loadHeadItem(kind: 'hat', id: string | null | undefined, rev: number) {
    if (this.hat) {
      this.hat.parent?.remove(this.hat)
      this.hat = null
    }
    if (!isEquippedId(id)) return
    const cdn = avatarCdn()
    loadObj(`${cdn}/items/hats/${id}.obj`)
      .then(src => {
        if (rev !== this.revision || this.disposed || this.current.hatId !== id) return
        const obj = src.clone()
        const mat = this.material(`${cdn}/textures/hats/${id}.png`)
        obj.traverse(c => {
          if ((c as THREE.Mesh).isMesh) (c as THREE.Mesh).material = mat
        })
        this.attachHeadOrTorso(obj, 'Neck1', [0, 5.6, 0], [0, 0.8, 0])
        this.hat = obj
        void kind
      })
      .catch(e => console.warn('[bloxity] hat failed', e))
  }

  private loadBack(id: string | null | undefined, rev: number) {
    if (this.back) {
      this.back.parent?.remove(this.back)
      this.back = null
    }
    if (!isEquippedId(id)) return
    const cdn = avatarCdn()
    loadObj(`${cdn}/items/back/${id}.obj`)
      .then(src => {
        if (rev !== this.revision || this.disposed || this.current.backId !== id) return
        const obj = src.clone()
        const mat = this.material(`${cdn}/textures/back/${id}.png`)
        obj.traverse(c => {
          if ((c as THREE.Mesh).isMesh) (c as THREE.Mesh).material = mat
        })
        this.attachHeadOrTorso(obj, 'Spine2', [0, 4.2, 0], [0, 0, 0])
        this.back = obj
      })
      .catch(e => console.warn('[bloxity] back item failed', e))
  }

  /**
   * Regular rig: child of the bone at the standard local offset.
   * Custom character: local = characterAccessoryMatrix(character, bone) *
   * modelPlacement, or scale(anchor) * standard local when M is null.
   */
  private attachHeadOrTorso(
    obj: THREE.Object3D,
    boneName: string,
    modelPlacement: [number, number, number],
    standardLocal: [number, number, number]
  ) {
    const bone = this.bones.get(boneName)
    if (!bone) return
    const ch = this.character
    if (ch) {
      const s = sdk()
      const M = s?.avatar.characterAccessoryMatrix?.(ch, boneName) ?? null
      obj.matrixAutoUpdate = false
      if (M && M.length === 16) {
        obj.matrix.fromArray(M).multiply(_m.makeTranslation(...modelPlacement))
      } else {
        const a = ch.rig.anchors?.[boneName] ?? 1
        obj.matrix.makeScale(a, a, a).multiply(_m.makeTranslation(...standardLocal))
      }
    } else {
      obj.position.set(...standardLocal)
    }
    bone.add(obj)
  }

  private accessoryLocal(boneName: string, origin: [number, number, number], mirrored: boolean, widen = 1) {
    const rest = baseRestInverse[boneName]
    const local = rest ? rest.clone() : new THREE.Matrix4()
    if (mirrored || widen !== 1) local.multiply(new THREE.Matrix4().makeScale(mirrored ? -widen : widen, 1, 1))
    local.multiply(new THREE.Matrix4().makeTranslation(origin[0], origin[1], origin[2]))
    if (this.character) {
      const a = this.character.rig.anchors?.[boneName] ?? 1
      local.premultiply(new THREE.Matrix4().makeScale(a, a, a))
    }
    return local
  }

  private loadAccessory(slot: LegionAccessorySlot, id: string | null | undefined, rev: number) {
    const old = this.accessories[slot.field]
    if (old) for (const e of old) e.object.parent?.remove(e.object)
    this.accessories[slot.field] = null
    const s = sdk()
    const urls = s?.avatar.getAccessoryUrls(slot.field, id)
    if (!urls || !isEquippedId(id)) return
    loadObj(urls.mesh)
      .then(src => {
        if (rev !== this.revision || this.disposed || this.current[slot.field] !== id) return
        const mat = this.material(urls.texture)
        const make = () => {
          const o = src.clone()
          o.traverse(c => {
            if ((c as THREE.Mesh).isMesh) (c as THREE.Mesh).material = mat
          })
          return o
        }
        const torso = slot.bone === 'Spine1' || slot.bone === 'Spine2'
        const head = slot.bone === 'Neck1'
        const entries: AccessoryEntry[] = [
          {
            object: make(), bone: slot.bone, side: 1, mirrored: false,
            local: this.accessoryLocal(slot.bone, slot.origin, false),
            followOnly: !slot.inheritScale, type: slot.type, origin: slot.origin, torso, widen: 1
          }
        ]
        if (slot.mirrorBone) {
          entries.push({
            object: make(), bone: slot.mirrorBone, side: -1, mirrored: !slot.mirroredFile,
            local: this.accessoryLocal(slot.mirrorBone, slot.origin, !slot.mirroredFile),
            followOnly: !slot.inheritScale, type: slot.type, origin: slot.origin, torso, widen: 1
          })
        }
        for (const e of entries) {
          e.object.matrixAutoUpdate = false
          if (e.followOnly) {
            this.holder.add(e.object)
          } else if (this.character && (torso || head)) {
            // custom character head/torso items: M * modelPlacement
            const M = s?.avatar.characterAccessoryMatrix?.(this.character, e.bone) ?? null
            if (M && M.length === 16) {
              e.local = new THREE.Matrix4().fromArray(M).multiply(
                new THREE.Matrix4().makeTranslation(slot.origin[0], slot.origin[1], slot.origin[2])
              )
            }
            e.object.matrix.copy(e.local)
            this.bones.get(e.bone)?.add(e.object)
          } else {
            e.object.matrix.copy(e.local)
            this.bones.get(e.bone)?.add(e.object)
          }
        }
        this.accessories[slot.field] = entries
      })
      .catch(e => console.warn(`[bloxity] ${slot.label} failed`, e))
  }

  /**
   * shoulderWidth / torsoScaleX / legOffsetX move vertices (not bones) by
   * patching skeleton.boneMatrices, like Boxity's own renderer.
   */
  private patchSkeleton(skel: THREE.Skeleton) {
    const orig = skel.update.bind(skel)
    const spine1X = baseBindPos.get('Spine1')?.x ?? 0
    const self = this
    skel.update = function () {
      orig()
      if (!self.manual) return
      const p = self.props
      const sw = p.shoulderWidth ?? 1
      const lox = p.legOffsetX ?? 1
      const tsx = p.torsoScaleX ?? 1
      if (sw === 1 && lox === 1 && tsx === 1) return
      const bm = this.boneMatrices
      for (let i = 0; i < this.bones.length; i++) {
        const name = this.bones[i].name
        const off = i * 16
        if ((name === 'Spine1' || name === 'Spine2') && tsx !== 1) {
          bm[off] *= tsx
          bm[off + 1] *= tsx
          bm[off + 2] *= tsx
          bm[off + 3] *= tsx
        }
        if (ABOVE_SPINE.has(name) && tsx !== 1) {
          const bp = baseBindPos.get(name)
          if (bp) bm[off + 12] += (bp.x - spine1X) * (tsx - 1) * CS
        }
        if (sw !== 1 && name.startsWith('Arm')) {
          const refX = baseBindPos.get(name.startsWith('ArmL') ? 'ArmL_Offset' : 'ArmR_Offset')?.x ?? 0
          if (refX) bm[off + 12] += refX * (sw - 1) * CS
        }
        if (lox !== 1 && name.startsWith('Leg')) {
          const refX = baseBindPos.get(name.startsWith('LegL') ? 'LegL_Offset' : 'LegR_Offset')?.x ?? 0
          if (refX) bm[off + 12] += refX * (lox - 1) * CS
        }
      }
    }
  }

  private clearManual() {
    if (this.hat) this.hat.parent?.remove(this.hat)
    if (this.back) this.back.parent?.remove(this.back)
    this.hat = this.back = null
    for (const k in this.accessories) {
      const es = this.accessories[k]
      if (es) for (const e of es) e.object.parent?.remove(e.object)
    }
    this.accessories = {}
    this.current = {}
    for (const slot in this.partMeshes) this.partMeshes[slot].geometry = this.origGeos[slot]
    this.props = {}
  }

  // ------------------------------------------------------------ per frame

  /** Called every frame by RemotePlayers. `moving` stops a running emote. */
  update(now: number, moving: boolean) {
    if (!this.model) return
    if (this.emote) {
      if (moving && this.emote.clip) {
        this.emote.stop()
        this.emoteId = ''
      }
      this.emote.update(now)
    }
    if (this.manual && !this.character) this.applyProportions()
    if (this.manual) this.followAccessories()
  }

  private applyProportions() {
    const p = this.props
    const h = p.height ?? 1
    const al = p.armLength ?? 1
    const hs = p.headScale ?? 1
    const nh = p.neckHeight ?? 1
    if (this.model) this.model.scale.set(1, h, 1)
    for (const [name, bone] of this.bones) {
      const d = this.boneRest.get(name)
      if (!d) continue
      bone.position.copy(d.p)
      bone.scale.copy(d.s)
      if (name.startsWith('Arm')) bone.scale.y = d.s.y * al
      if (name === 'Neck_Offset') {
        bone.position.y += (h - hs) * d.p.y
        bone.position.y += this.neckOffsetBindY * (nh - 1) * 0.8
      }
      if (name === 'Neck1') bone.scale.set(d.s.x * hs, (d.s.y * hs) / h, d.s.z * hs)
    }
    if (this.back) this.back.scale.x = h
  }

  private followAccessories() {
    const p = this.props
    const sw = p.shoulderWidth ?? 1
    const tsx = p.torsoScaleX ?? 1
    const lox = p.legOffsetX ?? 1
    for (const k in this.accessories) {
      const entries = this.accessories[k]
      if (!entries) continue
      for (const e of entries) {
        const bone = this.bones.get(e.bone)
        if (!bone) continue
        if (!e.followOnly) {
          if (e.torso && !this.character && e.widen !== tsx) {
            e.widen = tsx
            e.object.matrix.copy(this.accessoryLocal(e.bone, e.origin, e.mirrored, tsx))
          }
          continue
        }
        // hands / shoes: follow bone position + rotation only (scale 1)
        bone.getWorldPosition(_p)
        bone.getWorldQuaternion(_wq)
        const dx = e.type === 'shoes' ? CS * 0.6 * (lox - 1) : CS * (2 * (sw - 1) + 2 * (tsx - 1))
        if (dx && !this.character) {
          _dx.set(e.side * dx * RIG_SCALE, 0, 0).applyQuaternion(this.root.quaternion)
          _p.add(_dx)
        }
        // into holder-local space (holder is scaled; the local matrix is in rig units)
        this.holder.worldToLocal(_p)
        _wq.premultiply(_q.copy(this.holder.getWorldQuaternion(_q2)).invert())
        e.object.matrix.compose(_p, _wq, _one).multiply(e.local)
      }
    }
  }

  // ------------------------------------------------------------ emotes

  playEmote(id: string, now: number) {
    const clip = getEmoteClip(id)
    this.emoteId = clip ? id : ''
    if (this.emote) this.emote.play(clip, now)
  }

  stopEmote() {
    this.emoteId = ''
    this.emote?.stop()
  }

  // ------------------------------------------------------------ teardown

  private teardownRig() {
    this.handle?.dispose()
    this.handle = null
    this.clearManual()
    if (this.model) this.holder.remove(this.model)
    for (const m of this.materials) m.dispose()
    this.materials = []
    this.model = null
    this.skeleton = null
    this.bones.clear()
    this.bind.clear()
    this.boneRest.clear()
    this.partMeshes = {}
    this.origGeos = {}
    this.emote = null
    this.manual = false
  }

  dispose() {
    this.disposed = true
    this.revision++
    this.teardownRig()
    this.root.remove(this.holder)
  }
}
