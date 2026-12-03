/**
 * Terrain shader: texture x (tint * face shade * AO) x light, where light is
 * max(sky light * daylight, warm block light) through a Minecraft-like curve.
 * No scene lights are used for terrain, so day / night is one uniform.
 */
import * as THREE from 'three'
import { atlasTexture } from './atlas'
import { ATLAS_TILES } from './mesher'

/** packed uvs: 256 units per tile (16 texels x 16) */
const UV_SCALE = (1 / (ATLAS_TILES * 256)).toFixed(10)
/** a tile without its 2-unit insets on both sides, in texture space (greedy quads wrap inside it) */
const SPAN = ((256 - 4) / (ATLAS_TILES * 256)).toFixed(10)

const vertexShader = /* glsl */ `
attribute vec2 uvp;
attribute vec2 rep;
attribute float kind;
attribute vec3 tint;
/** plants (grass, flowers, crops) shrink away from this distance (blocks; the quality preset sets it) */
uniform float uPlantFar;
attribute vec2 light;
uniform float uSky;
uniform vec3 uSkyColor;
uniform vec3 uAmbient;
varying vec2 vUv;
varying vec2 vRep;
varying vec3 vColor;
#include <fog_pars_vertex>
void main() {
  vUv = uvp * ${UV_SCALE};
  vRep = rep;
  float s = light.x * uSky;
  vec3 l = max(vec3(s) * uSkyColor, vec3(light.y) * vec3(1.0, 0.93, 0.82));
  vec3 curve = mix(l / (4.0 - 3.0 * l), l, 0.55);
  // uAmbient: the least light anywhere (the Cinderlands' glow, Night Sight)
  vColor = tint * max(curve, max(vec3(0.05), uAmbient));
  // a plant past uPlantFar shrinks into its block's foot (no pixels at all), growing back over 3 blocks;
  // the whole plant decides together (its block, not each corner)
  vec3 p = position;
  if (kind > 0.5 && kind < 1.5) {
    vec3 foot = floor((position - 0.5) / 16.0) * 16.0 + vec3(8.0, 0.0, 8.0);
    float d = length((modelViewMatrix * vec4(foot, 1.0)).xyz);
    p = foot + (position - foot) * clamp((uPlantFar - d) / 3.0, 0.0, 1.0);
  }
  vec4 mvPosition = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}
`

const fragmentShader = /* glsl */ `
uniform sampler2D map;
varying vec2 vUv;
varying vec2 vRep;
varying vec3 vColor;
#include <fog_pars_fragment>
// colour grade (a few multiplies, no extra pass): saturation up, a soft S-curve, sunlit warmth
vec3 grade(vec3 c) {
  float l = dot(c, vec3(0.299, 0.587, 0.114));
  c = max(mix(vec3(l), c, 1.18), 0.0);
  c = mix(c, c * c * (3.0 - 2.0 * c), 0.22);
  return c * mix(vec3(1.0), vec3(1.04, 1.0, 0.95), clamp(l * 1.6 - 0.4, 0.0, 1.0));
}
void main() {
  // a greedy quad repeats its tile once per block (vUv is the tile's corner there)
  vec2 uv = vUv;
  if (vRep.x + vRep.y > 0.0) uv += fract(vRep) * ${SPAN};
  vec4 t = texture2D(map, uv);
  #ifdef WATER
    gl_FragColor = vec4(grade(t.rgb * vColor), 0.78);
  #else
    // only see-through tiles test alpha (the solid mesh has no discard: the GPU skips hidden pixels early)
    #ifdef CUTOUT
      if (t.a < 0.5) discard;
    #endif
    gl_FragColor = vec4(grade(t.rgb * vColor), 1.0);
  #endif
  #include <fog_fragment>
}
`

/** shared by both materials: one write updates all terrain */
export const terrainUniforms: { [k: string]: THREE.IUniform } = {
  ...THREE.UniformsUtils.merge([THREE.UniformsLib.fog]),
  map: { value: atlasTexture },
  uSky: { value: 1 },
  uSkyColor: { value: new THREE.Color(1, 1, 1) },
  uAmbient: { value: new THREE.Color(0, 0, 0) },
  uPlantFar: { value: 64 }
}

export const opaqueMaterial = new THREE.ShaderMaterial({
  uniforms: terrainUniforms,
  vertexShader,
  fragmentShader,
  fog: true
})

/** leaves, plants, glass, panes, doors, ladders, rails...: the same shader with the alpha test */
export const cutoutMaterial = new THREE.ShaderMaterial({
  uniforms: terrainUniforms,
  vertexShader,
  fragmentShader,
  fog: true,
  defines: { CUTOUT: 1 }
})

/**
 * Water: drawn from the side the camera sees (`setWaterView`): the faces' fronts from above, their
 * backs with the eye under water (the surface seen from below). Not DoubleSide: three.js draws a
 * transparent DoubleSide mesh twice a frame (backs, then fronts) and re-checks its shader program
 * before each pass; with a sea in view that was a quarter of a slow phone's frame.
 */
export const waterMaterial = new THREE.ShaderMaterial({
  uniforms: terrainUniforms,
  vertexShader,
  fragmentShader,
  fog: true,
  transparent: true,
  depthWrite: false,
  side: THREE.FrontSide,
  defines: { WATER: 1 }
})

/** the eye went under water or came out: water shows the other side of its faces (changes only then) */
export const setWaterView = (underwater: boolean) => {
  const side = underwater ? THREE.BackSide : THREE.FrontSide
  if (waterMaterial.side === side) return
  waterMaterial.side = side
  waterMaterial.needsUpdate = true
}
