import * as THREE from 'three'
import { Client, Room } from '@colyseus/sdk'
import RemotePlayers from './remotePlayers'

export type BlockAction = 'place' | 'remove'
export type BlockMessage = {
  action: BlockAction
  x: number
  y: number
  z: number
  type: number
}

// what the client reads from the server WorldState
export type WorldSnapshot = {
  seed: number
  stoneSeed: number
  treeSeed: number
  coalSeed: number
  leafSeed: number
  placed: [string, number][]
  removed: [string, number][]
}

const SERVER_URL: string =
  (import.meta.env.VITE_SERVER_URL as string | undefined) ||
  `${location.protocol === 'https:' ? 'wss' : 'ws'}://${
    location.hostname
  }:2567`

// send position at most 10 times per second
const SEND_INTERVAL = 100

// scratch objects (no allocation in update)
const direction = new THREE.Vector3()

export default class Network {
  constructor(scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
    this.camera = camera
    this.remotePlayers = new RemotePlayers(scene)
  }

  camera: THREE.PerspectiveCamera
  remotePlayers: RemotePlayers
  client: Client | null = null
  room: Room | null = null

  // called when another player places / removes a block
  onBlock?: (msg: BlockMessage) => void
  // called when the connection drops without us leaving
  onDisconnect?: () => void

  lastSend = 0
  lastTime = performance.now()
  last = { x: NaN, y: NaN, z: NaN, ry: NaN }

  get connected() {
    return this.room !== null
  }

  /** Join the shared world and return its seeds + edited blocks. */
  join = async (): Promise<WorldSnapshot> => {
    if (!this.client) this.client = new Client(SERVER_URL)
    const room = await this.client.joinOrCreate('world')

    // the first full state arrives just after joinOrCreate resolves
    await new Promise<void>(resolve => {
      if (room.state && room.state.seed) resolve()
      else room.onStateChange.once(() => resolve())
    })

    this.room = room

    room.onMessage('block', (msg: BlockMessage) => {
      this.onBlock && this.onBlock(msg)
    })

    room.onLeave(() => {
      const wasConnected = this.room === room
      this.room = null
      this.remotePlayers.clear()
      wasConnected && this.onDisconnect && this.onDisconnect()
    })

    const s = room.state
    return {
      seed: s.seed,
      stoneSeed: s.stoneSeed,
      treeSeed: s.treeSeed,
      coalSeed: s.coalSeed,
      leafSeed: s.leafSeed,
      placed: Array.from(s.placed.entries()),
      removed: Array.from(s.removed.entries())
    }
  }

  leave = () => {
    const room = this.room
    this.room = null
    this.remotePlayers.clear()
    this.last.x = NaN
    room && room.leave()
  }

  sendBlock = (
    action: BlockAction,
    x: number,
    y: number,
    z: number,
    type: number
  ) => {
    if (!this.room) return
    this.room.send('block', {
      action,
      x: Math.round(x),
      y: Math.round(y),
      z: Math.round(z),
      type
    })
  }

  update = () => {
    const now = performance.now()
    const delta = Math.min((now - this.lastTime) / 1000, 0.1)
    this.lastTime = now

    const room = this.room
    if (!room) return

    // send own position (throttled, only when changed)
    if (now - this.lastSend >= SEND_INTERVAL) {
      this.camera.getWorldDirection(direction)
      const ry = Math.atan2(direction.x, direction.z)
      const { x, y, z } = this.camera.position
      const l = this.last
      if (
        Math.abs(x - l.x) > 0.01 ||
        Math.abs(y - l.y) > 0.01 ||
        Math.abs(z - l.z) > 0.01 ||
        Math.abs(ry - l.ry) > 0.01 ||
        Number.isNaN(l.x)
      ) {
        l.x = x
        l.y = y
        l.z = z
        l.ry = ry
        room.send('move', l)
        this.lastSend = now
      }
    }

    // draw everybody else
    if (room.state && room.state.players) {
      this.remotePlayers.update(room.state.players, room.sessionId, delta)
    }
  }
}
