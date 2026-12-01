import {
  defineServer,
  defineRoom,
  listen,
  createRouter,
  createEndpoint
} from 'colyseus'
import { WorldRoom } from './rooms/WorldRoom.ts'
import {
  BLOXITY_API_URL,
  BLOXITY_ENV,
  BLOXITY_GAME_SLUG,
  BLOXITY_WEBHOOK_SECRET
} from './bloxity/env.ts'

const port = Number(process.env.PORT) || 2567

// Boxity keeps polling this; it must stay fast and never touch rooms.
const health = createEndpoint('/health', { method: 'GET' }, async () => {
  return new Response(JSON.stringify({ ok: true, env: BLOXITY_ENV }), {
    status: 200,
    headers: { 'content-type': 'application/json' }
  })
})

/**
 * Gems purchase fulfillment webhook (server-to-server from Boxity).
 * This game sells nothing yet, so there is nothing to grant: the endpoint
 * checks the shared secret, records the transaction id and answers 2xx so
 * Gems are not refunded. When products are added, persist the grant keyed by
 * transactionId (any pod may receive it) and apply it to the player later.
 */
const seenTransactions = new Set<string>()
const webhook = createEndpoint(
  '/bloxity/webhook',
  { method: 'POST' },
  async ctx => {
    const secret = ctx.request?.headers.get('x-legion-webhook-secret') ?? ''
    if (BLOXITY_WEBHOOK_SECRET && secret !== BLOXITY_WEBHOOK_SECRET) {
      return new Response('forbidden', { status: 403 })
    }
    const body = (ctx.body ?? {}) as { transactionId?: string; sku?: string; userId?: string }
    if (typeof body.transactionId === 'string') {
      if (!seenTransactions.has(body.transactionId)) {
        seenTransactions.add(body.transactionId)
        console.log(`[bloxity] purchase ${body.transactionId}: ${body.sku} for ${body.userId}`)
      }
    }
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    })
  }
)

const server = defineServer({
  rooms: {
    world: defineRoom(WorldRoom)
  },
  routes: createRouter({ health, webhook })
})

listen(server, port).then(() => {
  console.log(`Colyseus server listening on ws://localhost:${port}`)
  console.log(
    `[bloxity] env=${BLOXITY_ENV} api=${BLOXITY_API_URL} game=${BLOXITY_GAME_SLUG}`
  )
})
