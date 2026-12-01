import * as THREE from 'three'
import { Client, Room } from '@colyseus/sdk'
import RemotePlayers from './remotePlayers'
import { boxity, HOSTING_ID } from '../bloxity'
import { getBloxityEnv } from '../bloxity/env'

// what the client reads from the server WorldState when joining
export type WorldSnapshot = {
  seed: number
  time: number
  edits: [string, number][]
}

const ROOM_NAME = 'world'

// send position at most 10 times per second
const SEND_INTERVAL = 100
// matchmaker retry: a cold start can take ~45 s, give up after ~60 s
const RESOLVE_DEADLINE = 60_000
const RESOLVE_BACKOFF = [1000, 2000, 4000, 8000, 8000, 8000, 8000, 8000, 8000]

// scratch objects (no allocation in update)
const direction = new THREE.Vector3()

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

/**
 * Local dev server (no Boxity hosting id configured): the Colyseus server
 * on the page's host, port 2567. Never a <id>.host.bloxity.io address.
 */
const localServerUrl = () => {
  // dev only: ?server=ws://host:port points the client at another local server
  const override = import.meta.env.DEV ? new URLSearchParams(location.search).get('server') : null
  if (override && /^wss?:\/\//.test(override)) return override
  return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.hostname}:2567`
}

export default class Network {
  constructor(scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
    this.camera = camera
    this.remotePlayers = new RemotePlayers(scene, camera)
  }

  camera: THREE.PerspectiveCamera
  remotePlayers: RemotePlayers
  room: Room | null = null
  /** relay room id from the matchmaker endpoint (…/v1/ws/<relayRoomId>) */
  relayRoomId = ''
  /** token the current connection was made with (to detect mid-game sign-in) */
  private joinedWithToken: string | null = null
  private reconnecting = false

  // a block changed (any player, explosions excluded); also corrections of our own edits
  onBlock?: (x: number, y: number, z: number, id: number) => void
  // called when the connection drops without us leaving
  onDisconnect?: () => void
  // world events from the server
  onHurt?: (amount: number, x: number, z: number) => void
  /** blocks = flat [x, y, z, x, y, z, ...] turned to air */
  onExplosion?: (x: number, y: number, z: number, blocks: number[]) => void
  onPickup?: (item: string, count: number) => void
  onArrow?: (fx: number, fy: number, fz: number, tx: number, ty: number, tz: number) => void

  // furnace requests waiting for the server's reply
  private furnaceReplies = new Map<number, (stack: { id: string; count: number } | null) => void>()
  private nextRid = 1
  // server world time + when it was received (interpolated in between patches)
  private serverTime = 0
  private serverTimeAt = 0

  lastSend = 0
  lastTime = performance.now()
  last = { x: NaN, y: NaN, z: NaN, ry: NaN }

  get connected() {
    return this.room !== null
  }

  /** Join options: the Boxity token (verified on the server) + the look (ids only). */
  private joinOptions() {
    const guest = boxity.getGuest()
    return {
      token: boxity.getToken() ?? undefined,
      guestName: guest?.username,
      equipped: boxity.getEquipped(),
      proportions: boxity.getProportions()
    }
  }

  /**
   * Resolve a fresh endpoint through the Boxity matchmaker and join.
   * A NEW Client per resolve: each endpoint is pinned to one pod.
   */
  private async joinViaMatchmaker(options: ReturnType<Network['joinOptions']>) {
    const sdk = boxity.sdk
    if (!sdk) throw new Error('Boxity SDK missing; cannot reach the matchmaker')
    const started = Date.now()
    let attempt = 0
    for (;;) {
      try {
        const { endpoint } = await sdk.net.resolveEndpoint(HOSTING_ID)
        this.relayRoomId = endpoint.split('/').pop() || ''
        const client = new Client(endpoint)
        return await client.joinOrCreate(ROOM_NAME, options)
      } catch (e) {
        const waited = Date.now() - started
        if (waited > RESOLVE_DEADLINE) throw e
        const delay = RESOLVE_BACKOFF[Math.min(attempt++, RESOLVE_BACKOFF.length - 1)]
        console.warn(`[multiplayer] resolve/join failed, retrying in ${delay}ms`, e)
        await sleep(delay)
      }
    }
  }

  /**
   * Boxity's Join button / friend invites open the game with ?roomId=.
   * Hosted rooms live on a pod: look its joinUrl up first, a bare joinById
   * can land on another pod.
   */
  private async joinByRoomId(roomId: string, options: ReturnType<Network['joinOptions']>) {
    if (!HOSTING_ID) {
      return new Client(localServerUrl()).joinById(roomId, options)
    }
    const { playUrl } = getBloxityEnv()
    const res = await fetch(`${playUrl}/v1/dir/${encodeURIComponent(HOSTING_ID)}/list`)
    if (!res.ok) throw new Error(`room directory ${res.status}`)
    const data = await res.json()
    const rooms: { id?: string; roomId?: string; joinUrl?: string }[] = data?.rooms ?? data ?? []
    const entry = rooms.find(r => r.id === roomId || r.roomId === roomId)
    if (!entry?.joinUrl) throw new Error('room not listed')
    this.relayRoomId = entry.joinUrl.split('/').pop() || ''
    return new Client(entry.joinUrl).joinById(roomId, options)
  }

  /** Join the shared world and return its seeds + edited blocks. */
  join = async (): Promise<WorldSnapshot> => {
    const options = this.joinOptions()
    let room: Room | null = null

    const wantedRoom = new URLSearchParams(location.search).get('roomId')
    if (wantedRoom) {
      try {
        room = await this.joinByRoomId(wantedRoom, options)
      } catch (e) {
        console.warn('[multiplayer] ?roomId= join failed, falling back to matchmaking', e)
      }
    }
    if (!room) {
      room = HOSTING_ID
        ? await this.joinViaMatchmaker(options)
        : await new Client(localServerUrl()).joinOrCreate(ROOM_NAME, options)
    }

    await this.attach(room, options.token ?? null)

    const s = room.state
    return {
      seed: s.seed,
      time: s.time ?? 0,
      edits: Array.from(s.edits.entries()) as [string, number][]
    }
  }

  private async attach(room: Room, token: string | null) {
    // the first full state arrives just after join resolves
    await new Promise<void>(resolve => {
      if (room.state && room.state.seed) resolve()
      else room.onStateChange.once(() => resolve())
    })

    this.room = room
    this.joinedWithToken = token
    boxity.updateRoom(room.roomId)

    room.onMessage('block', (m: { x: number; y: number; z: number; id: number }) => this.onBlock?.(m.x, m.y, m.z, m.id))
    room.onMessage('hurt', (m: { amount: number; x: number; z: number }) => this.onHurt?.(m.amount, m.x, m.z))
    room.onMessage('explosion', (m: { x: number; y: number; z: number; blocks: number[] }) => this.onExplosion?.(m.x, m.y, m.z, m.blocks))
    room.onMessage('furnace_reply', (m: { rid: number; stack: { id: string; count: number } | null }) => {
      const cb = this.furnaceReplies.get(m.rid)
      if (!cb) return
      this.furnaceReplies.delete(m.rid)
      cb(m.stack)
    })
    this.serverTime = room.state.time ?? 0
    this.serverTimeAt = performance.now()
    room.onStateChange(state => {
      if (state.time !== this.serverTime) {
        this.serverTime = state.time
        this.serverTimeAt = performance.now()
      }
    })
    room.onMessage('pickup', (m: { item: string; count: number }) => this.onPickup?.(m.item, m.count))
    room.onMessage('arrow', (m: { fx: number; fy: number; fz: number; tx: number; ty: number; tz: number }) =>
      this.onArrow?.(m.fx, m.fy, m.fz, m.tx, m.ty, m.tz)
    )

    // friend-join toasts: Boxity checks whether the name is a friend
    const players = room.state.players as {
      onAdd?: (cb: (p: { username?: string }, id: string) => void, triggerAll?: boolean) => void
      forEach: (cb: (p: { username?: string }, id: string) => void) => void
    }
    players.forEach((p, id) => {
      if (id !== room.sessionId && p.username) boxity.playerInRoom(p.username)
    })
    players.onAdd?.((p, id) => {
      if (id !== room.sessionId && p.username) boxity.playerJoined(p.username)
    }, false)

    room.onLeave(code => {
      const wasConnected = this.room === room
      this.room = null
      this.remotePlayers.clear()
      boxity.updateRoom('')
      // normal leave is 1000 / consented; anything else: resolve again and rejoin
      if (wasConnected && !this.reconnecting) {
        if (code !== 1000 && HOSTING_ID) void this.rejoinAfterDrop()
        else this.onDisconnect && this.onDisconnect()
      }
    })
  }

  private async rejoinAfterDrop() {
    try {
      const room = await this.joinViaMatchmaker(this.joinOptions())
      await this.attach(room, this.joinOptions().token ?? null)
      this.last.x = NaN
    } catch (e) {
      console.error('[multiplayer] rejoin failed', e)
      this.onDisconnect && this.onDisconnect()
    }
  }

  /**
   * The player signed in mid-game (CrazyGames does this a lot): rejoin the
   * SAME room by id with the new identity, so they stay with their friends.
   */
  onUserChanged = async () => {
    const room = this.room
    if (!room || this.reconnecting) return
    const token = boxity.getToken()
    if (token === this.joinedWithToken) return
    this.reconnecting = true
    const roomId = room.roomId
    const relay = this.relayRoomId
    try {
      this.room = null
      room.leave(true)
      this.remotePlayers.clear()
      const options = this.joinOptions()
      let next: Room
      if (HOSTING_ID && relay) {
        const ws = getBloxityEnv().playUrl.replace(/^http/, 'ws')
        next = await new Client(`${ws}/v1/ws/${relay}`).joinById(roomId, options)
      } else if (!HOSTING_ID) {
        next = await new Client(localServerUrl()).joinById(roomId, options)
      } else {
        next = await this.joinViaMatchmaker(options)
      }
      await this.attach(next, options.token ?? null)
      this.last.x = NaN
    } catch (e) {
      console.warn('[multiplayer] rejoin with new identity failed, matchmaking again', e)
      try {
        const options = this.joinOptions()
        const next = HOSTING_ID
          ? await this.joinViaMatchmaker(options)
          : await new Client(localServerUrl()).joinOrCreate(ROOM_NAME, options)
        await this.attach(next, options.token ?? null)
        this.last.x = NaN
      } catch (e2) {
        console.error('[multiplayer] could not reconnect', e2)
        this.onDisconnect && this.onDisconnect()
      }
    } finally {
      this.reconnecting = false
    }
  }

  leave = () => {
    for (const cb of this.furnaceReplies.values()) cb(null)
    this.furnaceReplies.clear()
    const room = this.room
    this.room = null
    this.remotePlayers.clear()
    this.last.x = NaN
    boxity.updateRoom('')
    room && room.leave()
  }

  /** we finished mining a block (the server applies it and spawns the drops) */
  sendBreak = (x: number, y: number, z: number, tool: string | null) => {
    this.room?.send('break', { x, y, z, tool: tool ?? undefined })
  }

  sendPlace = (x: number, y: number, z: number, id: number) => {
    this.room?.send('place', { x, y, z, id })
  }

  /** furnace slot action; resolves with our new cursor / leftover stack */
  sendFurnace = (key: string, op: 'click' | 'right' | 'insert' | 'take', slot: string | null, stack: { id: string; count: number } | null) =>
    new Promise<{ id: string; count: number } | null>(resolve => {
      if (!this.room) return resolve(stack)
      const rid = this.nextRid++
      this.furnaceReplies.set(rid, resolve)
      this.room.send('furnace', { rid, key, op, slot, stack })
      // never hang the UI: give the stack back if the server does not answer
      setTimeout(() => {
        if (!this.furnaceReplies.has(rid)) return
        this.furnaceReplies.delete(rid)
        resolve(op === 'take' ? null : stack)
      }, 4000)
    })

  /** server world time, interpolated between patches */
  get worldTime() {
    return this.serverTime + Math.min(1, (performance.now() - this.serverTimeAt) / 1000)
  }

  /** The local look changed (Boxity customizer): replicate ids only. */
  sendAvatar = () => {
    if (!this.room) return
    this.room.send('avatar', {
      equipped: boxity.getEquipped(),
      proportions: boxity.getProportions()
    })
  }

  /** Boxity emote picker: '' stops. */
  sendEmote = (id: string) => {
    if (!this.room) return
    this.room.send('emote', { id })
  }

  localEmote = ''

  sendAttack = (mobId: number, weapon: string) => {
    this.room?.send('attack', { mobId, weapon })
  }
  sendDrop = (stacks: { id: string; count: number }[]) => {
    this.room?.send('drop', { stacks })
  }
  sendDead = (dead: boolean) => {
    this.room?.send('dead', { dead })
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
      const moved =
        Math.abs(x - l.x) > 0.01 ||
        Math.abs(y - l.y) > 0.01 ||
        Math.abs(z - l.z) > 0.01
      if (moved || Math.abs(ry - l.ry) > 0.01 || Number.isNaN(l.x)) {
        l.x = x
        l.y = y
        l.z = z
        l.ry = ry
        room.send('move', l)
        this.lastSend = now
      }
      // an emote stops as soon as the player moves
      if (moved && this.localEmote) {
        this.localEmote = ''
        this.sendEmote('')
      }
    }

    // draw everybody else
    if (room.state && room.state.players) {
      this.remotePlayers.update(room.state.players, room.sessionId, delta)
    }
  }
}
