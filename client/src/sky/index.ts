/**
 * Day / night: sky and fog colour, terrain daylight, entity lights, sun,
 * moon, stars and clouds. Five draw calls at most (sun, moon, stars, clouds);
 * clouds are skipped on the LOW preset. No allocation per frame.
 */
import * as THREE from 'three'
import { terrainUniforms } from '../voxel/material'
import { daylight, dayPhase, sunHeight } from '../../../server/src/sim/time.ts'
import { perlin } from '../../../server/src/sim/noise.ts'
import { quality } from '../bloxity/quality'

const DAY_SKY = new THREE.Color(0x87ceeb)
const NIGHT_SKY = new THREE.Color(0x04060e)
const SUNSET_SKY = new THREE.Color(0xe8894e)
const WATER_FOG = new THREE.Color(0x173a8a)
const LAVA_FOG = new THREE.Color(0xb8400c)
const DAY_LIGHT = new THREE.Color(1, 1, 1)
const NIGHT_LIGHT = new THREE.Color(0.72, 0.8, 1)
const DUSK_LIGHT = new THREE.Color(1, 0.82, 0.66)

const CLOUD_CELL = 12
const CLOUD_RANGE = 20 // cells each way
const CLOUD_Y = 112
const MAX_CLOUDS = 700

const squareTexture = (inner: string, outer: string, moon: boolean) => {
  const c = document.createElement('canvas')
  c.width = 32
  c.height = 32
  const g = c.getContext('2d')!
  g.fillStyle = outer
  g.fillRect(4, 4, 24, 24)
  g.fillStyle = inner
  g.fillRect(8, 8, 16, 16)
  if (moon) {
    g.fillStyle = 'rgba(120,130,150,0.6)'
    g.fillRect(10, 11, 4, 4)
    g.fillRect(17, 17, 5, 3)
    g.fillRect(15, 10, 2, 2)
  }
  const t = new THREE.CanvasTexture(c)
  t.magFilter = THREE.NearestFilter
  t.minFilter = THREE.NearestFilter
  t.generateMipmaps = false
  return t
}

export type EyeMedium = 'air' | 'water' | 'lava'

