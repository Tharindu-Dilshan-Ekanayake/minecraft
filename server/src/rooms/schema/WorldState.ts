import { schema, t, type SchemaType } from '@colyseus/schema'

export const PlayerState = schema(
  {
    // eye (camera) position and yaw
    x: t.float32(),
    y: t.float32(),
    z: t.float32(),
    ry: t.float32(),

    // identity the SERVER verified: 'legion_<accountId>' or 'guest_<sessionId>'
    playerId: t.string(),
    username: t.string(),
    displayName: t.string(),

    // Boxity avatar: JSON of equipped ids (allowlisted on the server) + proportions
    equipped: t.string(),
    proportions: t.string(),

    // emote currently playing: Boxity emote catalogue id + server time it started
    emote: t.string(),
    emoteAt: t.float64(),

    // dead players are ignored by mobs and item pickup
    dead: t.boolean()
  },
  'PlayerState'
)
export type PlayerState = SchemaType<typeof PlayerState>

export const MobState = schema(
  {
    type: t.uint8(),
    x: t.float32(),
    y: t.float32(),
    z: t.float32(),
    ry: t.float32(),
    health: t.float32(),
    // creeper fuse 0..1
    fuse: t.float32(),
    // wall-clock ms of the last hit (clients tint the mob red briefly)
    hurtAt: t.float64(),
    // undead in daylight
    burning: t.boolean()
  },
  'MobState'
)
export type MobState = SchemaType<typeof MobState>

export const ItemState = schema(
  {
    x: t.float32(),
    y: t.float32(),
    z: t.float32(),
    item: t.string(),
    count: t.uint8()
  },
  'ItemState'
)
export type ItemState = SchemaType<typeof ItemState>

export const FurnaceState = schema(
  {
    inId: t.string(),
    inCount: t.uint8(),
    fuelId: t.string(),
    fuelCount: t.uint8(),
    outId: t.string(),
    outCount: t.uint8(),
    burn: t.float32(),
    burnMax: t.float32(),
    cook: t.float32()
  },
  'FurnaceState'
)
export type FurnaceState = SchemaType<typeof FurnaceState>

export const WorldState = schema(
  {
    // world seed: every client generates the same terrain from it
    seed: t.float64(),
    // world time in seconds (day / night)
    time: t.float64(),

    players: t.map(PlayerState),

    // server-simulated mobs and dropped items, keyed by entity id
    mobs: t.map(MobState),
    items: t.map(ItemState),

    // furnaces keyed by "x,y,z"
    furnaces: t.map(FurnaceState),

    // player edits on top of the generated world: "x,y,z" -> block id (0 = air)
    edits: t.map('uint8')
  },
  'WorldState'
)
export type WorldState = SchemaType<typeof WorldState>
