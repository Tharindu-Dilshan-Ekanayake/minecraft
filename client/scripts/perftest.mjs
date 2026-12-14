#!/usr/bin/env node
/**
 * Performance test (content phase 13): the game's heaviest places, played in a single player world in
 * headless Chrome on a desktop (HIGH, 2x pixels) and a phone (LOW, CPU 4x slower), against the budgets.
 *
 *   npm run perftest            (needs Chrome or Edge; CHROME_PATH chooses one)
 *   npm run perftest -- --only phone
 *
 * Places: open land, a Boxity event at its heaviest (snow, monsters and animals x2 at night), a village, the Cinderlands, the Drift, a level V raid on the village, a 20 x 20
 * field of spark wire being switched, 40 carts running, a One Block island (146 breaks, its creatures
 * and drops, a monster wave). In each: the terrain settles, then the camera
 * turns slowly for 3 s while frames, draw calls and triangles are counted. Exits 1 when a budget breaks.
 */
import { spawn } from 'node:child_process'
import net from 'node:net'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { findChrome, launch } from './cdp.mjs'

const CLIENT_DIR = join(dirname(fileURLToPath(import.meta.url)), '..')
const SIM = '/@fs/' + join(CLIENT_DIR, '..', 'server', 'src', 'sim').replace(/\\/g, '/')
const BUDGET = { desktopFps: 60, phoneFps: 60, minFps: 45, desktopCalls: 150, phoneCalls: 80, desktopTris: 300_000, phoneTris: 100_000 }
const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : null
const sleep = ms => new Promise(r => setTimeout(r, ms))
const log = m => console.log(`[perftest] ${m}`)
const freePort = () =>
  new Promise((res, rej) => {
    const s = net.createServer()
    s.on('error', rej)
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port
      s.close(() => res(p))
    })
  })

const chrome = findChrome()
if (!chrome) {
  console.log('perftest: Chrome / Edge not found (set CHROME_PATH)')
  process.exit(2)
}
const VITE = await freePort()
const vite = spawn(process.execPath, [join(CLIENT_DIR, 'node_modules', 'vite', 'bin', 'vite.js'), '--port', String(VITE), '--strictPort', '--host', '127.0.0.1'], { cwd: CLIENT_DIR, stdio: 'ignore' })
const stopVite = () => {
  try {
    vite.kill()
  } catch {
    /* gone */
  }
}
process.on('exit', stopVite)
for (let i = 0; i < 240; i++) {
  try {
    if ((await fetch(`http://127.0.0.1:${VITE}/`)).ok) break
  } catch {
    /* not up yet */
  }
  await sleep(250)
}

const devices = [
  { name: 'desktop', preset: 'HIGH', width: 1280, height: 720, mobile: false },
  { name: 'phone', preset: 'LOW', width: 412, height: 915, mobile: true }
].filter(d => !only || d.name === only)

