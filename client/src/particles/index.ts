/**
 * A broken block falls apart: a 4 x 4 x 4 shower of small flat squares (MEDIUM every other one), each
 * showing a piece of the block's own texture (leaves and grass tops tinted), always facing the camera.
 * They start through the whole block, drift out a little, fall, rest on the ground in a heap and
 * blink out one by one (most within a second, a few nearer two). With them a cloud of dust in the
 * block's colour scatters out low along the ground and drifts up, swelling and fading. Digging knocks
 * a few pieces and a wisp of dust off the face being dug. Sparks, hearts, splashes and motes are plain
 * coloured squares from the same pool. Fixed pools (no allocation per frame, no new objects per break):
 * one draw call for the pieces (two triangles a piece), one more only while dust is in the air. Off on
 * the LOW preset.
 */
import * as THREE from 'three'
import { FACE_TILES, SOLID, TINT, TINT_BIRCH, TINT_FOLIAGE, TINT_GRASS, TINT_PLANT, TINT_SPRUCE } from '../../../server/src/sim/blocks.ts'
import { atlasCanvas, atlasTexture } from '../voxel/atlas'
import { ATLAS_TILES } from '../voxel/mesher'

const MAX = 320
/** one atlas tile in uv, and a piece of it (4 of its 16 pixels) */
const TILE_UV = 1 / ATLAS_TILES
const PIECE_UV = TILE_UV / 4
/** leaf / plant / grass-top tints for the pieces */
const TINT_RGB: Record<number, number> = { [TINT_GRASS]: 0x91bd59, [TINT_PLANT]: 0x91bd59, [TINT_FOLIAGE]: 0x77ab2f, [TINT_BIRCH]: 0x80a755, [TINT_SPRUCE]: 0x619961 }
const WHITE = new THREE.Color(1, 1, 1)
const GRAVITY = 16
/** air drag per second (velocity kept after one second) */
const DRAG = 0.67
/** critical hit sparks (bright: lit like the world but above 1) */
const SPARK = new THREE.Color(1.6, 1.25, 0.45)
const SPARK_HOT = new THREE.Color(1.8, 1.7, 1.2)
const HEART = new THREE.Color(1.4, 0.15, 0.25)
const HEART_PINK = new THREE.Color(1.6, 0.5, 0.7)
/** dust puffs in the air at most */
const DUST_MAX = 96
/** dust is the block's colour, a little paler (towards this) */
const DUST_PALE = new THREE.Color(0.86, 0.82, 0.76)

export default class BlockParticles {
  readonly mesh: THREE.InstancedMesh
  private readonly pos = new Float32Array(MAX * 3)
  private readonly vel = new Float32Array(MAX * 3)
  private readonly life = new Float32Array(MAX)
  private readonly size = new Float32Array(MAX)
  /** gravity per piece (hearts float up) */
  private readonly grav = new Float32Array(MAX).fill(1)
  /** per piece: the atlas uv of its texture piece, and 1 when it shows one (0: a plain colour) */
  private readonly tex = new Float32Array(MAX * 3)
  private readonly texAttr = new THREE.InstancedBufferAttribute(this.tex, 3)
  private readonly tints = new Map<number, THREE.Color>()
  private next = 0
  private alive = 0
  private readonly colors = new Map<number, THREE.Color[]>()
  private readonly m = new THREE.Matrix4()
  private splashColor = new THREE.Color()

  /** dust: soft pixel puffs facing the camera, lit like the pieces */
  readonly dust: THREE.InstancedMesh
  private readonly dPos = new Float32Array(DUST_MAX * 3)
  private readonly dVel = new Float32Array(DUST_MAX * 3)
  private readonly dLife = new Float32Array(DUST_MAX)
  private readonly dMax = new Float32Array(DUST_MAX)
  private readonly dSize = new Float32Array(DUST_MAX)
  private readonly dAlpha = new Float32Array(DUST_MAX)
  /** per puff: its opacity now and a random seed (the puff's pixel pattern) */
  private readonly dFade = new Float32Array(DUST_MAX * 2)
  private readonly dFadeAttr = new THREE.InstancedBufferAttribute(this.dFade, 2)
  private dNext = 0
  private dAlive = false
  private readonly dustColors = new Map<number, THREE.Color>()

