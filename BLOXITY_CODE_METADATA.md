---
gameSlug: minecraft-threejs
hostingId: ""
canDie: true
hasScore: false
gameplayAds: false
screens: [menu, lobby, panel, gameplay]
roomSize: 25
sdk: https://sdk.bloxity.io/legion-sdk.min.js
---

# Boxity integration notes

Answers the integration needs from the developer. hasScore was read from the
code (a sandbox with no score of any kind); change it here and in the code if
the design changes.

- **canDie: true** - survival mode: fall damage, starvation. On death the
  game shows its own centred death UI and calls `Legion.SDK.deathScreen.show()`;
  the Respawn button follows Boxity's countdown ([ui/hud](client/src/ui/hud/index.ts)).
- **hasScore: false** - a creative sandbox with no points, time or kills, so
  no leaderboards are declared. If a score is added later, declare the boards
  once with `Legion.SDK.leaderboard.define([...])` right after init in
  [bloxity/index.ts](client/src/bloxity/index.ts) (ids are permanent).
- **gameplayAds: false** - gameplay is reported as a screen so Boxity can
  manage it, but banners during play stay off (default).
- **Rewarded ads** - not wired: the game has no revive, boost or currency to
  grant.

## Where things live

| Concern | File |
| --- | --- |
| SDK init, auth source of truth, settings, ads, chat, player events | `client/src/bloxity/index.ts` |
| Environment helper (never derived from hostname) | `client/src/bloxity/env.ts`, `server/src/bloxity/env.ts` |
| Quality presets (LOW / MEDIUM / HIGH) | `client/src/bloxity/quality.ts` |
| Other players' avatars (character kit / manual / custom character), emotes | `client/src/bloxity/avatar.ts`, `client/src/network/remotePlayers.ts` |
| Matchmaker connect, ?roomId=, rejoin on sign-in | `client/src/network/index.ts` |
| Mob + item simulation (shared server / single player) | `server/src/sim/*.ts`, `client/src/world/index.ts`, `client/src/mobs/` |
| Server token verification, guest ids, equipped allowlist | `server/src/bloxity/*.ts`, `server/src/rooms/WorldRoom.ts` |
| /health, Gems webhook | `server/src/index.ts` |
| Two-platform deploy | `.github/workflows/deploy.yml` |

## Developer to-do

1. Set `GAME_SLUG` in `client/src/bloxity/index.ts` (and `BLOXITY_GAME_SLUG` on
   the server) to the slug the game is registered under on bloxity.io.
2. Set `HOSTING_ID` in `client/src/bloxity/index.ts` to the hosting id
   (`<id>.host.bloxity.io`) once the server is on Boxity hosting, and the
   repository variable `BLOXITY_GAME_ID` for the workflow.
3. Add repository secrets `LEGION_DEPLOY_TOKEN` (hosting.bloxity.io) and, for
   stage, `LEGION_DEPLOY_TOKEN_STAGE` (hosting.stage.bloxity.io).