const rows = []
for (const d of devices) {
  log(`${d.name} (${d.preset})...`)
  const page = await launch({ chrome, port: await freePort(), width: d.width, height: d.height })
  try {
    if (d.mobile) {
      await page.send('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (Linux; Android 12; Pixel 5) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36' })
      await page.send('Emulation.setDeviceMetricsOverride', { width: d.width, height: d.height, deviceScaleFactor: 2.6, mobile: true })
      await page.send('Emulation.setTouchEmulationEnabled', { enabled: true })
    } else await page.send('Emulation.setDeviceMetricsOverride', { width: d.width, height: d.height, deviceScaleFactor: 2, mobile: false })
    await page.goto(`http://127.0.0.1:${VITE}/`)
    for (let i = 0; i < 240 && !(await page.eval('!!window.__game').catch(() => false)); i++) await sleep(250)
    await page.eval(`(async () => { localStorage.clear(); await new Promise(r => { const q = indexedDB.deleteDatabase('mc-saves'); q.onsuccess = q.onerror = q.onblocked = r }); return 0 })()`)
    await page.goto(`http://127.0.0.1:${VITE}/`)
    for (let i = 0; i < 240 && !(await page.eval('!!window.__game').catch(() => false)); i++) await sleep(250)
    await page.eval(`(() => { window.G = __game; G.quality.set('${d.preset}'); window.__seed = 0.42; G.ui.createWorld('Perftest', ''); return 0 })()`)
    for (let i = 0; i < 160 && !(await page.eval('G.ui.playing && G.terrain.isReady(G.control.body.x, G.control.body.z)')); i++) await sleep(250)
    // the phone's CPU is slowed only once the world is made (as a phone plays it)
    if (d.mobile) await page.send('Emulation.setCPUThrottlingRate', { rate: 4 })
    await page.eval(`(async () => { const m = await import('${SIM}/blocks.ts'); window.B = m.B; window.BD = m.BLOCK_DEFS; const w = await import('${SIM}/worldgen.ts'); window.WG = w; return 0 })()`)
    const settle = async () => {
      let last = -1
      let still = 0
      for (let i = 0; i < 160 && still < 4; i++) {
        const meshed = await page.eval('G.terrain.stats().meshedChunks')
        still = meshed === last && meshed > 0 ? still + 1 : 0
        last = meshed
        await sleep(250)
      }
      await sleep(1000)
    }
    const measure = async name => {
      await settle()
      const m = await page.eval(`new Promise(res => {
        const frames = []; let calls = 0, tris = 0, last = performance.now(), drawn = G.renderer.info.render.frame; const t0 = last; const yaw0 = G.control.camera.rotation.y
        const f = () => {
          // the time between frames the game drew (a phone with a fast screen draws every other refresh)
          const now = performance.now(); const fr = G.renderer.info.render.frame
          if (fr !== drawn) { drawn = fr; frames.push(now - last); last = now }
          const i = G.renderer.info.render; calls = Math.max(calls, i.calls); tris = Math.max(tris, i.triangles)
          G.control.camera.rotation.y = yaw0 + (now - t0) / 3000 * Math.PI
          if (now - t0 < 3000) requestAnimationFrame(f)
          else { const s = frames.slice(2).sort((a, b) => a - b); res({ fps: Math.round(1000 / (s.reduce((a, b) => a + b, 0) / s.length)), p95: Math.round(1000 / s[Math.floor(s.length * 0.95)]), calls, tris }) }
        }
        requestAnimationFrame(f)
      })`)
      const fpsBudget = d.mobile ? BUDGET.phoneFps : BUDGET.desktopFps
      const callBudget = d.mobile ? BUDGET.phoneCalls : BUDGET.desktopCalls
      const triBudget = d.mobile ? BUDGET.phoneTris : BUDGET.desktopTris
      const ok = m.fps >= fpsBudget && m.p95 >= BUDGET.minFps && m.calls <= callBudget && m.tris <= triBudget
      rows.push({ device: `${d.name} ${d.preset}`, name, ...m, ok, budget: `fps >= ${fpsBudget} (95 % >= ${BUDGET.minFps}), calls <= ${callBudget}, tris <= ${triBudget / 1000}k` })
      log(`  ${name}: ${m.fps} fps (95 %: ${m.p95}), ${m.calls} calls, ${Math.round(m.tris / 1000)}k tris ${ok ? '' : '<- over budget'}`)
    }
    const play = js => page.eval(`(() => { ${js}; return 0 })()`)
    // 1. open land; 2. a village (day)
    await play(`G.world.session.time = 1200 * 2 + 300; G.world.session.sim.options.maxHostile = 12`)
    await measure('open land')
    // 1b. a Boxity event at its heaviest (knobs at their max): snow at full, monsters x2 and animals x2 with
    // their caps filled round the player, at night, a thinner haze
    await page.eval(`(async () => { const m = await import('${SIM}/mobs.ts'); window.MT = m.MobType; return 0 })()`)
    await play(`G.control.survival.god = true; G.eventKnobs.force({ weather: 'snow', monsterSpawns: 2, animalSpawns: 2, starFalls: 4, skyColor: '#a8d8ff', lightTint: '#fff1dc', fogDensity: 0.5, xpMultiplier: 3 })
      const s = G.world.session; s.time = 1200 * 2 + 1100
      const p = G.control.body; window.__eventMobs = []
      const put = (type, n, r0) => { for (let k = 0; k < n; k++) { const a = k * 2.399, r = r0 + (k % 5) * 4; const x = Math.floor(p.x + Math.cos(a) * r), z = Math.floor(p.z + Math.sin(a) * r); const y = G.terrain.world.topY(x, z) + 1; if (y > 0) window.__eventMobs.push(s.sim.spawnMob(type, x + 0.5, y, z + 0.5).id) } }
      put(MT.zombie, s.sim.options.maxHostile, 10)
      put(MT.cow, s.sim.options.maxPassive, 8)`)
    await sleep(3000)
    await measure('an event at its max (snow, x2 mobs, night)')
    await play(`const s = G.world.session; for (const id of window.__eventMobs) s.sim.mobs.delete(id); G.eventKnobs.force(null); G.control.survival.god = false`)
    const v = await page.eval(`(() => { for (let gx = -3; gx <= 3; gx++) for (let gz = -3; gz <= 3; gz++) { const v = WG.villageInCell(0.42, gx, gz); if (v) return { x: v.x, y: v.y, z: v.z, id: v.id } } return null })()`)
    await play(`G.control.teleport(${v.x} + 0.5, ${v.y} + 1, ${v.z} + 8.5); G.control.camera.rotation.set(-0.1, 0, 0, 'YXZ')`)
    await sleep(4000)
    await measure('a village')
    // 3. a level V raid on it
    await play(`const s = G.world.session; s.sim.startRaid('${v.id}', ${v.x} + 0.5, ${v.z} + 0.5, 5); s.sim.raids[0].timer = 0`)
    await sleep(5000)
    await measure('a level V raid')
    // 4. a 20 x 20 field of wire switched every half second; 5. 40 carts running on a loop
    const f = await page.eval(`({ x: Math.floor(G.control.body.x) + 40, z: Math.floor(G.control.body.z) + 40 })`)
    const fy = await page.eval(`G.terrain.world.topY(${f.x}, ${f.z}) + 1`)
    await play(`const s = G.world.session; for (const r of s.sim.raids) r.state = 'lost'
      for (const m of [...s.sim.mobs.values()]) if (m.raid) s.sim.mobs.delete(m.id)
      for (let x = -2; x <= 22; x++) for (let z = -2; z <= 22; z++) { s.setBlock(${f.x} + x, ${fy} - 1, ${f.z} + z, B.stone); for (let y = 0; y < 4; y++) s.setBlock(${f.x} + x, ${fy} + y, ${f.z} + z, 0) }
      s.setBlock(${f.x} - 1, ${fy}, ${f.z}, B.lever_0 + 8)
      for (let x = 0; x < 20; x++) for (let z = 0; z < 20; z++) s.setBlock(${f.x} + x, ${fy}, ${f.z} + z, (x + z) % 7 === 3 ? B.spark_lamp : B.spark_wire_0)
      G.control.teleport(${f.x} + 10.5, ${fy} + 3, ${f.z} + 26.5); G.control.camera.rotation.set(-0.4, 0, 0, 'YXZ')
      window.__flip = setInterval(() => { const id = G.terrain.getBlock(${f.x} - 1, ${fy}, ${f.z}); s.setBlock(${f.x} - 1, ${fy}, ${f.z}, id === B.lever_0 + 8 ? B.lever_0 + 9 : B.lever_0 + 8) }, 500)`)
    await measure('a 400-wire field being switched')
    await play(`clearInterval(window.__flip); const s = G.world.session, inv = G.control.inventory
      const loop = []; for (let x = 0; x <= 18; x++) loop.push([x, 0], [x, 18]); for (let z = 1; z <= 17; z++) loop.push([0, z], [18, z])
      for (let x = 0; x < 20; x++) for (let z = 0; z < 20; z++) s.setBlock(${f.x} + x, ${fy}, ${f.z} + z, 0)
      for (const [x, z] of loop) { inv.slots[0] = { id: 'rail', count: 1 }; inv.selected = 0; s.placeBlock({ id: 'local', x: ${f.x} + x + 0.5, y: ${fy} + 1.62, z: ${f.z} + z + 2.5, dead: false }, ${f.x} + x, ${fy}, ${f.z} + z, B.rail_0, inv) }
      for (let k = 0; k < 40; k++) { const [x, z] = loop[Math.floor((k * loop.length) / 40)]; inv.slots[0] = { id: 'minecart', count: 1 }; s.placeCart({ id: 'local', x: ${f.x} + x + 0.5, y: ${fy} + 1.62, z: ${f.z} + z + 1.5, dead: false }, ${f.x} + x, ${fy}, ${f.z} + z, inv) }
      for (const m of s.sim.mobs.values()) if (m.cart) m.cart.vx = m.cart.vz = 4`)
    await measure('40 carts running')
    // 6. the Cinderlands; 7. the Drift (through their gates)
    const o = await page.eval(`({ x: Math.floor(G.control.body.x), y: Math.floor(G.control.body.y + 0.01), z: Math.floor(G.control.body.z) })`)
    await play(`G.world.session.setBlock(${o.x} + 1, ${o.y}, ${o.z}, B.ember_gate); G.world.useGate(${o.x} + 1, ${o.y}, ${o.z})`)
    for (let i = 0; i < 80 && !(await page.eval('G.control.body.x > 393216 && G.terrain.isReady(G.control.body.x, G.control.body.z)')); i++) await sleep(300)
    await measure('the Cinderlands')
    const c = await page.eval(`({ x: Math.floor(G.control.body.x), y: Math.floor(G.control.body.y + 0.01), z: Math.floor(G.control.body.z) })`)
    await play(`G.world.session.setBlock(${c.x} + 1, ${c.y}, ${c.z}, B.drift_gate); G.world.useGate(${c.x} + 1, ${c.y}, ${c.z})`)
    for (let i = 0; i < 80 && !(await page.eval('G.control.body.z > 393216 && G.terrain.isReady(G.control.body.x, G.control.body.z)')); i++) await sleep(300)
    await play(`G.control.survival.health = 20; G.control.camera.rotation.set(0.15, 0, 0, 'YXZ')`)
    await measure('the Drift (the Wyrm awake)')
    // 7b. the Skylands (through a Sky Gate: players' asks, 2026-12)
    const dr = await page.eval(`({ x: Math.floor(G.control.body.x), y: Math.floor(G.control.body.y + 0.01), z: Math.floor(G.control.body.z) })`)
    await play(`G.world.session.setBlock(${dr.x} + 1, ${dr.y}, ${dr.z}, B.sky_gate); G.world.useGate(${dr.x} + 1, ${dr.y}, ${dr.z})`)
    for (let i = 0; i < 80 && !(await page.eval('G.control.body.x < -393216 && G.terrain.isReady(G.control.body.x, G.control.body.z)')); i++) await sleep(300)
    await play(`G.control.survival.health = 20; G.world.session.time = 1200 * 3 + 300; G.control.camera.rotation.set(-0.05, 0, 0, 'YXZ')`)
    await measure('the Skylands')
    // 8. One Block: a new world in the void, a 11 x 11 island, the block broken 146 times (two phases, their
    // creatures and drops), the Underground's monster wave on it
    await play(`G.ui.onExit(); G.ui.chooseMode('oneblock'); G.ui.createWorld('Perftest isle', '')`)
    for (let i = 0; i < 160 && !(await page.eval('G.ui.playing && !!G.world.island && G.terrain.isReady(G.control.body.x, G.control.body.z)')); i++) await sleep(250)
    await play(`const s = G.world.session; s.time = 1200 * 2 + 300
      for (let x = -5; x <= 5; x++) for (let z = -5; z <= 5; z++) if (x || z) s.setBlock(x, 63, z, B.grass_block)
      for (let k = 0; k < 146; k++) G.world.breakBlock(0, 63, 0, G.terrain.getBlock(0, 63, 0))
      G.control.teleport(0.5, 64, 6.5); G.control.camera.rotation.set(-0.35, 0, 0, 'YXZ')`)
    await sleep(9000)
    await play(`G.control.survival.health = 20`)
    await measure('One Block island (a wave)')
  } finally {
    await page.close()
  }
}
stopVite()

console.log('\n== Performance test (single player; phone: LOW, CPU 4x slower) ==')
for (const r of rows) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.device.padEnd(13)} ${r.name.padEnd(32)} ${String(r.fps).padStart(4)} fps (95 %: ${String(r.p95).padStart(3)})  ${String(r.calls).padStart(4)} calls  ${String(Math.round(r.tris / 1000)).padStart(4)}k tris   [${r.budget}]`)
process.exit(rows.length && rows.every(r => r.ok) ? 0 : 1)
