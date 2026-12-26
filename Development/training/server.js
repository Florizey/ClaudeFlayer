'use strict'
// Local training server control (never the real server).   node server.js start|stop|reset|tps|status
const fs = require('fs')
const path = require('path')
const net = require('net')
const { spawn } = require('child_process')
const rcon = require('./rcon')

const DIR = path.join(__dirname, process.env.TRAIN_SERVER || 'server') // TRAIN_SERVER=server2: a second test server for checks
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const PORT = Number((/^server-port=(\d+)/m.exec(fs.readFileSync(path.join(DIR, 'server.properties'), 'utf8')) || [0, 25599])[1])

const up = () => new Promise(resolve => {
  const s = net.connect(PORT, '127.0.0.1'); s.on('connect', () => { s.end(); resolve(true) }); s.on('error', () => resolve(false))
})

async function start () {
  if (await up()) return 'already running'
  const out = fs.openSync(path.join(DIR, 'server.log'), 'w')
  const heap = process.env.TRAIN_XMX || '3G' // TRAIN_XMX=2G: a smaller second server
  const p = spawn('java', [heap === '3G' ? '-Xms2G' : '-Xms1G', `-Xmx${heap}`, '-jar', 'server.jar', 'nogui'], { cwd: DIR, detached: true, stdio: ['ignore', out, out] })
  fs.writeFileSync(path.join(DIR, 'server.pid'), String(p.pid))
  p.unref()
  for (let i = 0; i < 180; i++) {
    await sleep(1000)
    if (/Done \(/.test(fs.readFileSync(path.join(DIR, 'server.log'), 'utf8'))) break
  }
  const r = await rcon.connect()
  // repeatable runs: fixed time and weather; mobs only where a scenario summons them
  const rules = [['advance_time', 'doDaylightCycle', 'false'], ['advance_weather', 'doWeatherCycle', 'false'],
    ['spawn_mobs', 'doMobSpawning', 'false'], ['spawn_phantoms', 'doInsomnia', 'false'], ['show_advancement_messages', 'announceAdvancements', 'false'],
    ['send_command_feedback', 'sendCommandFeedback', 'false'], ['spawn_wandering_traders', 'doTraderSpawning', 'false'], ['spawn_patrols', 'doPatrolSpawning', 'false']]
  const done = []
  for (const [a, b, v] of rules) {
    const x = await r.cmd(`gamerule ${a} ${v}`)
    done.push(/unknown|incorrect|expected/i.test(x) ? `${b}:${await r.cmd(`gamerule ${b} ${v}`)}` : `${a}:${x}`)
  }
  await r.cmd('time set day'); await r.cmd('weather clear')
  r.close()
  return `started (pid ${fs.readFileSync(path.join(DIR, 'server.pid'), 'utf8')})\n${done.join('\n')}`
}

async function stop () {
  if (!(await up())) return 'not running'
  const r = await rcon.connect(); await r.cmd('stop'); r.close()
  for (let i = 0; i < 60 && await up(); i++) await sleep(1000)
  return (await up()) ? 'still running' : 'stopped'
}

async function reset () {
  const s = await stop()
  fs.rmSync(path.join(DIR, 'world'), { recursive: true, force: true })
  fs.cpSync(path.join(__dirname, 'world-clean'), path.join(DIR, 'world'), { recursive: true })
  return `${s}; world reset from world-clean`
}

// → { mspt, tps }
async function tps () {
  const r = await rcon.connect(); const t = await r.cmd('tick query'); r.close()
  const m = /Average time per tick: ([\d.]+)ms/.exec(t)
  const mspt = m ? Number(m[1]) : NaN
  return { mspt, tps: Math.min(20, 1000 / Math.max(mspt, 50)), raw: t.replace(/\n/g, ' ').slice(0, 200) }
}

module.exports = { start, stop, reset, tps, up }
if (require.main === module) {
  const c = process.argv[2]
  const f = { start, stop, reset, tps, status: async () => (await up()) ? 'running' : 'not running' }[c]
  if (!f) { console.log('usage: node server.js start|stop|reset|tps|status'); process.exit(1) }
  f().then(x => console.log(typeof x === 'string' ? x : JSON.stringify(x))).catch(e => { console.error(e.message); process.exitCode = 1 })
}
