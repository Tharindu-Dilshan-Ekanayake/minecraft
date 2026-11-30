import { schema, t, type SchemaType } from '@colyseus/schema'

export const PlayerState = schema(
  {
    x: t.float32(),
    y: t.float32(),
    z: t.float32(),
    // yaw (rotation around Y axis) in radians
    ry: t.float32()
  },
  'PlayerState'
)
export type PlayerState = SchemaType<typeof PlayerState>

export const WorldState = schema(
  {
    // terrain seeds: every client generates the same world from these
    seed: t.float64(),
    stoneSeed: t.float64(),
    treeSeed: t.float64(),
    coalSeed: t.float64(),
    leafSeed: t.float64(),

    players: t.map(PlayerState),

    // key "x,y,z" -> block type of a block a player placed
    placed: t.map('uint8'),
    // key "x,y,z" -> block type of a generated block a player removed
    removed: t.map('uint8')
  },
  'WorldState'
)
export type WorldState = SchemaType<typeof WorldState>
