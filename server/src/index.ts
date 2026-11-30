import { defineServer, defineRoom, listen } from 'colyseus'
import { WorldRoom } from './rooms/WorldRoom.ts'

const port = Number(process.env.PORT) || 2567

const server = defineServer({
  rooms: {
    world: defineRoom(WorldRoom)
  }
})

listen(server, port).then(() => {
  console.log(`Colyseus server listening on ws://localhost:${port}`)
})
