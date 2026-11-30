import * as THREE from 'three'

// rendering for other players: 2 instanced meshes (body + head) = 2 draw calls
const MAX_PLAYERS = 16
const BODY_HEIGHT = 1.3
const HEAD_SIZE = 0.5

// shared, module-level resources
const bodyGeometry = new THREE.BoxGeometry(0.6, BODY_HEIGHT, 0.3)
const headGeometry = new THREE.BoxGeometry(HEAD_SIZE, HEAD_SIZE, HEAD_SIZE)
const bodyMaterial = new THREE.MeshLambertMaterial({ color: 0x2f6fd6 })
const headMaterial = new THREE.MeshLambertMaterial({ color: 0xe0b48a })

// scratch objects reused every frame (no allocation in the render loop)
const dummy = new THREE.Object3D()

export type PlayerSnapshot = { x: number; y: number; z: number; ry: number }

type Smoothed = PlayerSnapshot & { seen: number }

export default class RemotePlayers {
  constructor(scene: THREE.Scene) {
    this.body = new THREE.InstancedMesh(bodyGeometry, bodyMaterial, MAX_PLAYERS)
    this.head = new THREE.InstancedMesh(headGeometry, headMaterial, MAX_PLAYERS)
    this.body.count = 0
    this.head.count = 0
    // instances move around the whole world, skip per-mesh frustum culling
    this.body.frustumCulled = false
    this.head.frustumCulled = false
    scene.add(this.body, this.head)
  }

  body: THREE.InstancedMesh
  head: THREE.InstancedMesh
  smoothed = new Map<string, Smoothed>()
  frame = 0
  index = 0
  alpha = 0
  selfId = ''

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
    // frame-rate independent smoothing
    this.alpha = 1 - Math.exp(-delta * 12)
    players.forEach(this.updateOne)

    // forget players that left
    if (this.smoothed.size > this.index) {
      for (const [id, s] of this.smoothed) {
        if (s.seen !== this.frame) this.smoothed.delete(id)
      }
    }

    this.body.count = this.index
    this.head.count = this.index
    this.body.instanceMatrix.needsUpdate = true
    this.head.instanceMatrix.needsUpdate = true
  }

  // class-field arrow so forEach doesn't allocate a closure each frame
  updateOne = (p: PlayerSnapshot, id: string) => {
    if (id === this.selfId || this.index >= MAX_PLAYERS) return

    let s = this.smoothed.get(id)
    if (!s) {
      s = { x: p.x, y: p.y, z: p.z, ry: p.ry, seen: 0 }
      this.smoothed.set(id, s)
    }
    s.seen = this.frame

    const a = this.alpha
    s.x += (p.x - s.x) * a
    s.y += (p.y - s.y) * a
    s.z += (p.z - s.z) * a
    // shortest-path yaw interpolation
    let d = p.ry - s.ry
    d = Math.atan2(Math.sin(d), Math.cos(d))
    s.ry += d * a

    // positions are the remote camera (eye); build the body below it
    dummy.rotation.set(0, s.ry, 0)
    dummy.position.set(s.x, s.y - HEAD_SIZE - BODY_HEIGHT / 2, s.z)
    dummy.updateMatrix()
    this.body.setMatrixAt(this.index, dummy.matrix)

    dummy.position.set(s.x, s.y - HEAD_SIZE / 2, s.z)
    dummy.updateMatrix()
    this.head.setMatrixAt(this.index, dummy.matrix)

    this.index++
  }

  clear() {
    this.smoothed.clear()
    this.body.count = 0
    this.head.count = 0
  }

  dispose() {
    this.body.parent?.remove(this.body)
    this.head.parent?.remove(this.head)
    this.body.dispose()
    this.head.dispose()
  }
}