export default class Sky {
  constructor(scene: THREE.Scene, camera: THREE.PerspectiveCamera, ambient: THREE.AmbientLight, sun: THREE.DirectionalLight) {
    this.scene = scene
    this.camera = camera
    this.ambient = ambient
    this.sunLight = sun
    this.background = new THREE.Color().copy(DAY_SKY)
    scene.background = this.background
    this.fog = new THREE.Fog(this.background.getHex(), 40, 64)
    scene.fog = this.fog

    const sunMat = new THREE.MeshBasicMaterial({ map: squareTexture('#fffbe0', '#ffe27a', false), transparent: true, fog: false, depthWrite: false })
    const moonMat = new THREE.MeshBasicMaterial({ map: squareTexture('#e6ebf5', '#b9c2d6', true), transparent: true, fog: false, depthWrite: false })
    this.sun = new THREE.Mesh(new THREE.PlaneGeometry(70, 70), sunMat)
    this.moon = new THREE.Mesh(new THREE.PlaneGeometry(50, 50), moonMat)
    this.sun.renderOrder = -2
    this.moon.renderOrder = -2
    scene.add(this.sun, this.moon)

    // stars: fixed points on a sphere that turns with the sky
    const n = 450
    const pos = new Float32Array(n * 3)
    let s = 99991
    const rnd = () => {
      s = (s * 16807) % 2147483647
      return s / 2147483647
    }
    for (let i = 0; i < n; i++) {
      const u = rnd() * 2 - 1
      const a = rnd() * Math.PI * 2
      const r = Math.sqrt(1 - u * u)
      pos[i * 3] = r * Math.cos(a) * 300
      pos[i * 3 + 1] = u * 300
      pos[i * 3 + 2] = r * Math.sin(a) * 300
    }
    const sg = new THREE.BufferGeometry()
    sg.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    this.starMaterial = new THREE.PointsMaterial({ color: 0xffffff, size: 1.6, sizeAttenuation: false, transparent: true, fog: false, depthWrite: false })
    this.stars = new THREE.Points(sg, this.starMaterial)
    this.stars.renderOrder = -3
    this.stars.frustumCulled = false
    scene.add(this.stars)

    this.cloudMaterial = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.82, fog: false, depthWrite: false })
    // flat cloud cells (Java's fast clouds): no overlapping faces, so no seams
    const cloudGeo = new THREE.PlaneGeometry(CLOUD_CELL, CLOUD_CELL)
    cloudGeo.rotateX(-Math.PI / 2)
    this.cloudMaterial.side = THREE.DoubleSide
    this.clouds = new THREE.InstancedMesh(cloudGeo, this.cloudMaterial, MAX_CLOUDS)
    this.clouds.count = 0
    this.clouds.frustumCulled = false
    this.clouds.renderOrder = -1
    scene.add(this.clouds)
  }

  scene: THREE.Scene
  camera: THREE.PerspectiveCamera
  ambient: THREE.AmbientLight
  sunLight: THREE.DirectionalLight
  background: THREE.Color
  fog: THREE.Fog
  sun: THREE.Mesh
  moon: THREE.Mesh
  stars: THREE.Points
  starMaterial: THREE.PointsMaterial
  clouds: THREE.InstancedMesh
  cloudMaterial: THREE.MeshBasicMaterial
  daylight = 1
  private cloudKey = ''
  private cloudDummy = new THREE.Object3D()

  /** time = world seconds; radius = render distance in chunks */
  update(time: number, radius: number, eye: EyeMedium) {
    const d = daylight(time)
    this.daylight = d
    const phase = dayPhase(time)
    const angle = phase * Math.PI * 2
    const h = sunHeight(time)
    // warm tint when the sun is near the horizon
    const dusk = Math.max(0, 1 - Math.abs(h) * 4) * (d > 0.02 && d < 0.98 ? 1 : 0.5)

    // sky colour
    this.background.copy(NIGHT_SKY).lerp(DAY_SKY, d)
    if (dusk > 0) this.background.lerp(SUNSET_SKY, dusk * 0.55)

    // terrain light
    terrainUniforms.uSky.value = 0.26 + 0.74 * d
    const lightCol = terrainUniforms.uSkyColor.value as THREE.Color
    lightCol.copy(NIGHT_LIGHT).lerp(DAY_LIGHT, d)
    if (dusk > 0) lightCol.lerp(DUSK_LIGHT, dusk * 0.6)

    // entity lights (mobs, players, items)
    this.ambient.intensity = 0.3 + 0.5 * d
    this.sunLight.intensity = 0.15 + 0.6 * d
    this.sunLight.position.set(Math.cos(angle) * 100, Math.max(0.2, Math.abs(Math.sin(angle))) * 100, 30)

    // fog
    if (eye === 'water') {
      this.fog.color.copy(WATER_FOG).multiplyScalar(0.3 + 0.7 * d)
      this.fog.near = 0.5
      this.fog.far = 14
      this.background.copy(this.fog.color)
    } else if (eye === 'lava') {
      this.fog.color.copy(LAVA_FOG)
      this.fog.near = 0.1
      this.fog.far = 2.5
      this.background.copy(this.fog.color)
    } else {
      this.fog.color.copy(this.background)
      this.fog.far = Math.max(24, radius * 16 - 2)
      this.fog.near = this.fog.far * 0.6
    }

    // sun, moon, stars follow the camera
    const cam = this.camera.position
    const dx = Math.cos(angle)
    const dy = Math.sin(angle)
    this.sun.position.set(cam.x + dx * 320, cam.y + dy * 320, cam.z)
    this.moon.position.set(cam.x - dx * 320, cam.y - dy * 320, cam.z)
    this.sun.lookAt(cam)
    this.moon.lookAt(cam)
    this.sun.visible = eye === 'air' && dy > -0.2
    this.moon.visible = eye === 'air' && dy < 0.2
    const starAlpha = Math.max(0, 1 - d * 1.4)
    this.starMaterial.opacity = starAlpha
    this.stars.visible = eye === 'air' && starAlpha > 0.02
    this.stars.position.copy(cam)
    this.stars.rotation.set(0, 0, angle)

    // clouds drift east; hidden on LOW
    const showClouds = quality.get().name !== 'LOW' && eye === 'air'
    this.clouds.visible = showClouds
    if (showClouds) {
      this.cloudMaterial.color.setScalar(0.1 + 0.9 * d)
      if (dusk > 0) this.cloudMaterial.color.lerp(SUNSET_SKY, dusk * 0.35)
      this.layoutClouds(time)
    }
  }

  private layoutClouds(time: number) {
    const drift = time * 0.5
    const cam = this.camera.position
    const ocx = Math.floor((cam.x - drift) / CLOUD_CELL)
    const ocz = Math.floor(cam.z / CLOUD_CELL)
    const key = `${ocx},${ocz}`
    // re-layout when crossing a cell; in between only the drift moves
    if (key !== this.cloudKey) {
      this.cloudKey = key
      let n = 0
      const dummy = this.cloudDummy
      for (let gz = -CLOUD_RANGE; gz <= CLOUD_RANGE; gz++)
        for (let gx = -CLOUD_RANGE; gx <= CLOUD_RANGE; gx++) {
          if (n >= MAX_CLOUDS) break
          const cx = ocx + gx
          const cz = ocz + gz
          if (perlin(cx / 5.3, cz / 5.3, 3.71) < 0.18) continue
          dummy.position.set(cx * CLOUD_CELL + CLOUD_CELL / 2, CLOUD_Y, cz * CLOUD_CELL + CLOUD_CELL / 2)
          dummy.updateMatrix()
          this.clouds.setMatrixAt(n++, dummy.matrix)
        }
      this.clouds.count = n
      this.clouds.instanceMatrix.needsUpdate = true
    }
    this.clouds.position.x = drift
  }
}
