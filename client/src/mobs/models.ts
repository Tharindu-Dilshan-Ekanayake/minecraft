/**
 * Minecraft-style box models for mobs, built from the entity textures with
 * the standard Minecraft box UV layout, merged into ONE geometry per mob
 * type so every mob of a type is a single instanced draw call.
 *
 * Coordinates: pixels (16 px = 1 block), y up from the ground, +z forward.
 */
import * as THREE from 'three'
import { mergeBufferGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils'

import zombieTex from '../static/textures/entity/zombie/zombie.png'
import skeletonTex from '../static/textures/entity/skeleton/skeleton.png'
import creeperTex from '../static/textures/entity/creeper/creeper.png'
import cowTex from '../static/textures/entity/cow/cow.png'
import pigTex from '../static/textures/entity/pig/pig.png'
import sheepTex from '../static/textures/entity/sheep/sheep.png'
import sheepFurTex from '../static/textures/entity/sheep/sheep_fur.png'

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
}

export type MobModel = {
  textures: string[]
  texSize: [number, number][]
  parts: Part[]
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
  return geo
}

const HALF = Math.PI / 2

export const MOB_MODELS: Record<number, MobModel> = {
  // zombie (64x64): arms stretched forward
  0: {
    textures: [zombieTex],
    texSize: [[64, 64]],
    parts: [
      { size: [8, 8, 8], uv: [0, 0], pivot: [0, 28, 0] },
      { size: [8, 12, 4], uv: [16, 16], pivot: [0, 18, 0] },
      { size: [4, 12, 4], uv: [40, 16], pivot: [-6, 24, 0], offset: [0, -6, 0], rot: [-HALF, 0, 0] },
      { size: [4, 12, 4], uv: [32, 48], pivot: [6, 24, 0], offset: [0, -6, 0], rot: [-HALF, 0, 0] },
      { size: [4, 12, 4], uv: [0, 16], pivot: [-2, 6, 0] },
      { size: [4, 12, 4], uv: [16, 48], pivot: [2, 6, 0] }
    ]
  },
  // skeleton (64x32): thin limbs
  1: {
    textures: [skeletonTex],
    texSize: [[64, 32]],
    parts: [
      { size: [8, 8, 8], uv: [0, 0], pivot: [0, 28, 0] },
      { size: [8, 12, 4], uv: [16, 16], pivot: [0, 18, 0] },
      { size: [2, 12, 2], uv: [40, 16], pivot: [-5, 24, 0], offset: [0, -6, 0], rot: [-HALF * 0.9, 0, 0] },
      { size: [2, 12, 2], uv: [40, 16], pivot: [5, 24, 0], offset: [0, -6, 0], rot: [-HALF * 0.9, 0, 0] },
      { size: [2, 12, 2], uv: [0, 16], pivot: [-2, 6, 0] },
      { size: [2, 12, 2], uv: [0, 16], pivot: [2, 6, 0] }
    ]
  },
  // creeper (64x32)
  2: {
    textures: [creeperTex],
    texSize: [[64, 32]],
    parts: [
      { size: [8, 8, 8], uv: [0, 0], pivot: [0, 22, 0] },
      { size: [8, 12, 4], uv: [16, 16], pivot: [0, 12, 0] },
      { size: [4, 6, 4], uv: [0, 16], pivot: [-2, 3, 4] },
      { size: [4, 6, 4], uv: [0, 16], pivot: [2, 3, 4] },
      { size: [4, 6, 4], uv: [0, 16], pivot: [-2, 3, -4] },
      { size: [4, 6, 4], uv: [0, 16], pivot: [2, 3, -4] }
    ]
  },
  // cow (64x32): body box is authored upright and laid down
  3: {
    textures: [cowTex],
    texSize: [[64, 32]],
    parts: [
      { size: [8, 8, 6], uv: [0, 0], pivot: [0, 20, 9] },
      { size: [12, 18, 10], uv: [18, 4], pivot: [0, 17, -1], rot: [-HALF, 0, 0] },
      { size: [4, 12, 4], uv: [0, 16], pivot: [-4, 6, 6] },
      { size: [4, 12, 4], uv: [0, 16], pivot: [4, 6, 6] },
      { size: [4, 12, 4], uv: [0, 16], pivot: [-4, 6, -7] },
      { size: [4, 12, 4], uv: [0, 16], pivot: [4, 6, -7] }
    ]
  },
  // pig (64x32)
  4: {
    textures: [pigTex],
    texSize: [[64, 32]],
    parts: [
      { size: [8, 8, 8], uv: [0, 0], pivot: [0, 12, 10] },
      { size: [4, 3, 1], uv: [16, 16], pivot: [0, 10, 14.5] },
      { size: [10, 16, 8], uv: [28, 8], pivot: [0, 10, 0], rot: [-HALF, 0, 0] },
      { size: [4, 6, 4], uv: [0, 16], pivot: [-3, 3, 5] },
      { size: [4, 6, 4], uv: [0, 16], pivot: [3, 3, 5] },
      { size: [4, 6, 4], uv: [0, 16], pivot: [-3, 3, -7] },
      { size: [4, 6, 4], uv: [0, 16], pivot: [3, 3, -7] }
    ]
  },
  // sheep (64x32) + wool overlay (second material)
  5: {
    textures: [sheepTex, sheepFurTex],
    texSize: [
      [64, 32],
      [64, 32]
    ],
    parts: [
      { size: [6, 6, 8], uv: [0, 0], pivot: [0, 19, 10] },
      { size: [8, 16, 6], uv: [28, 8], pivot: [0, 15, 0], rot: [-HALF, 0, 0] },
      { size: [4, 12, 4], uv: [0, 16], pivot: [-3, 6, 5] },
      { size: [4, 12, 4], uv: [0, 16], pivot: [3, 6, 5] },
      { size: [4, 12, 4], uv: [0, 16], pivot: [-3, 6, -7] },
      { size: [4, 12, 4], uv: [0, 16], pivot: [3, 6, -7] },
      { size: [6, 6, 6], uv: [0, 0], pivot: [0, 19, 9], inflate: 0.6, material: 1 },
      { size: [8, 16, 6], uv: [28, 8], pivot: [0, 15, 0], rot: [-HALF, 0, 0], inflate: 1.75, material: 1 }
    ]
  }
}

const loader = new THREE.TextureLoader()

const loadTex = (url: string) => {
  const t = loader.load(url)
  t.magFilter = THREE.NearestFilter
  t.minFilter = THREE.NearestFilter
  t.flipY = false
  return t
}

/** Merged geometry + material(s) for one mob type. Built once per type. */
export const buildMobModel = (type: number) => {
  const model = MOB_MODELS[type]
  const geos = model.parts.map(p => {
    const mi = p.material ?? 0
    const g = boxGeometry(p, model.texSize[mi][0], model.texSize[mi][1])
    // mergeBufferGeometries(useGroups) takes the material index from each geometry's groups
    g.clearGroups()
    g.addGroup(0, Infinity, mi)
    return g
  })
  const merged = mergeBufferGeometries(geos, true)
  for (const g of geos) g.dispose()
  const materials = model.textures.map(
    url => new THREE.MeshLambertMaterial({ map: loadTex(url), alphaTest: 0.5, side: THREE.DoubleSide })
  )
  return { geometry: merged, material: materials.length === 1 ? materials[0] : materials }
}
