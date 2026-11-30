# minecraft-threejs

Voxel game built with Three.js + TypeScript, with multiplayer via [Colyseus](https://colyseus.io).

```
client/   front end (Vite + Three.js + @colyseus/sdk)
server/   back end  (Colyseus 0.18 game server, port 2567)
```

## Setup

```bash
npm run install:all
```

## Run (two terminals)

```bash
npm run dev:server   # Colyseus server -> ws://localhost:2567
npm run dev:client   # Vite dev server -> http://localhost:5173
```

Open the client and click **Multiplayer**. Open a second tab or another device to see the
other player. **Play** / **Load Game** still work offline as single player.

To play from another device on the same network, open `http://<your-PC-IP>:5173`
(run the client with `npm --prefix client run dev -- --host`). The client connects to
`ws://<page host>:2567` by default; override it with `VITE_SERVER_URL` in `client/.env`
(see `client/.env.example`).

## Multiplayer

- One shared world (`world` room, up to 16 players). The server picks the terrain seed, so
  every client generates the same terrain.
- Block placing and removing is checked on the server (type, height, reach) and sent to
  the other players.
- Player positions are sent 10 times per second and smoothed on the other clients.
- The world stays in server memory while the server runs. Restarting the server makes a
  new world.

## Production

```bash
npm run build   # client -> client/dist, server -> server/build
npm start       # runs server/build/index.js
```

Host `client/dist` on any static host, and set `VITE_SERVER_URL` (use `wss://` behind HTTPS)
before building.
