'use strict'
// The local training server (never a real one) and its console. node tests/training/server.js start|stop|reset|prepare|tps|"<console command>"
// Lives in tests/training/server/ (not in git). It needs server.jar, eula.txt and server.properties there, with enable-rcon=true,
// online-mode=false and server-ip=127.0.0.1.
const fs = require('fs')
const path = require('path')
const net = require('net')
const { spawn } = require('child_process')

const DIR = path.join(__dirname, 'server')
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const prop = name => (new RegExp(`^${name.replace(/\./g, '\\.')}=(.*)$`, 'm').exec(fs.readFileSync(path.join(DIR, 'server.properties'), 'utf8')) || [])[1]
const PORT = Number(prop('server-port'))

// ================================================================ console (RCON): one packet at a time, the server reads only one per turn
function console_ () {
  return new Promise((resolve, reject) => {
    const sock = net.connect(Number(prop('rcon.port')), '127.0.0.1')
    let buf = Buffer.alloc(0); let id = 10; let chain = Promise.resolve(); const pending = new Map()
    const packet = (rid, type, text) => {
      const b = Buffer.from(text, 'utf8'); const out = Buffer.alloc(14 + b.length)
      out.writeInt32LE(10 + b.length, 0); out.writeInt32LE(rid, 4); out.writeInt32LE(type, 8); b.copy(out, 12)
      return out
    }
    sock.on('data', d => {
      buf = Buffer.concat([buf, d])
      while (buf.length >= 4 && buf.length >= 4 + buf.readInt32LE(0)) {
        const len = buf.readInt32LE(0); const rid = buf.readInt32LE(4)
        const got = pending.get(rid); const text = buf.slice(12, 2 + len).toString('utf8')
        buf = buf.slice(4 + len)
        if (got) got(text)
      }
    })
    sock.on('error', reject)
    const send = text => new Promise(resolve => {
      const n = ++id; let out = ''; let quiet = null
      const done = v => { clearTimeout(quiet); clearTimeout(limit); pending.delete(n); resolve(v) }
      const limit = setTimeout(() => done(`console timeout: ${text}`), 20000)
      pending.set(n, s => { out += s; clearTimeout(quiet); if (s.length < 4000) done(out); else quiet = setTimeout(() => done(out), 150) }) // long answers come in parts
      sock.write(packet(n, 2, text))
    })
    pending.set(1, () => { pending.delete(1); resolve({ cmd: text => (chain = chain.then(() => send(text))), close: () => sock.end() }) })
    sock.on('connect', () => sock.write(packet(1, 3, prop('rcon.password'))))
  })
}