  constructor(
    scene: THREE.Scene,
    private readonly getBlock: (x: number, y: number, z: number) => number,
    /** how many pieces per break, in shares (0 = off: the LOW preset) */
    private readonly perBreak: () => number
  ) {
    const geo = new THREE.PlaneGeometry(1, 1)
    this.texAttr.setUsage(THREE.DynamicDrawUsage)
    geo.setAttribute('aTex', this.texAttr)
    const mat = new THREE.MeshLambertMaterial({ side: THREE.DoubleSide })
    // a square turned to the camera (size from the instance scale), lit from above like a block's top;
    // the texture piece sampled from the block atlas where aTex.z says so (plain colour otherwise)
    mat.onBeforeCompile = shader => {
      shader.uniforms.tAtlas = { value: atlasTexture }
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>
attribute vec3 aTex;
varying vec3 vTex;`)
        .replace('#include <defaultnormal_vertex>', `#include <defaultnormal_vertex>
transformedNormal = normalize(mat3(viewMatrix) * vec3(0.0, 1.0, 0.0));`)
        .replace('#include <project_vertex>', `vTex = vec3(aTex.xy + vec2(uv.x, 1.0 - uv.y) * ${PIECE_UV.toFixed(8)}, aTex.z);
vec4 mvPosition = modelViewMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
mvPosition.xy += position.xy * length(instanceMatrix[0].xyz);
gl_Position = projectionMatrix * mvPosition;`)
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>
uniform sampler2D tAtlas;
varying vec3 vTex;`)
        .replace('#include <color_fragment>', `#include <color_fragment>
if (vTex.z > 0.5) {
  vec4 piece = texture2D(tAtlas, vTex.xy);
  if (piece.a < 0.5) discard;
  diffuseColor.rgb *= piece.rgb;
}`)
    }
    mat.customProgramCacheKey = () => 'block-bits-flat'
    this.mesh = new THREE.InstancedMesh(geo, mat, MAX)
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    this.mesh.count = 0
    this.mesh.visible = false
    this.mesh.frustumCulled = false
    // stays at the origin (the instances are placed): no matrix work per frame
    this.mesh.matrixAutoUpdate = false
    for (let i = 0; i < MAX; i++) this.mesh.setColorAt(i, WHITE)
    scene.add(this.mesh)

