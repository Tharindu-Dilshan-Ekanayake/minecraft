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
(run the client with `npm --prefix client run dev -- --host`). Without a Boxity hosting
id the client connects to `ws://<page host>:2567` (the local server above).

## Survival

- Health, hunger and saturation follow Java Edition rules (normal difficulty): fall damage
  above 3 blocks, regeneration when hunger is 18+, starvation down to half a heart. Apples
  (dropped by leaves) are the only food so far.
- Hold left-click to mine. Break times use Java hardness and tool tiers; stone, ores and
  cobblestone need a pickaxe to drop anything. Mined blocks go straight into the inventory.
- `E` opens the 36-slot inventory with 2x2 crafting; right-click a crafting table for 3x3.
  Recipes: planks, sticks, crafting table, and wooden / stone / diamond pickaxe, axe, shovel
  and sword. Diamond ore needs a stone pickaxe here (Java: iron) until iron and furnaces exist.
- Dying drops the inventory as item entities where the player died; walk over items to pick them up.

## Mobs

- Zombies, skeletons and creepers (hostile) and cows, pigs and sheep (passive) spawn around players,
  wander, chase, bite, shoot and explode. One simulation (`server/src/sim/`) runs on the Colyseus
  server for multiplayer and in the browser for single player, so both behave the same.
- Left-click a mob within reach to hit it. Damage follows Java (fist 1, swords 4-7, axes 7-9).
  Mobs drop rotten flesh, bones, gunpowder, raw beef, porkchop and mutton (all raw meat is edible).
- Creeper explosions remove blocks for everyone and hurt players within 6 blocks.
- Each mob type is one instanced draw call (merged box model with the real entity textures).

## Multiplayer

- One shared world (`world` room, up to 25 players). The server picks the terrain seed, so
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

The game ships to Boxity from GitHub Actions (`.github/workflows/deploy.yml`): `main`
deploys the production channel, `dev` the playtest channel, each push to prod and (once
`LEGION_DEPLOY_TOKEN_STAGE` exists) to stage. One build runs on every platform: the
platform tells the game its environment, nothing is baked in at build time.

## Boxity

The game is integrated with the Boxity SDK (`window.Legion.SDK`, loaded in
`client/index.html`). See `BLOXITY_CODE_METADATA.md` for what is wired, where, and the
developer to-do (game slug, hosting id, deploy secrets). Highlights:

- Multiplayer connects through the Boxity matchmaker (`Legion.SDK.net.resolveEndpoint`);
  the server verifies every player's token with Boxity and makes guest ids itself.
- Other players wear their Boxity look (character kit, manual fallback, custom
  characters) and play Boxity emotes; chat bubbles use Boxity's chat.
- Settings (volume, graphics quality, FPS, sensitivity, fullscreen), ad breaks, screen
  ads, friend-join toasts and `?roomId=` joins are handled in `client/src/bloxity/`.
