/**
 * Box models for mobs with the classic box UV layout, skinned with original
 * textures painted in code (skins.ts), merged into ONE geometry per model
 * so every mob of a model is a single instanced draw call.
 *
 * Coordinates: pixels (16 px = 1 block), y up from the ground, +z forward.
 *
 * Walking: parts with `swing` (legs, arms) turn about their hinge in the vertex shader by
 * sin(phase) * swing * amplitude, phase and amplitude per instance (the renderer moves them with
 * the mob's speed). No extra draw calls, no per-frame geometry work.
 *
 * Models are keyed by name: the mob type, or a variant (a shorn sheep "5s", a tamed wolf with its
 * collar "8t", sitting "8ts").
 */
import * as THREE from 'three'
import { mergeBufferGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils'
import { paintMobSkins } from './skins'
import { FLAG_CAPTAIN, FLAG_SHEARED, FLAG_SITTING, FLAG_TAMED } from '../../../server/src/sim/mobs.ts'

type Part = {
  /** box size in px */
  size: [number, number, number]
  /** texture offset of the box UV layout */
  uv: [number, number]
  /** pivot in model space (px) */
  pivot: [number, number, number]
  /** box centre relative to the pivot before rotation (px) */
  offset?: [number, number, number]
  /** rotation about the pivot (radians, applied X then Y then Z) */
  rot?: [number, number, number]
  /** grow the box on every side (px) - sheep wool */
  inflate?: number
  /** material index (for two-texture mobs) */
  material?: number
  /** walking: how far it swings (radians at full stride; the sign sets the phase) */
  swing?: number
  /** the swing turns about Y (a spider's sideways legs) instead of X */
  swingY?: boolean
}

export type MobModel = {
  /** skin size per material (the skins are painted in code: skins.ts) */
  texSize: [number, number][]
  parts: Part[]
  /** whose skin painter it uses (default: its own key) */
  painter?: string
  /** content phase 9: it glows (its skin lights itself this much: fire creatures in the dark) */
  glow?: number
  /**
   * content phase 10: skins side by side (townsfolk: one per profession); each instance picks its
   * column in the vertex shader, so every townsperson is still one draw call
   */
  variants?: number
}

const PX = 1 / 16

/**
 * BoxGeometry with Minecraft box UVs. Face order in three: +x, -x, +y, -y, +z, -z.
 * Minecraft layout from (u, v): top row = top | bottom, second row = right | front | left | back.
 */
const boxGeometry = (p: Part, tw: number, th: number) => {
  const [w, h, d] = p.size
  const inf = p.inflate ?? 0
  const geo = new THREE.BoxGeometry((w + 2 * inf) * PX, (h + 2 * inf) * PX, (d + 2 * inf) * PX)
  const [u, v] = p.uv
  // rects as [x0, y0, x1, y1] in pixels from the top-left of the image
  const rects: [number, number, number, number][] = [
    [u + d + w, v + d, u + 2 * d + w, v + d + h], // +x : left
    [u, v + d, u + d, v + d + h], // -x : right
    [u + d, v, u + d + w, v + d], // +y : top
    [u + d + w, v, u + d + 2 * w, v + d], // -y : bottom
    [u + d, v + d, u + d + w, v + d + h], // +z : front
    [u + 2 * d + w, v + d, u + 2 * d + 2 * w, v + d + h] // -z : back
  ]
  const uvAttr = geo.getAttribute('uv') as THREE.BufferAttribute
  for (let f = 0; f < 6; f++) {
    const [x0, y0, x1, y1] = rects[f]
    for (let i = 0; i < 4; i++) {
      const idx = f * 4 + i
      const ux = uvAttr.getX(idx)
      const uy = uvAttr.getY(idx)
      // default uv: (0,1) top-left ... texture.flipY = false, so v grows downwards
      uvAttr.setXY(idx, (x0 + ux * (x1 - x0)) / tw, (y1 + uy * (y0 - y1)) / th)
    }
  }
  uvAttr.needsUpdate = true

  const m = new THREE.Matrix4()
  const off = p.offset ?? [0, 0, 0]
  geo.translate(off[0] * PX, off[1] * PX, off[2] * PX)
  if (p.rot) {
    m.makeRotationFromEuler(new THREE.Euler(p.rot[0], p.rot[1], p.rot[2], 'XYZ'))
    geo.applyMatrix4(m)
  }
  geo.translate(p.pivot[0] * PX, p.pivot[1] * PX, p.pivot[2] * PX)
  // walking: every vertex carries its part's swing and hinge (x, y, z in blocks; w = 0 about X, 1 about Y)
  const n = geo.getAttribute('position').count
  const swing = new Float32Array(n).fill(p.swing ?? 0)
  // a plain box hangs from its top centre; a box placed with an offset turns about its pivot
  const hy = p.offset || p.rot ? p.pivot[1] : p.pivot[1] + p.size[1] / 2
  const hinge = new Float32Array(n * 4)
  for (let i = 0; i < n; i++) hinge.set([p.pivot[0] * PX, hy * PX, p.pivot[2] * PX, p.swingY ? 1 : 0], i * 4)
  geo.setAttribute('aSwing', new THREE.BufferAttribute(swing, 1))
  geo.setAttribute('aHinge', new THREE.BufferAttribute(hinge, 4))
  return geo
}

const HALF = Math.PI / 2
/** a four-legged walk: front left with back right, then the other pair */
const legs4 = (size: [number, number, number], uv: [number, number], x: number, y: number, zf: number, zb: number, swing = 0.7): Part[] => [
  { size, uv, pivot: [-x, y, zf], swing },
  { size, uv, pivot: [x, y, zf], swing: -swing },
  { size, uv, pivot: [-x, y, zb], swing: -swing },
  { size, uv, pivot: [x, y, zb], swing }
]

const ZOMBIE_PARTS: Part[] = [
  { size: [8, 8, 8], uv: [0, 0], pivot: [0, 28, 0] },
  { size: [8, 12, 4], uv: [16, 16], pivot: [0, 18, 0] },
  { size: [4, 12, 4], uv: [40, 16], pivot: [-6, 24, 0], offset: [0, -6, 0], rot: [-HALF, 0, 0], swing: 0.15 },
  { size: [4, 12, 4], uv: [32, 48], pivot: [6, 24, 0], offset: [0, -6, 0], rot: [-HALF, 0, 0], swing: -0.15 },
  { size: [4, 12, 4], uv: [0, 16], pivot: [-2, 6, 0], swing: 0.8 },
  { size: [4, 12, 4], uv: [16, 48], pivot: [2, 6, 0], swing: -0.8 }
]
const SKELETON_PARTS: Part[] = [
  { size: [8, 8, 8], uv: [0, 0], pivot: [0, 28, 0] },
  { size: [8, 12, 4], uv: [16, 16], pivot: [0, 18, 0] },
  { size: [2, 12, 2], uv: [40, 16], pivot: [-5, 24, 0], offset: [0, -6, 0], rot: [-HALF * 0.9, 0, 0], swing: 0.15 },
  { size: [2, 12, 2], uv: [40, 16], pivot: [5, 24, 0], offset: [0, -6, 0], rot: [-HALF * 0.9, 0, 0], swing: -0.15 },
  { size: [2, 12, 2], uv: [0, 16], pivot: [-2, 6, 0], swing: 0.8 },
  { size: [2, 12, 2], uv: [0, 16], pivot: [2, 6, 0], swing: -0.8 }
]
const SHEEP_PARTS: Part[] = [
  { size: [6, 6, 8], uv: [0, 0], pivot: [0, 19, 10] },
  { size: [8, 16, 6], uv: [28, 8], pivot: [0, 15, 0], rot: [-HALF, 0, 0] },
  ...legs4([4, 12, 4], [0, 16], 3, 6, 5, -7),
  { size: [6, 6, 6], uv: [0, 0], pivot: [0, 19, 9], inflate: 0.6, material: 1 },
  { size: [8, 16, 6], uv: [28, 8], pivot: [0, 15, 0], rot: [-HALF, 0, 0], inflate: 1.75, material: 1 }
]
const WOLF_PARTS: Part[] = [
  { size: [6, 6, 4], uv: [0, 0], pivot: [0, 10.5, 7.5] },
  { size: [3, 3, 4], uv: [0, 10], pivot: [0, 9.5, 11] },
  { size: [2, 2, 1], uv: [16, 14], pivot: [-2, 14.5, 7] },
  { size: [2, 2, 1], uv: [16, 14], pivot: [2, 14.5, 7] },
  { size: [8, 6, 7], uv: [21, 0], pivot: [0, 10, 3.5] },
  { size: [6, 9, 6], uv: [18, 14], pivot: [0, 10, -3], rot: [-HALF, 0, 0] },
  ...legs4([2, 8, 2], [0, 18], 1.5, 4, 2, -6, 0.75),
  { size: [2, 8, 2], uv: [9, 18], pivot: [0, 11, -7.5], offset: [0, -4, 0], rot: [0.9, 0, 0] }
]
const COLLAR: Part = { size: [7, 2, 7], uv: [36, 22], pivot: [0, 10, 4.5] }

// ---- content phase 10: townsfolk (head, nose, tunic, arms, legs, hat brim and crown, apron: unpainted parts are see-through)
const TOWN_PARTS: Part[] = [
  { size: [8, 8, 8], uv: [0, 0], pivot: [0, 28, 0] },
  { size: [2, 2, 1], uv: [32, 0], pivot: [0, 27, 4.5] },
  { size: [8, 12, 4], uv: [16, 16], pivot: [0, 18, 0] },
  { size: [4, 12, 4], uv: [40, 16], pivot: [-6, 24, 0], offset: [0, -6, 0], swing: 0.55 },
  { size: [4, 12, 4], uv: [40, 16], pivot: [6, 24, 0], offset: [0, -6, 0], swing: -0.55 },
  { size: [4, 12, 4], uv: [0, 16], pivot: [-2, 6, 0], swing: -0.7 },
  { size: [4, 12, 4], uv: [0, 16], pivot: [2, 6, 0], swing: 0.7 },
  { size: [10, 1, 10], uv: [0, 32], pivot: [0, 32.5, 0] },
  { size: [6, 3, 6], uv: [40, 32], pivot: [0, 34.5, 0] },
  { size: [8, 9, 1], uv: [0, 44], pivot: [0, 16.5, 2.5] }
]
/** hollow townsfolk reach forward like zombies */
const HOLLOW_PARTS: Part[] = TOWN_PARTS.map((p, i) => (i === 3 || i === 4 ? { ...p, rot: [-HALF * 0.9, 0, 0] as [number, number, number], swing: i === 3 ? 0.15 : -0.15 } : p))
/** raiders: a townsperson's build (no hat, no apron), then what they carry */
const RAIDER_BODY = TOWN_PARTS.slice(0, 7)
const BOW: Part = { size: [1, 12, 2], uv: [48, 32], pivot: [6, 24, 0], offset: [0, -11, 2.5], swing: -0.55 }
const BANNER: Part = { size: [6, 14, 1], uv: [0, 48], pivot: [0, 27, -2.5] }
/** a cart's tub: floor, two long sides, two ends, four wheels */
const CART_PARTS: Part[] = [
  { size: [14, 2, 18], uv: [0, 0], pivot: [0, 4, 0] },
  { size: [2, 8, 18], uv: [0, 20], pivot: [-7, 8, 0] },
  { size: [2, 8, 18], uv: [0, 20], pivot: [7, 8, 0] },
  { size: [12, 8, 2], uv: [64, 0], pivot: [0, 8, -8] },
  { size: [12, 8, 2], uv: [64, 0], pivot: [0, 8, 8] },
  ...[-1, 1].flatMap(sx => [-1, 1].map(sz => ({ size: [2, 4, 4] as [number, number, number], uv: [64, 12] as [number, number], pivot: [sx * 7.5, 2, sz * 5.5] as [number, number, number] })))
]
const ROBE_BODY: Part[] = [
  { size: [8, 8, 8], uv: [0, 0], pivot: [0, 28, 0] },
  { size: [2, 2, 1], uv: [32, 0], pivot: [0, 27, 4.5] },
  { size: [8, 22, 5], uv: [0, 16], pivot: [0, 13, 0] },
  { size: [4, 12, 4], uv: [32, 16], pivot: [-6, 24, 0], offset: [0, -6, 0], rot: [-0.35, 0, 0], swing: 0.2 },
  { size: [4, 12, 4], uv: [32, 16], pivot: [6, 24, 0], offset: [0, -6, 0], rot: [-0.35, 0, 0], swing: -0.2 }
]

export const MOB_MODELS: Record<string, MobModel> = {
  // zombie (64x64): arms stretched forward
  0: { texSize: [[64, 64]], parts: ZOMBIE_PARTS },
  // skeleton (64x32): thin limbs
  1: { texSize: [[64, 32]], parts: SKELETON_PARTS },
  // boomer (64x64): a swollen puffball under a broad cap, on four stubby legs
  2: {
    texSize: [[64, 64]],
    parts: [
      { size: [10, 11, 10], uv: [0, 0], pivot: [0, 11.5, 0] },
      { size: [12, 3, 12], uv: [0, 21], pivot: [0, 18.5, 0] },
      { size: [6, 2, 6], uv: [40, 0], pivot: [0, 21, 0] },
      ...legs4([3, 6, 3], [48, 21], 3, 3, 3, -3, 0.6)
    ]
  },
  // cow (64x32): body box is authored upright and laid down
  3: {
    texSize: [[64, 32]],
    parts: [
      { size: [8, 8, 6], uv: [0, 0], pivot: [0, 20, 9] },
      { size: [12, 18, 10], uv: [18, 4], pivot: [0, 17, -1], rot: [-HALF, 0, 0] },
      ...legs4([4, 12, 4], [0, 16], 4, 6, 6, -7)
    ]
  },
  // pig (64x32)
  4: {
    texSize: [[64, 32]],
    parts: [
      { size: [8, 8, 8], uv: [0, 0], pivot: [0, 12, 10] },
      { size: [4, 3, 1], uv: [16, 16], pivot: [0, 10, 14.5] },
      { size: [10, 16, 8], uv: [28, 8], pivot: [0, 10, 0], rot: [-HALF, 0, 0] },
      ...legs4([4, 6, 4], [0, 16], 3, 3, 5, -7, 0.8)
    ]
  },
  // sheep (64x32) + wool overlay (second material)
  5: { texSize: [[64, 32], [64, 32]], parts: SHEEP_PARTS },
  // a shorn sheep: the same, without its wool
  '5s': { texSize: [[64, 32]], parts: SHEEP_PARTS.slice(0, 6), painter: '5' },
  // chicken (64x32): lying body, head with beak and wattle, wings, thin legs
  6: {
    texSize: [[64, 32]],
    parts: [
      { size: [4, 6, 3], uv: [0, 0], pivot: [0, 10, 4] },
      { size: [4, 2, 2], uv: [14, 0], pivot: [0, 11, 6.5] },
      { size: [2, 2, 2], uv: [14, 4], pivot: [0, 8.5, 5.5] },
      { size: [6, 8, 6], uv: [0, 9], pivot: [0, 8, 0], rot: [-HALF, 0, 0] },
      { size: [1, 4, 6], uv: [24, 13], pivot: [-3.5, 9, 0] },
      { size: [1, 4, 6], uv: [24, 13], pivot: [3.5, 9, 0] },
      { size: [1, 5, 1], uv: [26, 0], pivot: [-1.5, 2.5, 0.5], swing: 0.9 },
      { size: [1, 5, 1], uv: [26, 0], pivot: [1.5, 2.5, 0.5], swing: -0.9 }
    ]
  },
  // deer (64x64): slender body on long legs, a long neck, ears, antlers, a white tail
  7: {
    texSize: [[64, 64]],
    parts: [
      { size: [8, 14, 8], uv: [0, 0], pivot: [0, 16, 0], rot: [-HALF, 0, 0] },
      { size: [4, 9, 4], uv: [32, 0], pivot: [0, 21, 6.5], offset: [0, 3, 0], rot: [0.45, 0, 0] },
      { size: [5, 5, 7], uv: [0, 22], pivot: [0, 26.5, 9.5] },
      { size: [1, 6, 1], uv: [48, 0], pivot: [-1.5, 29, 8], offset: [0, 3, 0], rot: [0, 0, 0.4] },
      { size: [1, 6, 1], uv: [48, 0], pivot: [1.5, 29, 8], offset: [0, 3, 0], rot: [0, 0, -0.4] },
      { size: [1, 3, 2], uv: [52, 0], pivot: [-3, 28, 8], rot: [0, 0, 0.7] },
      { size: [1, 3, 2], uv: [52, 0], pivot: [3, 28, 8], rot: [0, 0, -0.7] },
      ...legs4([3, 12, 3], [24, 22], 2.5, 6, 5.5, -5.5, 0.6),
      { size: [2, 3, 1], uv: [36, 22], pivot: [0, 19, -7.5] }
    ]
  },
  // wolf (64x32): wild; tamed with its red collar; tamed and sitting
  8: { texSize: [[64, 32]], parts: WOLF_PARTS },
  '8t': { texSize: [[64, 32]], parts: [...WOLF_PARTS, COLLAR], painter: '8' },
  '8ts': {
    texSize: [[64, 32]],
    painter: '8',
    parts: [
      ...WOLF_PARTS.slice(0, 5).map(p => ({ ...p, pivot: [p.pivot[0], p.pivot[1] + 2, p.pivot[2] - 1] as [number, number, number] })),
      { size: [6, 9, 6], uv: [18, 14], pivot: [0, 8.5, -2.5], rot: [-HALF + 0.75, 0, 0] },
      { size: [2, 8, 2], uv: [0, 18], pivot: [-1.5, 4, 1.5] },
      { size: [2, 8, 2], uv: [0, 18], pivot: [1.5, 4, 1.5] },
      { size: [2, 8, 2], uv: [0, 18], pivot: [-2.5, 2, -4.5], rot: [-HALF, 0, 0] },
      { size: [2, 8, 2], uv: [0, 18], pivot: [2.5, 2, -4.5], rot: [-HALF, 0, 0] },
      { size: [2, 8, 2], uv: [9, 18], pivot: [0, 2, -7], offset: [0, -4, 0], rot: [HALF + 0.3, 0, 0] },
      { ...COLLAR, pivot: [0, 12, 3.5] }
    ]
  },
  // spider (64x64): a big patterned abdomen, a smaller head with eyes, eight legs sweeping
  9: {
    texSize: [[64, 64]],
    parts: [
      { size: [10, 8, 12], uv: [0, 0], pivot: [0, 8, -6] },
      { size: [8, 6, 6], uv: [0, 20], pivot: [0, 7, 3] },
      ...[-1, 1].flatMap(side =>
        [3.5, 1.5, -0.5, -2.5].map((z, k) => ({
          size: [12, 2, 2] as [number, number, number],
          uv: [28, 20] as [number, number],
          pivot: [side * 3, 6, z] as [number, number, number],
          offset: [side * 6, 0, 0] as [number, number, number],
          rot: [0, side * (k - 1.5) * 0.35, side * -0.55] as [number, number, number],
          swing: (k % 2 ? 0.35 : -0.35) * side,
          swingY: true
        }))
      )
    ]
  },
  // gloop (128x64): a big jelly cube with a face; small gloop (64x32)
  10: { texSize: [[128, 64]], parts: [{ size: [24, 24, 24], uv: [0, 0], pivot: [0, 12, 0] }] },
  11: { texSize: [[64, 32]], parts: [{ size: [10, 10, 10], uv: [0, 0], pivot: [0, 5, 0] }] },
  // mummy: a zombie's shape, wrapped; frost skeleton: a skeleton's, iced over
  12: { texSize: [[64, 64]], parts: ZOMBIE_PARTS },
  13: { texSize: [[64, 32]], parts: SKELETON_PARTS },
  // ---- content phase 9: the Cinderlands
  // cinderwisp (64x32): a molten head over a white-hot core, four ember rods turning round it
  14: {
    texSize: [[64, 32]],
    glow: 0.9,
    parts: [
      { size: [8, 8, 8], uv: [0, 0], pivot: [0, 22, 0] },
      { size: [4, 8, 4], uv: [32, 0], pivot: [0, 13, 0] },
      { size: [2, 9, 2], uv: [48, 0], pivot: [5, 12, 0], rot: [0, 0, 0.25] },
      { size: [2, 9, 2], uv: [48, 0], pivot: [-5, 12, 0], rot: [0, 0, -0.25] },
      { size: [2, 9, 2], uv: [48, 0], pivot: [0, 12, 5], rot: [-0.25, 0, 0] },
      { size: [2, 9, 2], uv: [48, 0], pivot: [0, 12, -5], rot: [0.25, 0, 0] }
    ]
  },
  // wailer (256x64): a huge pale drifting jelly with a sad face; tentacles trail under it
  15: {
    texSize: [[256, 64]],
    glow: 0.3,
    parts: [
      { size: [32, 32, 32], uv: [0, 0], pivot: [0, 26, 0] },
      ...[-10, 0, 10].flatMap(x =>
        [-10, 0, 10].map((z, k) => ({
          size: [2, 10, 2] as [number, number, number],
          uv: [128, 0] as [number, number],
          pivot: [x, 10, z] as [number, number, number],
          offset: [0, -5, 0] as [number, number, number],
          swing: (k + x / 10) % 2 ? 0.25 : -0.25
        }))
      )
    ]
  },
  // ember gloops: crusted magma cubes with glowing cracks
  16: { texSize: [[128, 64]], glow: 0.55, parts: [{ size: [24, 24, 24], uv: [0, 0], pivot: [0, 12, 0] }] },
  17: { texSize: [[64, 32]], glow: 0.55, painter: '16', parts: [{ size: [10, 10, 10], uv: [0, 0], pivot: [0, 5, 0] }] },
  // ashen husk: a burnt figure (a zombie's shape)
  18: { texSize: [[64, 64]], glow: 0.12, parts: ZOMBIE_PARTS },
  // ---- content phase 10: townsfolk and raiders
  // townsfolk (14 skins of 64x64: no work, then each profession's clothes, hat and apron)
  19: { texSize: [[64 * 14, 64]], variants: 14, parts: TOWN_PARTS },
  // hollow townsfolk: the same clothes, rotten, reaching
  20: { texSize: [[64 * 14, 64]], variants: 14, parts: HOLLOW_PARTS },
  // marauder: grey-faced, a dark coat, a bow; a captain carries a banner on its back
  21: { texSize: [[64, 64]], parts: [...RAIDER_BODY, BOW] },
  '21c': { texSize: [[64, 64]], parts: [...RAIDER_BODY, BOW, BANNER], painter: '21' },
  // brute: a red-brown coat and an axe
  22: {
    texSize: [[64, 64]],
    parts: [
      ...RAIDER_BODY,
      { size: [1, 13, 1], uv: [48, 32], pivot: [-6, 24, 0], offset: [0, -11, 3.5], swing: 0.55 },
      { size: [1, 5, 4], uv: [32, 48], pivot: [-6, 24, 0], offset: [0, -6.5, 5.5], swing: 0.55 }
    ]
  },
  // hexer: a long black robe with gold, arms raised to cast
  23: { texSize: [[64, 64]], parts: ROBE_BODY },
  // hag (128x64): a purple robe, a long warty nose, a tall crooked hat
  24: {
    texSize: [[128, 64]],
    parts: [
      ROBE_BODY[0],
      { size: [2, 2, 3], uv: [32, 0], pivot: [0, 26.5, 5.5] },
      ROBE_BODY[2],
      ROBE_BODY[3],
      ROBE_BODY[4],
      { size: [12, 1, 12], uv: [0, 44], pivot: [0, 32.5, 0] },
      { size: [7, 4, 7], uv: [64, 0], pivot: [0, 35, 0] },
      { size: [5, 4, 5], uv: [64, 12], pivot: [0, 39, -0.6], rot: [-0.12, 0, 0] },
      { size: [3, 3, 3], uv: [64, 24], pivot: [0, 42.3, -1.6], rot: [-0.3, 0, 0] }
    ]
  },
  // tusker (128x128): a hulking beast with tusks and swept-back horns on four thick legs
  25: {
    texSize: [[128, 128]],
    parts: [
      { size: [20, 18, 30], uv: [0, 0], pivot: [0, 21, 0] },
      { size: [12, 12, 12], uv: [0, 48], pivot: [0, 21, 20] },
      { size: [2, 8, 2], uv: [48, 48], pivot: [-4.5, 16, 25], offset: [0, 3, 0], rot: [0.7, 0, 0] },
      { size: [2, 8, 2], uv: [48, 48], pivot: [4.5, 16, 25], offset: [0, 3, 0], rot: [0.7, 0, 0] },
      { size: [3, 3, 10], uv: [56, 48], pivot: [-6, 26, 18], offset: [0, 0, -4], rot: [0.5, 0, 0] },
      { size: [3, 3, 10], uv: [56, 48], pivot: [6, 26, 18], offset: [0, 0, -4], rot: [0.5, 0, 0] },
      ...legs4([8, 12, 8], [0, 72], 6, 6, 10, -10, 0.55)
    ]
  },
  // the peddler: a townsperson's build in a traveller's blue, a wide hat, a satchel
  26: { texSize: [[64, 64]], parts: TOWN_PARTS },
  // ---- content phase 11: carts (128x64): an iron tub on four wheels; with a chest, with a funnel
  27: { texSize: [[128, 64]], parts: CART_PARTS },
  28: { texSize: [[128, 64]], painter: '27', parts: [...CART_PARTS, { size: [12, 12, 12], uv: [64, 24], pivot: [0, 10, 0] }] },
  29: { texSize: [[128, 64]], painter: '27', parts: [...CART_PARTS, { size: [14, 6, 14], uv: [64, 24], pivot: [0, 14, 0] }, { size: [8, 5, 8], uv: [64, 48], pivot: [0, 8.5, 0] }] },
  // ---- content phase 12
  // voidstalker (64x64): very tall and thin, long arms and legs, violet eyes
  30: {
    texSize: [[64, 64]],
    parts: [
      { size: [8, 8, 8], uv: [0, 0], pivot: [0, 42, 0] },
      { size: [8, 12, 4], uv: [32, 0], pivot: [0, 32, 0] },
      { size: [2, 28, 2], uv: [56, 0], pivot: [-5, 38, 0], offset: [0, -14, 0], swing: 0.4 },
      { size: [2, 28, 2], uv: [56, 0], pivot: [5, 38, 0], offset: [0, -14, 0], swing: -0.4 },
      { size: [2, 26, 2], uv: [0, 16], pivot: [-2, 26, 0], offset: [0, -13, 0], swing: -0.5 },
      { size: [2, 26, 2], uv: [0, 16], pivot: [2, 26, 0], offset: [0, -13, 0], swing: 0.5 }
    ]
  },
  // the Void Wyrm (256x128): a long body, neck, head with jaw, a two-part tail, wide wings; it glows faintly
  31: {
    texSize: [[256, 128]],
    glow: 0.25,
    parts: [
      { size: [14, 12, 34], uv: [0, 0], pivot: [0, 12, 0] },
      { size: [6, 6, 14], uv: [96, 0], pivot: [0, 14, 23] },
      { size: [10, 8, 14], uv: [136, 0], pivot: [0, 15, 36] },
      { size: [8, 3, 12], uv: [136, 24], pivot: [0, 10, 37] },
      { size: [6, 6, 16], uv: [184, 0], pivot: [0, 12, -25] },
      { size: [4, 4, 16], uv: [184, 24], pivot: [0, 12, -41] },
      { size: [30, 2, 18], uv: [0, 48], pivot: [-21, 17, 2], rot: [0, 0, 0.18] },
      { size: [30, 2, 18], uv: [0, 48], pivot: [21, 17, 2], rot: [0, 0, -0.18] }
    ]
  },
  // the Ashen Revenant (64x64): three burnt skulls on a shoulder bar over a spine, ember eyes
  32: {
    texSize: [[64, 64]],
    glow: 0.15,
    parts: [
      { size: [8, 8, 8], uv: [0, 0], pivot: [0, 38, 0] },
      { size: [6, 6, 6], uv: [32, 0], pivot: [-9, 33, 0] },
      { size: [6, 6, 6], uv: [32, 0], pivot: [9, 33, 0] },
      { size: [20, 3, 6], uv: [0, 16], pivot: [0, 30, 0] },
      { size: [3, 14, 3], uv: [52, 16], pivot: [0, 22, 0] },
      { size: [3, 10, 3], uv: [52, 36], pivot: [0, 10, 0], offset: [0, 0, 0], rot: [0.3, 0, 0] }
    ]
  }
}

/** which model draws a mob: its type, or a variant for its state */
export const modelKey = (type: number, flags: number) => {
  if (type === 5 && flags & FLAG_SHEARED) return '5s'
  if (type === 8 && flags & FLAG_TAMED) return flags & FLAG_SITTING ? '8ts' : '8t'
  if (type === 21 && flags & FLAG_CAPTAIN) return '21c'
  return String(type)
}

const skinTexture = (canvas: HTMLCanvasElement) => {
  const t = new THREE.CanvasTexture(canvas)
  t.magFilter = THREE.NearestFilter
  t.minFilter = THREE.NearestFilter
  t.generateMipmaps = false
  t.flipY = false
  return t
}

/** the walk in the vertex shader: parts turn about their hinge by sin(phase) * swing * amplitude */
const addWalk = (m: THREE.MeshLambertMaterial) => {
  m.onBeforeCompile = shader => {
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
attribute float aSwing;
attribute vec4 aHinge;
attribute vec3 aWalk;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
if (aSwing != 0.0) {
  float a = sin(aWalk.x) * aSwing * aWalk.y;
  float c = cos(a);
  float s = sin(a);
  vec3 q = transformed - aHinge.xyz;
  if (aHinge.w > 0.5) q = vec3(q.x * c + q.z * s, q.y, -q.x * s + q.z * c);
  else q = vec3(q.x, q.y * c - q.z * s, q.y * s + q.z * c);
  transformed = aHinge.xyz + q;
}`
      )
      // a skin column per instance (townsfolk professions); 0 for everyone else
      .replace(
        '#include <uv_vertex>',
        `#include <uv_vertex>
#ifdef USE_UV
vUv.x += aWalk.z;
#endif`
      )
  }
  // one compiled program for every mob material
  m.customProgramCacheKey = () => 'mob-walk'
}