// ================================================================ start, stop, clean world
const up = () => new Promise(resolve => { const s = net.connect(PORT, '127.0.0.1'); s.on('connect', () => { s.end(); resolve(true) }); s.on('error', () => resolve(false)) })
// the server this file started, while its process still runs (it answers no more while it saves the world)
function running () {
  try {
    const pid = Number(fs.readFileSync(path.join(DIR, 'server.pid'), 'utf8')); process.kill(pid, 0)
    return fs.existsSync('/proc') && !fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes('server.jar') ? 0 : pid
  } catch { return 0 }
}
const gone = async sec => { for (let i = 0; i < sec * 4 && running(); i++) await sleep(250); return !running() }
// 4G was too little with 40 bots: out of memory while it loaded land, then it waited for that forever
async function start (heap = process.env.TRAIN_HEAP || '6G') {
  if (await up()) return 'already running'
  if (!await gone(30)) throw new Error(`the last server (pid ${running()}) does not end`)
  const logFile = path.join(DIR, 'server.log'); const out = fs.openSync(logFile, 'w')
  const p = spawn('java', ['-Xms1G', `-Xmx${heap}`, '-jar', 'server.jar', 'nogui'], { cwd: DIR, detached: true, stdio: ['ignore', out, out] })
  fs.writeFileSync(path.join(DIR, 'server.pid'), String(p.pid)); p.unref()
  for (let i = 0; i < 180 && !/RCON running/.test(fs.readFileSync(logFile, 'utf8')); i++) {
    if (!running() || /FAILED TO BIND/.test(fs.readFileSync(logFile, 'utf8'))) throw new Error(`the server did not start, see ${logFile}`)
    await sleep(1000)
  }
  const c = await console_()
  // the same for every run: always day, no weather, mobs only where a scene puts them. Two names: before and after 1.21.11
  for (const [now, before] of [['advance_time', 'doDaylightCycle'], ['advance_weather', 'doWeatherCycle'], ['spawn_mobs', 'doMobSpawning'], ['spawn_phantoms', 'doInsomnia'], ['show_advancement_messages', 'announceAdvancements'], ['send_command_feedback', 'sendCommandFeedback'], ['spawn_wandering_traders', 'doTraderSpawning'], ['spawn_patrols', 'doPatrolSpawning']]) {
    if (/unknown|incorrect|expected/i.test(await c.cmd(`gamerule ${now} false`))) await c.cmd(`gamerule ${before} false`)
  }
  await c.cmd('time set day'); await c.cmd('weather clear'); c.close()
  return `started (pid ${p.pid})`
}
async function stop () {
  if (!await up()) return await gone(30) ? 'not running' : 'still running'
  const c = await console_(); await c.cmd('stop'); c.close()
  return await gone(60) ? 'stopped' : 'still running' // it saves the world first
}
// Once, after a new world: finds dry open places far from each other and makes all the land around them, so that no run has to
// (making land is slow, and the server can hang when the console asks for a chunk that is being made). → world-clean, spots.json
const SPOTS = path.join(DIR, 'spots.json')
async function prepare (n = 120) {
  await reset(); await start(); const c = await console_(); const found = []
  const passed = async t => /passed/i.test(await c.cmd(t))
  const load = async (x, z, r) => { // waits until all of it is there; → lets go of it
    const box = `${x - r} ${z - r} ${x + r} ${z + r}`; await c.cmd(`forceload add ${box}`)
    for (const [dx, dz] of [[-r, -r], [r, -r], [-r, r], [r, r], [0, 0]]) for (let i = 0; i < 300 && !await passed(`execute if loaded ${x + dx} 0 ${z + dz}`); i++) await sleep(100)
    return () => c.cmd(`forceload remove ${box}`)
  }
  for (let i = 0; i < 2000 && found.length < Number(n); i++) {
    const x = 600 + (i % 40) * 256; const z = -4000 + Math.floor(i / 40) * 256
    let free = await load(x, z, 3)
    await c.cmd(`execute positioned ${x} 0 ${z} positioned over motion_blocking_no_leaves run summon marker ~ ~ ~ {Tags:["spot"]}`)
    const m = /\[-?[\d.]+d, (-?[\d.]+)d/.exec(await c.cmd('data get entity @e[tag=spot,limit=1] Pos')); await c.cmd('kill @e[tag=spot]')
    const y = m ? Math.round(Number(m[1])) : 0; let ok = y > 62 && y < 110
    for (const bad of ['water', 'lava', 'powder_snow']) ok = ok && !await passed(`execute if block ${x} ${y - 1} ${z} ${bad}`)
    if (ok) { ok = false; for (const b of ['#dirt', '#sand', '#base_stone_overworld', 'gravel', 'snow_block', 'clay']) ok = ok || await passed(`execute if block ${x} ${y - 1} ${z} ${b}`) } // a person stands on the ground, not on a tree
    // open sky all around: a person under low branches cannot be thrown anything
    for (const [dx, dz] of [[0, 0], [2, 0], [-2, 0], [0, 2], [0, -2]]) ok = ok && await passed(`execute if blocks ${x + dx} ${y + 1} ${z + dz} ${x + dx} ${y + 6} ${z + dz} ${x + dx} 300 ${z + dz} all`)
    await free(); if (!ok) continue
    free = await load(x, z, 112); await free(); found.push([x, y, z]) // 15 x 15 chunks
    if (found.length % 10 === 0) console.log(`${found.length} places`)
  }
  await c.cmd('kill @e[type=!player]'); await c.cmd('save-all flush'); c.close(); if (await stop() !== 'stopped') throw new Error('the server does not end')
  fs.rmSync(path.join(DIR, 'world-clean'), { recursive: true, force: true }); fs.renameSync(path.join(DIR, 'world'), path.join(DIR, 'world-clean'))
  fs.writeFileSync(SPOTS, JSON.stringify(found)); return `${found.length} places ready`
}
const spots = () => { try { return JSON.parse(fs.readFileSync(SPOTS, 'utf8')) } catch { throw new Error('no places yet: node tests/training/server.js prepare') } }
async function reset () {
  const s = await stop()
  if (s === 'still running') { process.kill(running(), 'SIGKILL'); if (!await gone(10)) throw new Error('the server does not end') } // its world is thrown away anyway
  fs.rmSync(path.join(DIR, 'world'), { recursive: true, force: true })
  fs.cpSync(path.join(DIR, 'world-clean'), path.join(DIR, 'world'), { recursive: true })
  return `${s}; clean world`
}
// → { mspt, tps }
async function tps (c) {
  const own = c || await console_(); const t = await own.cmd('tick query'); if (!c) own.close()
  const mspt = Number((/Average time per tick: ([\d.]+)ms/.exec(t) || [])[1])
  return { mspt, tps: Math.min(20, Math.round(10000 / Math.max(mspt, 50)) / 10) }
}

module.exports = { PORT, start, stop, reset, spots, running, tps, connect: console_, up }
if (require.main === module) {
  const [what, ...rest] = process.argv.slice(2)
  const run = { start, stop, reset, prepare, tps: () => tps() }[what] || (what && (async () => { const c = await console_(); const r = await c.cmd([what, ...rest].join(' ')); c.close(); return r }))
  if (!run) { console.log('usage: server.js start|stop|reset|prepare|tps|"<console command>"'); process.exit(1) }
  run(...rest).then(x => console.log(typeof x === 'string' ? x : JSON.stringify(x))).catch(e => { console.error(e.message); process.exitCode = 1 })
}