    // dust: a square turned to the camera, cut into an 8 x 8 pixel round puff with a random pattern
    const dgeo = new THREE.PlaneGeometry(1, 1)
    this.dFadeAttr.setUsage(THREE.DynamicDrawUsage)
    dgeo.setAttribute('aDust', this.dFadeAttr)
    const dmat = new THREE.MeshLambertMaterial({ transparent: true, depthWrite: false })
    dmat.onBeforeCompile = shader => {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>
attribute vec2 aDust;
varying vec2 vDust;
varying vec2 vQuad;`)
        .replace('#include <defaultnormal_vertex>', `#include <defaultnormal_vertex>
transformedNormal = normalize(mat3(viewMatrix) * vec3(0.0, 1.0, 0.0));`)
        .replace('#include <project_vertex>', `vQuad = position.xy;
vDust = aDust;
vec4 mvPosition = modelViewMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
mvPosition.xy += position.xy * length(instanceMatrix[0].xyz);
gl_Position = projectionMatrix * mvPosition;`)
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>
varying vec2 vDust;
varying vec2 vQuad;`)
        .replace('#include <color_fragment>', `#include <color_fragment>
vec2 cell = floor((vQuad + 0.5) * 8.0);
vec2 q = (cell + 0.5) / 8.0 - 0.5;
float h = fract(sin(dot(cell + vDust.y, vec2(12.9898, 78.233))) * 43758.5453);
float a = smoothstep(0.5, 0.16, length(q)) * (0.5 + 0.5 * h) * vDust.x;
if (a < 0.03) discard;
diffuseColor.a *= a;`)
    }
    dmat.customProgramCacheKey = () => 'block-dust'
    this.dust = new THREE.InstancedMesh(dgeo, dmat, DUST_MAX)
    this.dust.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    this.dust.count = 0
    this.dust.visible = false
    this.dust.frustumCulled = false
    this.dust.matrixAutoUpdate = false
    // after the world's see-through things (water) so it shows over them
    this.dust.renderOrder = 2
    for (let i = 0; i < DUST_MAX; i++) this.dust.setColorAt(i, WHITE)
    scene.add(this.dust)
  }

  /** the colour of block id's dust: its texture's colours on average, tinted, a little paler (cached) */
  private dustColorOf(id: number) {
    let c = this.dustColors.get(id)
    if (c) return c
    const cols = this.colorsOf(id)
    c = new THREE.Color(0, 0, 0)
    for (const k of cols) c.add(k)
    c.multiplyScalar(1 / cols.length)
    if (TINT[id] !== TINT_GRASS) c.multiply(this.tintOf(id))
    c.lerp(DUST_PALE, 0.22)
    this.dustColors.set(id, c)
    return c
  }

  /** one dust puff (the oldest goes first when all are in the air) */
  private puff(x: number, y: number, z: number, vx: number, vy: number, vz: number, size: number, life: number, alpha: number, c: THREE.Color) {
    const i = this.dNext
    this.dNext = (i + 1) % DUST_MAX
    this.dPos[i * 3] = x
    this.dPos[i * 3 + 1] = y
    this.dPos[i * 3 + 2] = z
    this.dVel[i * 3] = vx
    this.dVel[i * 3 + 1] = vy
    this.dVel[i * 3 + 2] = vz
    this.dLife[i] = life
    this.dMax[i] = life
    this.dSize[i] = size
    this.dAlpha[i] = alpha
    this.dFade[i * 2] = 0
    this.dFade[i * 2 + 1] = Math.random() * 64
    this.dust.setColorAt(i, c)
    if (this.dust.instanceColor) this.dust.instanceColor.needsUpdate = true
    this.dAlive = true
  }

  /** the next piece of the pool (the oldest goes first), a plain colour until told otherwise */
  private slot() {
    const i = this.next
    this.next = (this.next + 1) % MAX
    this.tex[i * 3 + 2] = 0
    this.texAttr.needsUpdate = true
    return i
  }

  /** the atlas tile of block id's face f (the side when that face has none) */
  private tileOf(id: number, f: number) {
    const t = FACE_TILES[id * 6 + f]
    return t >= 0 ? t : FACE_TILES[id * 6 + 4] >= 0 ? FACE_TILES[id * 6 + 4] : FACE_TILES[id * 6]
  }

  /** piece i shows a random 4 x 4 piece of block id's face f (tinted leaves / plants / grass top) */
  private textured(i: number, id: number, f: number) {
    const tile = this.tileOf(id, f)
    if (tile < 0) return false
    const px = Math.floor(Math.random() * 13)
    const py = Math.floor(Math.random() * 13)
    this.tex[i * 3] = (tile % ATLAS_TILES) * TILE_UV + (px / 16) * TILE_UV
    this.tex[i * 3 + 1] = Math.floor(tile / ATLAS_TILES) * TILE_UV + (py / 16) * TILE_UV
    this.tex[i * 3 + 2] = 1
    // a grass block's tint is only on its top
    this.mesh.setColorAt(i, TINT[id] === TINT_GRASS && f !== 2 ? WHITE : this.tintOf(id))
    return true
  }

  private tintOf(id: number) {
    let c = this.tints.get(id)
    if (!c) {
      const rgb = TINT_RGB[TINT[id]]
      c = rgb !== undefined ? new THREE.Color(rgb) : WHITE
      this.tints.set(id, c)
    }
    return c
  }

  /** a few colours from the block's side texture (cached; for blocks without a texture) */
  private colorsOf(id: number) {
    let list = this.colors.get(id)
    if (list) return list
    list = []
    const tile = this.tileOf(id, 4)
    if (tile >= 0) {
      const g = atlasCanvas.getContext('2d')!
      const d = g.getImageData((tile % ATLAS_TILES) * 16, Math.floor(tile / ATLAS_TILES) * 16, 16, 16).data
      for (let k = 0; k < 6; k++) {
        const i = ((3 + k * 2) * 16 + (2 + k * 2)) * 4
        if (d[i + 3] < 128) continue
        list.push(new THREE.Color(d[i] / 255, d[i + 1] / 255, d[i + 2] / 255))
      }
    }
    if (!list.length) list.push(new THREE.Color(0.5, 0.5, 0.5))
    this.colors.set(id, list)
    return list
  }

  /** a critical hit on a mob standing at (x, y, z): golden sparks fly out of it (none on LOW) */
  sparks(x: number, y: number, z: number) {
    const n = Math.min(12, this.perBreak())
    if (n <= 0) return
    for (let k = 0; k < n; k++) {
      const i = this.slot()
      const a = Math.random() * Math.PI * 2
      const sp = 3 + Math.random() * 3
      this.pos[i * 3] = x
      this.pos[i * 3 + 1] = y + 0.9 + Math.random() * 0.5
      this.pos[i * 3 + 2] = z
      this.vel[i * 3] = Math.cos(a) * sp
      this.vel[i * 3 + 1] = 2 + Math.random() * 4
      this.vel[i * 3 + 2] = Math.sin(a) * sp
      this.life[i] = 0.5 + Math.random() * 0.25
      this.size[i] = 0.07 + Math.random() * 0.05
      this.mesh.setColorAt(i, k % 3 ? SPARK : SPARK_HOT)
      this.grav[i] = 1
    }
    this.alive = MAX
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true
  }

  /** an animal in love (or just tamed): a few red hearts drift up from (x, y, z) (none on LOW) */
  hearts(x: number, y: number, z: number) {
    if (this.perBreak() <= 0) return
    for (let k = 0; k < 2; k++) {
      const i = this.slot()
      this.pos[i * 3] = x + (Math.random() - 0.5) * 0.6
      this.pos[i * 3 + 1] = y + Math.random() * 0.2
      this.pos[i * 3 + 2] = z + (Math.random() - 0.5) * 0.6
      this.vel[i * 3] = (Math.random() - 0.5) * 0.3
      this.vel[i * 3 + 1] = 0.6
      this.vel[i * 3 + 2] = (Math.random() - 0.5) * 0.3
      this.life[i] = 1
      this.size[i] = 0.13
      this.grav[i] = -0.04
      this.mesh.setColorAt(i, k ? HEART : HEART_PINK)
    }
    this.alive = MAX
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true
  }

  /**
   * content phase 10: motes of one colour at (x, y, z): rising glints (a townsperson's new work or
   * level, a cure) or a burst flung up (a hexer's fangs); none on LOW
   */
  motes(x: number, y: number, z: number, color: string, count: number, burst: boolean) {
    const n = Math.min(count, this.perBreak() + 4)
    if (this.perBreak() <= 0) return
    this.splashColor.set(color)
    for (let k = 0; k < n; k++) {
      const i = this.slot()
      const a = Math.random() * Math.PI * 2
      const r = burst ? 0.2 : 0.3 + Math.random() * 0.4
      this.pos[i * 3] = x + Math.cos(a) * r
      this.pos[i * 3 + 1] = y + Math.random() * (burst ? 0.2 : 0.8)
      this.pos[i * 3 + 2] = z + Math.sin(a) * r
      this.vel[i * 3] = burst ? Math.cos(a) * 2 : (Math.random() - 0.5) * 0.3
      this.vel[i * 3 + 1] = burst ? 4 + Math.random() * 3 : 0.5 + Math.random() * 0.5
      this.vel[i * 3 + 2] = burst ? Math.sin(a) * 2 : (Math.random() - 0.5) * 0.3
      this.life[i] = burst ? 0.5 : 0.9 + Math.random() * 0.4
      this.size[i] = burst ? 0.11 : 0.08 + Math.random() * 0.04
      this.mesh.setColorAt(i, this.splashColor)
      this.grav[i] = burst ? 1 : -0.03
    }
    this.alive = MAX
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true
  }

  /** a splash potion or a fireball burst at (x, y, z): drops of its colour fly out (none on LOW) */
  splash(x: number, y: number, z: number, color: string, big: boolean) {
    const n = Math.min(big ? 18 : 12, this.perBreak() + 2)
    if (this.perBreak() <= 0) return
    this.splashColor.set(color)
    for (let k = 0; k < n; k++) {
      const i = this.slot()
      const a = Math.random() * Math.PI * 2
      const sp = (big ? 4 : 2.5) + Math.random() * 2
      this.pos[i * 3] = x
      this.pos[i * 3 + 1] = y + 0.2
      this.pos[i * 3 + 2] = z
      this.vel[i * 3] = Math.cos(a) * sp
      this.vel[i * 3 + 1] = 1.5 + Math.random() * 3
      this.vel[i * 3 + 2] = Math.sin(a) * sp
      this.life[i] = 0.5 + Math.random() * 0.3
      this.size[i] = (big ? 0.15 : 0.09) + Math.random() * 0.06
      this.mesh.setColorAt(i, this.splashColor)
      this.grav[i] = 0.6
    }
    this.alive = MAX
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true
  }

  /** digging: a piece or two off the face of block (x, y, z) with normal (nx, ny, nz) (none on LOW) */
  chips(x: number, y: number, z: number, id: number, nx: number, ny: number, nz: number) {
    const n = this.perBreak() >= 10 ? 2 : this.perBreak() > 0 ? 1 : 0
    if (!n) return
    const cols = this.colorsOf(id)
    // the face being dug (block face order: +x -x +y -y +z -z)
    const f = nx > 0 ? 0 : nx < 0 ? 1 : ny > 0 ? 2 : ny < 0 ? 3 : nz > 0 ? 4 : 5
    for (let k = 0; k < n; k++) {
      const i = this.slot()
      // on the face, a little out from it (the face's own axis fixed, the other two anywhere on it)
      const r = () => 0.1 + Math.random() * 0.8
      this.pos[i * 3] = x + (nx ? 0.5 + nx * 0.55 : r())
      this.pos[i * 3 + 1] = y + (ny ? 0.5 + ny * 0.55 : r())
      this.pos[i * 3 + 2] = z + (nz ? 0.5 + nz * 0.55 : r())
      this.vel[i * 3] = nx * 0.8 + (Math.random() - 0.5) * 1.2
      this.vel[i * 3 + 1] = ny * 0.8 + 0.6 + Math.random() * 1.2
      this.vel[i * 3 + 2] = nz * 0.8 + (Math.random() - 0.5) * 1.2
      this.life[i] = 0.25 + Math.random() * 0.35
      this.size[i] = 0.07 + Math.random() * 0.05
      if (!this.textured(i, id, f)) this.mesh.setColorAt(i, cols[(Math.random() * cols.length) | 0])
      this.grav[i] = 1
    }
    // now and then a wisp of dust off the face
    if (Math.random() < 0.5) {
      const r = () => 0.25 + Math.random() * 0.5
      this.puff(x + (nx ? 0.5 + nx * 0.6 : r()), y + (ny ? 0.5 + ny * 0.6 : r()), z + (nz ? 0.5 + nz * 0.6 : r()), nx * 0.7, ny * 0.7 + 0.25, nz * 0.7, 0.22 + Math.random() * 0.11, 0.5 + Math.random() * 0.22, 0.45, this.dustColorOf(id))
    }
    this.alive = MAX
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true
  }

  /**
   * a block broke at (x, y, z): a piece in every cell of a 4 x 4 x 4 grid through it (HIGH: 64; MEDIUM:
   * every other cell, 32), drifting out from its middle and a little up; the top layer shows the top
   * face (a grass block's green bits), the rest its sides
   */
  burst(x: number, y: number, z: number, id: number) {
    const share = this.perBreak()
    if (share <= 0) return
    // HIGH every cell (64), MEDIUM every other (32), fewer particles in the options: every fourth (16)
    const every = share >= 12 ? 1 : share >= 6 ? 2 : 4
    const cols = this.colorsOf(id)
    let k = 0
    for (let gx = 0; gx < 4; gx++)
      for (let gy = 0; gy < 4; gy++)
        for (let gz = 0; gz < 4; gz++) {
          if ((gx + gy + gz) % every) continue
          const i = this.slot()
          // its cell of the grid, anywhere in it (no neat rows)
          const ox = (gx + Math.random()) / 4
          const oy = (gy + Math.random()) / 4
          const oz = (gz + Math.random()) / 4
          this.pos[i * 3] = x + ox
          this.pos[i * 3 + 1] = y + oy
          this.pos[i * 3 + 2] = z + oz
          // out from the middle, gently, plus a random nudge and a small hop
          this.vel[i * 3] = (ox - 0.5) * 2 + (Math.random() - 0.5) * 1.4
          this.vel[i * 3 + 1] = (oy - 0.5) * 2 + 0.8 + Math.random() * 1.4
          this.vel[i * 3 + 2] = (oz - 0.5) * 2 + (Math.random() - 0.5) * 1.4
          // a heap that thins out: most go within a second, a few linger (0.5 .. 1.9 s)
          this.life[i] = 0.3 + Math.min(1.6, 0.25 / (Math.random() * 0.9 + 0.1))
          this.size[i] = 0.07 + Math.random() * 0.06
          if (!this.textured(i, id, gy === 3 ? 2 : 4)) this.mesh.setColorAt(i, cols[k % cols.length])
          this.grav[i] = 1
          k++
        }
    // the dust: puffs from the lower half of the block, thrown out low along the ground in every
    // direction (fast at first, slowing), drifting up as they swell and fade
    const nd = Math.round(share * 1.15)
    const dc = this.dustColorOf(id)
    for (let d = 0; d < nd; d++) {
      const a = (d / nd) * Math.PI * 2 + Math.random() * 0.6
      const sp = 1.5 + Math.random() * 2
      const r = Math.random() * 0.3
      this.puff(
        x + 0.5 + Math.cos(a) * r,
        y + 0.15 + Math.random() * 0.55,
        z + 0.5 + Math.sin(a) * r,
        Math.cos(a) * sp,
        0.2 + Math.random() * 0.6,
        Math.sin(a) * sp,
        0.37 + Math.random() * 0.24,
        1.0 + Math.random() * 0.5,
        0.66,
        dc
      )
    }
    this.alive = MAX
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true
  }

  update(dt: number) {
    if (this.alive) this.updatePieces(dt)
    if (this.dAlive) this.updateDust(dt)
  }

  private updatePieces(dt: number) {
    const get = this.getBlock
    const drag = Math.pow(DRAG, dt)
    let live = 0
    let count = 0
    for (let i = 0; i < MAX; i++) {
      if (this.life[i] <= 0) continue
      this.life[i] -= dt
      if (this.life[i] <= 0) {
        // gone: draws nothing (scaled to zero)
        this.m.makeScale(0, 0, 0)
        this.mesh.setMatrixAt(i, this.m)
        continue
      }
      live++
      count = i + 1
      const o = i * 3
      const px = this.pos[o]
      const py = this.pos[o + 1]
      const pz = this.pos[o + 2]
      const half = this.size[i] * 0.5
      this.vel[o] *= drag
      this.vel[o + 1] = this.vel[o + 1] * drag - GRAVITY * this.grav[i] * dt
      this.vel[o + 2] *= drag
      let nx = px + this.vel[o] * dt
      let ny = py + this.vel[o + 1] * dt
      let nz = pz + this.vel[o + 2] * dt
      // falling onto a block: rest on its top and slide to a stop
      if (this.vel[o + 1] < 0 && SOLID[get(Math.floor(px), Math.floor(ny - half), Math.floor(pz))]) {
        const top = Math.floor(ny - half) + 1
        if (top <= py + 0.01) {
          ny = top + half
          this.vel[o + 1] = 0
          this.vel[o] *= 0.5
          this.vel[o + 2] *= 0.5
        }
      }
      // into a wall or a ceiling: stop that way
      if (SOLID[get(Math.floor(nx), Math.floor(ny), Math.floor(nz))]) {
        nx = px
        nz = pz
        this.vel[o] = 0
        this.vel[o + 2] = 0
        if (SOLID[get(Math.floor(px), Math.floor(ny), Math.floor(pz))]) {
          ny = py
          this.vel[o + 1] = 0
        }
      }
      this.pos[o] = nx
      this.pos[o + 1] = ny
      this.pos[o + 2] = nz
      const s = this.size[i]
      this.m.makeScale(s, s, s).setPosition(nx, ny, nz)
      this.mesh.setMatrixAt(i, this.m)
    }
    this.mesh.count = count
    // nothing in the air: skip the mesh entirely
    this.mesh.visible = count > 0
    this.mesh.instanceMatrix.needsUpdate = true
    if (!live) this.alive = 0
  }

  /** dust: slows down quickly (stops at walls), drifts up, swells and fades */
  private updateDust(dt: number) {
    const drag = Math.exp(-3.4 * dt)
    const get = this.getBlock
    let count = 0
    for (let i = 0; i < DUST_MAX; i++) {
      if (this.dLife[i] <= 0) continue
      this.dLife[i] -= dt
      if (this.dLife[i] <= 0) {
        this.dFade[i * 2] = 0
        continue
      }
      count = i + 1
      const o = i * 3
      this.dVel[o] *= drag
      this.dVel[o + 1] = this.dVel[o + 1] * drag + 0.3 * dt
      this.dVel[o + 2] *= drag
      const nx = this.dPos[o] + this.dVel[o] * dt
      const nz = this.dPos[o + 2] + this.dVel[o + 2] * dt
      // a wall stops it that way (dust doesn't pass through blocks)
      if (SOLID[get(Math.floor(nx), Math.floor(this.dPos[o + 1]), Math.floor(this.dPos[o + 2]))]) this.dVel[o] = 0
      else this.dPos[o] = nx
      if (SOLID[get(Math.floor(this.dPos[o]), Math.floor(this.dPos[o + 1]), Math.floor(nz))]) this.dVel[o + 2] = 0
      else this.dPos[o + 2] = nz
      this.dPos[o + 1] += this.dVel[o + 1] * dt
      // t: 0 at the start, 1 at the end
      const t = 1 - this.dLife[i] / this.dMax[i]
      const s = this.dSize[i] * (1 + 1.5 * Math.sqrt(t))
      this.dFade[i * 2] = this.dAlpha[i] * Math.min(1, t * 8) * Math.pow(1 - t, 1.3)
      this.m.makeScale(s, s, s).setPosition(this.dPos[o], this.dPos[o + 1], this.dPos[o + 2])
      this.dust.setMatrixAt(i, this.m)
    }
    this.dust.count = count
    this.dust.visible = count > 0
    this.dust.instanceMatrix.needsUpdate = true
    this.dFadeAttr.needsUpdate = true
    if (!count) this.dAlive = false
  }
}