/** Merged geometry + material(s) for one model. Built once per model. */
export const buildMobModel = (key: string) => {
  const model = MOB_MODELS[key]
  // parts sorted by material, then ONE group per material: three r137's mergeBufferGeometries(useGroups)
  // numbers groups by part (not by material), which drew only the first parts of a two-skin model (the
  // sheep) and made a ray that reached it throw (no material for group 2+): it could not be hit
  const parts = model.parts.map((p, i) => ({ p, i, mi: p.material ?? 0 })).sort((a, b) => a.mi - b.mi || a.i - b.i)
  const geos = parts.map(({ p, mi }) => boxGeometry(p, model.texSize[mi][0], model.texSize[mi][1]))
  const merged = mergeBufferGeometries(geos, false)
  merged.clearGroups()
  if (model.texSize.length > 1) {
    let start = 0
    for (let k = 0; k < parts.length; ) {
      const mi = parts[k].mi
      let count = 0
      for (; k < parts.length && parts[k].mi === mi; k++) count += geos[k].index ? geos[k].index!.count : geos[k].getAttribute('position').count
      merged.addGroup(start, count, mi)
      start += count
    }
  }
  for (const g of geos) g.dispose()
  const materials = paintMobSkins(model.painter ?? key, model.parts, model.texSize, model.variants ?? 1).map(canvas => {
    const m = new THREE.MeshLambertMaterial({ map: skinTexture(canvas), alphaTest: 0.5, side: THREE.DoubleSide })
    // fire creatures light themselves (the skin is its own emissive map)
    if (model.glow) {
      m.emissive.setScalar(model.glow)
      m.emissiveMap = m.map
    }
    addWalk(m)
    return m
  })
  return { geometry: merged, material: materials.length === 1 ? materials[0] : materials }
}
