import type { Plugin } from 'vite'

/**
 * Local Boxity environment for `vite` dev only (apply: 'serve').
 * A standalone local page is told its environment by this tag; production
 * builds never get it - there Boxity (or nothing = prod) tells the game.
 */
const localBloxityEnv = (): Plugin => ({
  name: 'bloxity-local-env',
  apply: 'serve',
  transformIndexHtml() {
    return [
      {
        tag: 'script',
        injectTo: 'head-prepend',
        children:
          "window.BLOXITY_ENV = { env: 'local', apiUrl: 'http://localhost:4000', playUrl: 'http://localhost:2567', portalUrl: 'http://localhost:3000', staticUrl: 'https://static.bloxity.io' };"
      }
    ]
  }
})

export default {
  plugins: [localBloxityEnv()],
  // a new id per build: the painted block atlas kept on the device (voxel/atlasCache.ts) is for one build only
  define: { __BUILD__: JSON.stringify(Date.now().toString(36)) },
  // the mob simulation is shared with the server (server/src/sim)
  server: { fs: { allow: ['..'] } },
  build: {
    // es2022: top-level await (main.ts yields during boot); every browser with WebGL 2 games in mind
    target: 'es2022',
    chunkSizeWarningLimit: 2000,
    assetsInlineLimit: 0,
    sourcemap: true,
    rollupOptions: {
      // the multiplayer client (loaded on the first join, see network/index.ts) as one named chunk
      output: { manualChunks: { multiplayer: ['@colyseus/sdk'] } }
    }
  }
}
