'use strict'
// Writes down what a bot does, for every order, also those that work: where it is, its ways, what it picks up, throws and digs, and
// who is hurt by what. run.js loads it into every bot; it changes nothing. Read it with: node tests/training/report.js show <label> <id>
// One line each: <time in ms> <WHAT> ...   in results/work/<label>/<name>.trace
const fs = require('fs')
const Module = require('module')

const EVERY = 500 // ms between two positions, and only while it moves
if (process.env.TRAIN_TRACE && /main\.js$/.test(process.argv[1] || '')) {
  const load = Module._load; let done = false
  Module._load = function (name, ...rest) {
    const m = load.call(this, name, ...rest)
    if (name === 'mineflayer' && !done && m.createBot) { done = true; const create = m.createBot; m.createBot = o => { const bot = create(o); bot.once('spawn', () => { try { watch(bot) } catch (e) { console.log(`[training] not recorded: ${e.message}`) } }); return bot } }
    return m
  }
  // who sent a `stop`? Some orders were stopped in the middle and nobody knew by whom
  const http = require('http'); const make = http.createServer
  http.createServer = (...a) => {
    const api = make(...a)
    api.prependListener('request', req => { const from = req.socket.remotePort; let body = ''; req.on('data', c => { body += c }); req.on('end', () => { if (/"cmd":"stop"/.test(body)) try { fs.appendFileSync(`${process.env.TRAIN_TRACE}/${process.argv[4]}.trace`, `${Date.now()} STOP sent by ${sender(from)}\n`) } catch {} }) })
    return api
  }
}
// the program that has this local port open
function sender (port) {
  if (!fs.existsSync('/proc/net/tcp')) return `port ${port}`
  const hex = port.toString(16).toUpperCase().padStart(4, '0')
  const row = ['/proc/net/tcp', '/proc/net/tcp6'].flatMap(f => { try { return fs.readFileSync(f, 'utf8').split('\n') } catch { return [] } }).map(l => l.trim().split(/\s+/)).find(c => c[1] && c[1].endsWith(`:${hex}`))
  if (!row) return `port ${port}`
  const pids = [String(process.ppid), ...fs.readdirSync('/proc').filter(n => /^\d+$/.test(n))] // the runner first: nearly always it
  for (const pid of pids) try { for (const fd of fs.readdirSync(`/proc/${pid}/fd`)) if (fs.readlinkSync(`/proc/${pid}/fd/${fd}`) === `socket:[${row[9]}]`) return pid === String(process.ppid) ? 'the runner' : `${pid} ${fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' ')}` } catch {}
  return `port ${port}`
}
function watch (bot) {
  const file = `${process.env.TRAIN_TRACE}/${process.argv[4]}.trace`; let lines = []
  const flush = () => { if (lines.length) { const l = lines; lines = []; fs.appendFileSync(file, l.join('\n') + '\n') } }
  setInterval(flush, 1000).unref(); process.on('exit', flush)
  const w = text => lines.push(`${Date.now()} ${text}`)
  const at = p => p ? `${p.x.toFixed(1)},${p.y.toFixed(1)},${p.z.toFixed(1)}` : '?'
  const name = e => !e ? 'nobody' : e === bot.entity ? 'me' : e.username || e.name
  const block = p => (bot.blockAt(p) || {}).name
  const types = Object.values(((bot.registry.loginPacket || {}).dimensionCodec || {})['minecraft:damage_type'] || {}).find(Array.isArray) || []

  let last = 0; let was = ''
  bot.on('physicsTick', () => {
    if (Date.now() - last < EVERY) return
    const e = bot.entity; const keys = ['forward', 'back', 'left', 'right', 'jump', 'sneak'].filter(k => bot.getControlState(k)).join('+')
    const now = `${at(e.position)} ${keys}`; if (now === was) return
    last = Date.now(); was = now
    w(`AT ${at(e.position)}${e.onGround ? '' : ' air'}${e.isInWater ? ' water' : ''} yaw ${e.yaw.toFixed(1)} ${keys}`)
  })
  let way = ''
  bot.on('path_update', r => { const now = `${r.status} ${r.path.length} points ${r.path.slice(0, 4).map(p => at(p) + (p.toBreak && p.toBreak.length ? ' dig' : '') + (p.toPlace && p.toPlace.length ? ' place' : '')).join(' > ')}`; if (now !== way) w(`WAY ${way = now}`) })
  bot.on('path_reset', why => w(`WAY dropped: ${why}`))
  bot.on('goal_updated', g => w(`GOAL ${g ? `${g.constructor.name} ${[g.x, g.y, g.z].filter(n => n !== undefined).join(',')}` : 'none'}`))
  bot.on('forcedMove', () => w(`MOVED by the server to ${at(bot.entity.position)}`))
  // the call itself: the event of the library often does not come, and then the work looked like standing still
  const dig = bot.dig; bot.dig = async function (b, ...a) { const [what, where] = [b.name, at(b.position)]; w(`DIGS ${what} at ${where}`); const r = await dig.call(this, b, ...a); w(`DUG ${what} at ${where}`); return r }
  bot.on('blockPlaced', (a, b) => w(`PLACED ${b && b.name} at ${at(b && b.position)}`))
  bot._client.on('collect', p => { const what = bot.entities[p.collectedEntityId]; const it = what && what.getDroppedItem && what.getDroppedItem(); w(`PICKED UP by ${name(bot.entities[p.collectorEntityId])}: ${p.pickupItemCount} ${it ? it.name : '?'} at ${at(what && what.position)}`) })
  let throwing = false // tossStack may use toss
  for (const k of ['toss', 'tossStack']) if (bot[k]) { const f = bot[k]; bot[k] = async function (...a) { const own = !throwing; if (own) { throwing = true; w(`THROWS ${k === 'toss' ? `${a[2] || 1} ${(bot.registry.items[a[0]] || {}).name}` : `${a[0].count} ${a[0].name}`}`) } try { return await f.apply(this, a) } finally { if (own) throwing = false } } }
  let hp = bot.health
  bot.on('health', () => { if (bot.health !== hp) w(`HEALTH ${hp} -> ${bot.health}, food ${bot.food}`); hp = bot.health })
  bot._client.on('damage_event', d => { // cause ids are one higher, 0: nobody
    const e = bot.entities[d.entityId]; if (!e || !e.position || (e !== bot.entity && e.type !== 'player')) return
    w(`HURT ${name(e)} by ${(types[d.sourceTypeId] || {}).key || `type ${d.sourceTypeId}`} from ${name(d.sourceCauseId ? bot.entities[d.sourceCauseId - 1] : null)} at ${at(e.position)} in ${block(e.position)}, ${block(e.position.offset(0, 1, 0))}`)
  })
}
