/**
 * Terrain shader: texture x (tint * face shade * AO) x light, where light is
 * max(sky light * daylight, warm block light) through a Minecraft-like curve.
 * No scene lights are used for terrain, so day / night is one uniform.
 */
import * as THREE from 'three'
import { atlasTexture } from './atlas'

const vertexShader = /* glsl */ `
attribute vec2 uvp;
attribute vec3 tint;
attribute vec2 light;
uniform float uSky;
uniform vec3 uSkyColor;
varying vec2 vUv;
varying vec3 vColor;
#include <fog_pars_vertex>
void main() {
  vUv = uvp * (1.0 / 4096.0);
  float s = light.x * uSky;
  vec3 l = max(vec3(s) * uSkyColor, vec3(light.y) * vec3(1.0, 0.93, 0.82));
  vec3 curve = mix(l / (4.0 - 3.0 * l), l, 0.55);
  vColor = tint * max(curve, vec3(0.05));
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}
`

const fragmentShader = /* glsl */ `
uniform sampler2D map;
varying vec2 vUv;
varying vec3 vColor;
#include <fog_pars_fragment>
void main() {
  vec4 t = texture2D(map, vUv);
  #ifdef WATER
    gl_FragColor = vec4(t.rgb * vColor, 0.78);
  #else
    if (t.a < 0.5) discard;
    gl_FragColor = vec4(t.rgb * vColor, 1.0);
  #endif
  #include <fog_fragment>
}
`

/** shared by both materials: one write updates all terrain */
export const terrainUniforms: { [k: string]: THREE.IUniform } = {
  ...THREE.UniformsUtils.merge([THREE.UniformsLib.fog]),
  map: { value: atlasTexture },
  uSky: { value: 1 },
  uSkyColor: { value: new THREE.Color(1, 1, 1) }
}

export const opaqueMaterial = new THREE.ShaderMaterial({
  uniforms: terrainUniforms,
  vertexShader,
  fragmentShader,
  fog: true
})

export const waterMaterial = new THREE.ShaderMaterial({
  uniforms: terrainUniforms,
  vertexShader,
  fragmentShader,
  fog: true,
  transparent: true,
  depthWrite: false,
  side: THREE.DoubleSide,
  defines: { WATER: 1 }
})
