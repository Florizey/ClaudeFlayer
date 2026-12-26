'use strict'
// ClaudeFlayer core: the mechanical layer only.
//   - Mineflayer connection, reconnects, the movement profile handed to the pathfinder
//   - chat intake: every message goes through filter.js (order / confirm / reject / stop / cancel)
//   - order bookkeeping: one player's order at a time, "busy" replies, confirmation questions
//   - the task runner: one task at a time; a reflex pauses it and resumes it afterwards
//   - the local control API: ctl.js sends commands (POST /cmd), wait.js receives events (GET /wait)
// Behaviour lives elsewhere:
//   lib/reflexes.js    fight, defend players, retreat, escape lava, air, eat, wear armor
//   lib/protection.js  never break player builds          lib/memory-manager.js  reads and saves memory.json
//   lib/versions.js    which Minecraft version the server runs
//   lib/worlds.js      one cache folder per server    lib/server-settings.js  settings of that server
//   lib/idle.js        what to do with no order            lib/helpers.js  world and inventory queries
//   lib/actions.js     walking and finding targets, shared by the commands
//   optimization/      one folder per task: settings.js (values + help for Claude), commands.js (hot-reloadable)
// Usage: node static-configs/bot.js <ip> <port> <botName>   or   node static-configs/bot.js [profile]   (profiles: metadata/metadata.json -> servers)
const fs = require('fs')
const path = require('path')
const http = require('http')

const DIR = path.join(__dirname, '..') // the project folder
const CACHE_DIR = path.join(DIR, 'cache')
// The npm libraries live in cache/shared instead of node_modules (see dependencies/install.js):
// put that folder on Node's module search path before loading them.
process.env.NODE_PATH = [path.join(CACHE_DIR, 'shared'), process.env.NODE_PATH].filter(Boolean).join(path.delimiter)
require('module')._initPaths()
let mineflayer, pathfinderLib, Vec3
try {
  mineflayer = require('mineflayer')
  pathfinderLib = require('mineflayer-pathfinder')
  Vec3 = require('vec3').Vec3
} catch (e) {
  console.error(`Libraries missing (${String(e.message).split('\n')[0]}). Install them with: node dependencies/install.js`)
  process.exit(1)
}
const { pathfinder, Movements, goals } = pathfinderLib
try { require('../lib/physics-fix')(require('prismarine-physics/lib/aabb')) } catch (e) { console.error(`physics fix not applied: ${String(e.message).split('\n')[0]}`) }
const optimization = require('../optimization')
let filter = require('./filter')

const METADATA_FILE = path.join(DIR, 'metadata', 'metadata.json')
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function loadJson (file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch (e) {
    if (fallback !== undefined) return fallback
    throw new Error(`${path.basename(file)}: ${e.message}`)
  }
}
let config = loadJson(METADATA_FILE)
// CLAUDEFLAYER_OWNERS=a,b: only these players give orders to this bot process (several bots at once); default: metadata owners
const OWNERS_ENV = process.env.CLAUDEFLAYER_OWNERS ? process.env.CLAUDEFLAYER_OWNERS.split(',').map(s => s.trim()).filter(Boolean) : null
// <ip> <port> <botName> on the command line win over the profile and account in metadata.json
const [argServer, argPort, argName] = process.argv.slice(2)
if (argPort !== undefined && !(/^\d+$/.test(argPort) && argPort >= 1 && argPort <= 65535)) { console.error(`Bad port "${argPort}". Usage: node static-configs/bot.js <ip> <port> <botName>`); process.exit(1) }
if (argName !== undefined && !/^\w{3,16}$/.test(argName)) { console.error(`Bad bot name "${argName}": use 3-16 letters, digits or _`); process.exit(1) }
const serverName = argPort ? `${argServer}:${argPort}` : argServer || config.defaultServer
// a version set for this address in metadata.json counts, for servers that do not tell theirs
const known = argPort && Object.values(config.servers).find(s => s.host === argServer && s.port === Number(argPort))
const server = argPort ? { host: argServer, port: Number(argPort), version: known ? known.version : 'auto' } : config.servers[serverName]
const username = argName || config.account.username
if (!server) { console.error(`Unknown server "${serverName}". Known: ${Object.keys(config.servers).join(', ')}`); process.exit(1) }
// everything the bot saves belongs to the server it is on: cache/<host>_<port>/
// CLAUDEFLAYER_CACHE: another folder for this bot's saved data (several bots at once); the libraries stay in cache/shared
const worlds = require('../lib/worlds')(process.env.CLAUDEFLAYER_CACHE || CACHE_DIR)
const worldName = worlds.folderName(server.host, server.port)
const WORLD_DIR = worlds.dir(worldName)
const LOG_FILE = path.join(WORLD_DIR, 'logs', 'events.log')
fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true })
const serverSettings = require('../lib/server-settings')(path.join(WORLD_DIR, 'settings.json'), path.join(DIR, 'metadata', 'server-settings.json'))
const VIEW_CHUNKS = 32 // ask for the most Minecraft allows; the server sends what it permits
const versions = require('../lib/versions')
const MSG = () => config.messages
const ORD = () => config.orders || {}
const opt = name => optimization.settings(name)

// ================================================================ events (what wakes Claude)
const pending = []
const waiters = []
const recent = []
const fmt = e => `${e.t} [${e.type}] ${e.text}`
const logStream = fs.createWriteStream(LOG_FILE, { flags: 'a' }) // one stream keeps lines in order
function log (type, text, wake = false) {
  const e = { t: new Date().toTimeString().slice(0, 8), type, text }
  recent.push(e); if (recent.length > 300) recent.shift()
  logStream.write(`${new Date().toISOString().slice(0, 10)} ${fmt(e)}\n`)
  console.log(fmt(e))
  if (wake) { pending.push(e); flushWaiters() }
}
function flushWaiters () {
  if (!pending.length || !waiters.length) return
  const text = pending.splice(0).map(fmt).join('\n')
  for (const w of waiters.splice(0)) { clearTimeout(w.timer); w.res.end(text) }
}

// modules (created in "wiring" below)
let memory, protection, helpers, reflexes, idle, skills
// getters stay live (Object.assign would copy their value once)
const ctx = { get bot () { return bot }, get config () { return config } }

// ================================================================ movement profiles (Mineflayer pathfinder)
// default: never break or place blocks while walking (no tunnelling through houses, no pillars).
// mining: may dig and scaffold, but never at or near protected blocks.
function makeMoves ({ dig = false, scaffold = false, swim = false } = {}) {
  const s = opt('movement')
  const m = new Movements(bot)
  m.allowSprinting = s.sprint
  m.allowParkour = s.parkour
  m.canOpenDoors = false // pathfinder's own door logic is unreliable; lib/actions.js handles doors
  m.canDig = dig
  if (dig) { // never straight down: neither the block under its feet nor a drop of more than one
    m.getMoveDown = () => {}
    m.maxDropDown = 2 // counted to the floor: one step
    m.infiniteLiquidDropdownDistance = false
  }
  if (!scaffold) { m.scafoldingBlocks = []; m.allow1by1towers = false }
  // water: around it when possible, unless the player said yes to swimming; no long drops, not even into water
  m.liquidCost = swim || (order && order.swim) ? s.waterCostSwim : s.waterCost
  m.maxDropDown = s.maxDropDown
  m.infiniteLiquidDropdownDistance = false
  // b.position is missing for a block in a chunk that is not loaded (the pathfinder's stand-in): no extra cost then
  m.exclusionAreasStep = [b => b && b.position ? memory.dangerCost(b.position, nearWater) + edgeCost(b.position, s) : 0] // where it fell in before, lava and hole edges
  m.exclusionAreasBreak = [b => b && b.position && protection.protectedCached(b.position) ? 1000 : 0]
  m.exclusionAreasPlace = [b => b && b.position && protection.placeBlockedCached(b.position) ? 1000 : 0]
  return m
}
// extra path cost of standing at p (feet): next to lava, or at the edge of a deep hole
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]]
// p (feet) is in water, on it, or at its edge: where a pond zone counts
function nearWater (p) {
  const w = q => helpers.isWater(bot.blockAt(q))
  if (w(p) || w(p.offset(0, -1, 0))) return true
  return SIDES.some(([dx, dz]) => w(p.offset(dx, 0, dz)) || w(p.offset(dx, -1, dz)))
}
function edgeCost (p, s) {
  let c = 0
  for (const [dx, dz] of SIDES) {
    const below = bot.blockAt(p.offset(dx, -1, dz))
    if (!below) continue
    if (below.name === 'lava' || (bot.blockAt(p.offset(dx, 0, dz)) || {}).name === 'lava') { c = Math.max(c, s.lavaEdgeCost); continue }
    if (below.boundingBox !== 'empty' || below.name === 'water') continue
    let deep = true
    for (let dy = 2; dy <= s.holeDepth && deep; dy++) { const b = bot.blockAt(p.offset(dx, -dy, dz)); deep = !!b && b.boundingBox === 'empty' && b.name !== 'water' }
    if (deep) c = Math.max(c, s.holeEdgeCost)
  }
  return c
}
let movesOpts = {}
function setMoves (opts = {}) { movesOpts = opts; bot.pathfinder.setMovements(makeMoves(opts)) }

// ================================================================ connection
let bot = null
let spawned = false
let timers = []
let reconnectDelay = 5000
let reconnectAttempts = 0
let joins = 0
let noReconnect = false

async function start () {
  noReconnect = false
  let version = server.version
  if (!version || version === 'auto') { // asked on every connect: the server may have been updated
    try {
      const found = await versions.detect(server)
      version = found.version
      log('version', `the server runs ${found.name}, joining with ${version}`)
    } catch (e) {
      if (e.unsupported) noReconnect = true // trying again cannot help
      log(e.unsupported ? 'unsupported' : 'error', e.message || e.code || String(e), !!e.unsupported)
      return onEnd(e.unsupported ? 'unsupported version' : 'no connection')
    }
    if (noReconnect) return // quit was used meanwhile
  }
  bot = mineflayer.createBot({
    host: server.host,
    port: server.port,
    version,
    username,
    auth: config.account.auth,
    viewDistance: VIEW_CHUNKS
  })
  bot.loadPlugin(pathfinder)
  // the library asks for the best tool while digging along a path, also for a block in a chunk that is not loaded (null):
  // that threw inside the physics timer and ended the whole bot. No block → no tool; its dig then fails and it plans again.
  // A plugin of its own: mineflayer puts plugins in later, in order, so bot.pathfinder exists only from then on
  bot.loadPlugin(b => {
    const bestTool = b.pathfinder.bestHarvestTool
    b.pathfinder.bestHarvestTool = block => block ? bestTool(block) : null
  })
  bot.once('spawn', onFirstSpawn)
  bot.on('chat', (u, m) => onChat(u, m, false))
  bot.on('whisper', (u, m) => onChat(u, m, true))
  bot.on('entityHurt', e => reflexes.onHurt(e))
  bot.on('path_update', r => reflexes.onPath(r))
  bot.on('blockUpdate', (a, b) => protection.onBlockUpdate(a, b))
  bot.on('playerCollect', (collector, what) => {
    if (collector === bot.entity) reflexes.scheduleArmor()
    const it = what && what.getDroppedItem && what.getDroppedItem()
    if (it) memory.pickedUp(it.name, what.position)
  })
  bot.on('death', () => { log('death', `died at ${helpers.pos()}`, true); stopAll('died') })
  bot.on('kicked', r => {
    if (!config.reconnect.onKick) noReconnect = true
    log('kicked', typeof r === 'string' ? r : JSON.stringify(r), true)
  })
  bot.on('error', e => log('error', e.message, spawned))
  bot.on('end', onEnd)
}
function onEnd (reason) {
  timers.forEach(clearInterval); timers = []
  const was = spawned
  spawned = false; task = null; reflex = null; dropSuspended('disconnected'); order = null; awaitReply = null; awaitConfirm = null; awaitSwitch = null; awaitAnswer = null
  if (noReconnect) { log('disconnected', `${reason}; staying offline (use the connect command)`, was); return }
  if (++reconnectAttempts > config.reconnect.maxAttempts) { log('disconnected', `${reason}; gave up after ${config.reconnect.maxAttempts} attempts`, true); return }
  log('disconnected', `${reason}; reconnecting in ${reconnectDelay / 1000}s`, was)
  setTimeout(start, reconnectDelay)
  reconnectDelay = Math.min(reconnectDelay * 2, 60000)
}

// this server's own settings; "max" becomes its view distance in blocks
function applyServerSettings () {
  const maxBlocks = Math.min(bot.game.serverViewDistance || 10, VIEW_CHUNKS) * 16
  try {
    const { created, values } = serverSettings.load(maxBlocks)
    optimization.setOverrides(values)
    log('settings', `${created ? 'created' : 'loaded'} settings.json of ${worldName}; max = ${maxBlocks} blocks`)
  } catch (e) { log('error', `settings.json of ${worldName} not applied: ${e.message}`) }
}
function onFirstSpawn () {
  spawned = true; reconnectDelay = 5000; reconnectAttempts = 0
  applyServerSettings()
  setMoves()
  bot.pathfinder.thinkTimeout = opt('movement').thinkTimeoutMs
  lastCommandAt = Date.now()
  timers.push(setInterval(() => safe(reflexes.dangerTick), 250))
  timers.push(setInterval(() => safe(idle.tick), 500))
  timers.push(setInterval(() => safe(() => memory.rememberPlayers(bot)), 2000))
  timers.push(setInterval(pumpChat, config.chat.minIntervalMs))
  setTimeout(reflexes.scheduleArmor, 2000)
  log('spawn', `joined ${serverName} as ${bot.username} (MC ${bot.version}) at ${helpers.pos()}`, joins++ > 0) // the first join is reported by start.js
}
const safe = fn => { try { const p = fn(); if (p && p.catch) p.catch(e => log('error', e.message)) } catch (e) { log('error', e.message) } }

function shutdown () { try { memory.flush() } catch {} try { bot && bot.quit() } catch {} setTimeout(() => process.exit(0), 300) }
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)

// ================================================================ chat out: short, rate-limited, no repeats
const chatQueue = []
let lastSaid = { text: '', t: 0 }
function say (text) {
  text = String(text).replace(/\s+/g, ' ').trim().slice(0, 250)
  if (!text || (text === lastSaid.text && Date.now() - lastSaid.t < 5000)) return
  lastSaid = { text, t: Date.now() }
  chatQueue.push(text)
}
function pumpChat () { if (spawned && chatQueue.length) bot.chat(chatQueue.shift()) }
function template (key, vars = {}) {
  let t = MSG()[key]
  if (Array.isArray(t)) t = t[Math.floor(Math.random() * t.length)] // several wordings
  if (t === undefined) return null
  return t.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '')
}

// ================================================================ orders: one player at a time
// An order starts when an @claude instruction is accepted and lasts while a task runs or is paused by a
// reflex, while the bot waits for that player's answer, and for orders.graceSec after the last activity
// (Claude thinking between commands). `free`, @cancel, !stop and stop end it at once.
let order = null // { player, text, at, last, acked, understood, confirmed }
let question = null // { player, text, until }  asked during an order, Claude has not answered yet
let blockedUntil = 0 // after a player's stop/cancel: late commands of the dropped order are refused
let lastOrderPlayer = null // whom the bot goes back to when it is free
let awaitAnswer = null // { player, until, text }  the bot asked a question with a free answer (askText)
let awaitReply = null // { player, until }  the bot asked this player something (need / confirm ...)
let awaitConfirm = null // { player, until, fromFilter, text, playbooks, whisper, asked, msg }  a yes/no question is open
let awaitSwitch = null // { player, until, r, whisper }  a new order of the same player waits for "you sure?"
function touchOrder () { if (order) order.last = Date.now() }
function endOrder (why) {
  if (order) log('order', `${order.player}'s order ended: ${why}`)
  const next = awaitSwitch
  order = null; awaitReply = null; awaitConfirm = null; awaitSwitch = null; awaitAnswer = null
  if (next) setTimeout(() => { if (spawned && !order) startOrder(next.player, next.r, next.whisper) }, 0) // nothing in its way anymore
}
const confirmUntil = () => Date.now() + config.chat.confirmWindowSec * 1000
// drop the current order and everything it was doing
function dropWork (why) {
  cancelTask(why); dropSuspended(why)
  stopMotion(); setMoves()
  endOrder(why)
}
// no yes or no in time → the player is told and what waited for the answer is cancelled (questions of a running command: ask)
setInterval(() => {
  const now = Date.now()
  if (awaitSwitch && orderBusy() && awaitSwitch && now >= awaitSwitch.until) { // only the new order; the running one goes on
    log('confirm', `${awaitSwitch.player} did not answer, new order dropped: ${awaitSwitch.r.text}`)
    awaitSwitch = null; say(MSG().noConfirmation)
  }
  const c = awaitConfirm
  if (c && !c.asked && now >= c.until) {
    awaitConfirm = null
    if (task || suspended) return // work goes on already, the question is settled
    say(MSG().noConfirmation)
    if (!c.fromFilter) { blockedUntil = now + 20000; log('cancel', `${c.player} did not confirm. Do not continue the order.`, true) }
    endOrder('no confirmation')
  }
}, 200).unref()
// "OK" once per order, as soon as work on it really starts
function acknowledge (o) {
  if (!o || o !== order || o.acked || awaitConfirm) return
  o.acked = true; say(MSG().ok)
}
// in: message key → out: true when the player of the current order says yes (no answer in time cancels the order)
// in: message key → out: the next chat line of the player of the current order, or null (no answer in time ends the order)
async function askText (msg, token, waitSec = 60) {
  const o = order
  if (!o) return null
  while ((awaitSwitch || awaitConfirm) && order === o) { await sleep(100); if (token) check(token) } // one question at a time
  if (order !== o) return null
  const q = { player: o.player, until: Date.now() + waitSec * 1000, text: null }
  awaitAnswer = q; awaitReply = { player: o.player, until: q.until }
  say(MSG()[msg])
  log('confirm', `asked ${o.player}: ${msg}`)
  while (order === o && Date.now() < q.until && q.text === null) { await sleep(100); if (token) check(token) }
  if (awaitAnswer === q) { awaitAnswer = null; awaitReply = null }
  if (order === o && q.text === null) { say(MSG().noAnswer); dropWork('no answer'); if (token) check(token) }
  if (order !== o || q.text === null) return null
  log('confirm', `${o.player} answered: ${q.text}`)
  return q.text
}
async function ask (msg, token) {
  const o = order
  if (!o) return false
  while (awaitSwitch && order === o) { await sleep(100); if (token) check(token) } // one question at a time
  if (order !== o) return false
  const q = { player: o.player, until: confirmUntil(), asked: true, msg, answer: null }
  awaitConfirm = q; awaitReply = { player: o.player, until: q.until }
  say(MSG()[msg])
  log('confirm', `asked ${o.player}: ${msg}`)
  while (order === o && Date.now() < q.until && !q.answer) { await sleep(100); if (token) check(token) }
  if (awaitConfirm === q) { awaitConfirm = null; awaitReply = null }
  if (order === o && !q.answer) { say(MSG().noConfirmation); dropWork('no confirmation'); if (token) check(token) }
  if (order !== o || q.answer !== 'yes') return false
  if (msg === 'confirm') o.confirmed = true
  if (msg === 'swim') allowSwim(o)
  acknowledge(o)
  return true
}
// the player said yes to the swimming question: water is fine for the rest of this order
function allowSwim (o) {
  if (!o || o.swim) return
  o.swim = true
  if (spawned && !reflex) setMoves(movesOpts)
}
// into or under water (aquatic mobs ...): ask the swim question once per order
async function requireSwim (token) {
  if (order && !order.swim && !await ask('swim', token)) throw fail('the player did not want the bot in the water', { ends: true })
}
// rule 6: a big job needs the player's yes, unless this order already has it
async function requireConfirm (token) {
  if (order && !order.confirmed && !await ask('confirm', token)) throw fail('the player did not confirm', { ends: true })
}
// An error that already knows what to tell the player: reply = { msg, item } → said by itself when an order runs;
// told = the player knows; ends = the order is over.
const fail = (text, { reply, told, ends } = {}) => Object.assign(new Error(text), { reply, told, ends })
// last=true and it worked; result = { got, total } of commands that count: fewer than asked is not "Done"
function finishOrder (o, result) {
  if (!o || o !== order) return
  if (result && result.got < result.total) say(template('partial', result))
  else if (!o.understood) say(MSG().done)
  endOrder('finished')
}
// → true when the player has been told, so Claude does not need to
function reportFailure (e, o, last) {
  if (!o || o !== order || !(e.reply || e.told || e.ends)) return false
  if (e.reply) {
    say(template(e.reply.msg, e.reply))
    if (['need', 'needTool'].includes(e.reply.msg)) awaitReply = { player: o.player, until: replyUntil() }
    else endOrder(`said ${e.reply.msg}`)
  } else if (e.ends || last) endOrder(e.message)
  return true
}
const replyUntil = () => Date.now() + (ORD().replyWindowSec ?? 300) * 1000
const waitingFor = p => (awaitReply && awaitReply.player === p && Date.now() < awaitReply.until) ||
  (awaitConfirm && awaitConfirm.player === p && Date.now() < awaitConfirm.until)
function orderBusy () {
  if (!order) return false
  if (task || suspended || waitingFor(order.player)) return true
  if (Date.now() - order.last < (ORD().graceSec ?? 30) * 1000) return true
  endOrder('finished'); return false
}

// hand an order to Claude (wait.js); playbooks = optimization/ folders that match it
function queueInstruction (username, text, { whisper = false, answering = false, playbooks = [] } = {}) {
  const tags = `${whisper ? ' (whisper)' : ''}`
  log('instruction', `${username}${tags}: ${text}${answering ? ' (answer)' : ''}${playbooks.length ? ` [playbooks: ${playbooks.join(', ')}]` : ''}`, true)
  if (config.chat.autoAck) say(MSG().ok)
}

// ================================================================ chat in (classified by filter.js)
function onChat (username, message, whisper) {
  if (!bot || username === bot.username) return
  const msg = String(message).trim()
  log('chat', `${username}${whisper ? ' (whisper)' : ''}: ${msg}`)
  const owners = OWNERS_ENV || config.owners
  if (owners.length && !owners.includes(username)) return
  const players = Object.keys(bot.players).filter(n => n !== bot.username)
  const r = filter.classify(msg, { prefix: config.prefix, players, botName: bot.username })
  if (r.kind === 'stop' && r.how === '!stop') return playerStop(username, '!stop')
  // the answer to a question with a free answer ("Where is your base located?"): code reads it, not Claude
  if (awaitAnswer && awaitAnswer.player === username && Date.now() < awaitAnswer.until && r.kind !== 'stop' && r.kind !== 'cancel') {
    awaitAnswer.text = (r.text || msg).replace(new RegExp(`^${config.prefix}\\s*`, 'i'), '').trim(); awaitAnswer = null; awaitReply = null; touchOrder(); return
  }

  // a bare yes/no right after the bot asked this player for confirmation
  if (awaitConfirm && awaitConfirm.player === username && Date.now() < awaitConfirm.until) {
    const a = filter.answer(msg) || (['order', 'ignore'].includes(r.kind) && r.text ? filter.answer(r.text) : null) // "yes" or "@claude yes"
    if (a) return onConfirmAnswer(username, a)
  }

  if (awaitSwitch && awaitSwitch.player === username) {
    const a = filter.answer(msg) || (['order', 'ignore'].includes(r.kind) && r.text ? filter.answer(r.text) : null)
    if (a) return onSwitchAnswer(a)
  }

  if (r.kind === 'ignore') return
  // about the bot itself (health, position, what it has): facts, at once, whatever it is doing
  if (['talk', 'order', 'confirm'].includes(r.kind)) {
    const line = require('./questions').facts(r.text, { bot, pos: helpers.pos(), job: task || suspended })
    if (line) return say(line)
  }
  // questions about the work get facts, not jokes (unless the player is answering a question of the bot)
  if (['talk', 'order', 'reject'].includes(r.kind) && !(order && waitingFor(username))) {
    const facts = require('./smalltalk').progress(r.text, task || suspended, orderBusy())
    if (facts) return say(facts)
  }
  if (r.kind === 'talk') return say(r.line)
  if (r.kind === 'greet') return say(template('hello', { player: username }))
  if (r.kind === 'cancel') return playerCancel(username)
  if (r.kind === 'stop') return playerStop(username, r.how)
  if (r.kind === 'reject') { say(template(r.reply)); log('denied', `${username}: ${r.text} (${r.reason})`); return } // no tokens spent

  // busy with someone's order: answer locally (no tokens), unless this player is answering the bot's question
  const answering = !!(order && order.player === username && waitingFor(username))
  // any other question while it works: Claude answers, the order goes on untouched, nothing to confirm
  if (r.question && orderBusy()) {
    if (awaitConfirm && awaitConfirm.player === username) awaitConfirm.until = confirmUntil()
    question = { player: username, text: r.text, until: Date.now() + 120000 }
    log('question', `${username}: ${r.text} → answer text="..." (short, facts from \`state\`; not about Minecraft: say msg=unknown). The running order goes on by itself: do not repeat its commands`, true)
    return
  }
  if (orderBusy() && !answering && order.player === username) { // the same player wants something else: which one counts?
    awaitSwitch = { player: username, until: confirmUntil(), r, whisper }
    say(MSG().stillWorking)
    log('confirm', `${username}: ${r.text} (still working on: ${order.text}); asked`)
    return
  }
  if (orderBusy() && !answering) {
    say(template('busy', { player: order.player }) || `Currently I'm working with ${order.player}'s task, sorry.`)
    log('busy', `${username}: ${r.text} (working on ${order.player}'s order: ${order.text})`)
    return
  }
  if (answering) {
    if (awaitConfirm) awaitConfirm.until = confirmUntil() // the player is there, but it was no yes or no
    awaitReply = null; touchOrder(); return queueInstruction(username, r.text, { whisper, answering, playbooks: r.playbooks })
  }
  startOrder(username, r, whisper)
}
function startOrder (username, r, whisper, note = '') {
  order = { player: username, text: r.text, at: Date.now(), last: Date.now() }
  lastOrderPlayer = username
  blockedUntil = 0
  if (r.kind === 'confirm') { // rule 6: ask first, wake Claude only on "yes"
    awaitConfirm = { player: username, until: confirmUntil(), fromFilter: true, text: r.text, playbooks: r.playbooks, whisper, msg: r.msg }
    awaitReply = { player: username, until: awaitConfirm.until }
    say(MSG()[r.msg] || MSG().confirm)
    log('confirm', `${username}: ${r.text} (${r.reason}); asked for confirmation`)
    return
  }
  queueInstruction(username, r.text + note, { whisper, playbooks: r.playbooks })
}
function onSwitchAnswer (a) {
  const { player, r, whisper } = awaitSwitch
  awaitSwitch = null
  if (a === 'no') return log('confirm', `${player} keeps the running order, dropped: ${r.text}`)
  dropWork('replaced by a new order of the player')
  startOrder(player, r, whisper, ' (instead of the previous order, which is cancelled)')
}
function onConfirmAnswer (username, a) {
  const c = awaitConfirm
  awaitConfirm = null; awaitReply = null
  if (c.asked) { c.answer = a; touchOrder(); return } // a running command waits for it (ask)
  if (a === 'yes' && order && c.msg !== 'protected') order.confirmed = true
  if (a === 'yes' && order && c.msg === 'swim') allowSwim(order)
  if (c.fromFilter) { // the bot asked on its own: "no" never reaches Claude
    if (a === 'no') { log('confirm', `${username} declined: ${c.text}`); return endOrder('declined') }
    touchOrder()
    return queueInstruction(username, `${c.text} (confirmed)`, { whisper: c.whisper, playbooks: c.playbooks })
  }
  log('instruction', `${username}: CONFIRM ${a}`, true) // Claude asked (protected / confirm)
  if (a === 'no') endOrder('declined'); else touchOrder()
}
function playerStop (username, how) {
  const working = !!(order || task || suspended)
  awaitSwitch = null
  if (working) blockedUntil = Date.now() + 20000
  stopAll(`${how} from ${username}`, true)
  endOrder(`${how} from ${username}`)
  say(MSG().ok)
  log('stop', `${how} from ${username}: everything stopped, idle paused`, working) // Claude only needs to know when it was working
}
function playerCancel (username) {
  if (!order && !task && !suspended) { log('cancel', `${username}: nothing to cancel`); return }
  blockedUntil = Date.now() + 20000
  const whose = order ? `${order.player}'s order (${order.text})` : 'the current task'
  awaitSwitch = null
  dropWork(`cancelled by ${username}`)
  say(MSG().ok)
  log('cancel', `${username} cancelled ${whose}. Do not continue it.`, true)
}

// ================================================================ task runner
let task = null // { name, fn, args, token }
let suspended = null // a task paused by a reflex
let reflex = null // { name, id, ... }
let reflexSeq = 0
let lastCommandAt = Date.now()

function check (token) { if (token.cancelled) throw new Error(`cancelled (${token.reason})`) }
function stopMotion () {
  try { bot.pathfinder.setGoal(null) } catch {}
  try { bot.stopDigging() } catch {}
  try { bot.clearControlStates() } catch {}
}
function cancelTask (reason) {
  if (!task) return
  task.token.cancelled = true; task.token.reason = reason
  task = null
  stopMotion()
}
// pauseIdle: a player said stop, so stay put (no idle following) until the next order.
function stopAll (reason, pauseIdle = false) {
  if (pauseIdle) idle.pause()
  cancelTask(reason)
  dropSuspended(reason); reflex = null
  stopMotion(); setMoves()
  lastCommandAt = Date.now()
}
const isCurrent = token => !!(task && task.token === token)
// A task paused by a reflex. Whoever was waiting for the task (the /cmd call) waits on `promise`,
// which settles when the resumed run finishes, so the caller gets the real result, not "interrupted".
function makeSuspension (t) {
  const s = { name: t.name, fn: t.fn, args: t.args }
  s.promise = new Promise((resolve, reject) => { s.resolve = resolve; s.reject = reject })
  s.promise.catch(() => {})
  return s
}
function dropSuspended (reason) {
  if (!suspended) return
  suspended.reject(new Error(`cancelled (${reason})`))
  suspended = null
}
async function runTask (name, fn, args) {
  cancelTask(`replaced by ${name}`)
  dropSuspended(`replaced by ${name}`) // a new command also replaces a task paused by a reflex
  stopMotion() // also ends idle movement
  const token = { cancelled: false, reason: '' }
  task = { name, fn, args, token }
  touchOrder()
  lastCommandAt = Date.now(); idle.onOrder() // a new order ends a stop-pause
  try {
    return await fn(args, token)
  } catch (e) {
    if (token.suspension) return await token.suspension.promise // paused by a reflex: follow the resumed run
    throw e
  } finally {
    if (isCurrent(token)) task = null
    // Only reset movements if nothing else has taken over (a cancelled task finishing late must not
    // reset the movements of the task that replaced it).
    if (!task && !reflex) setMoves()
    touchOrder()
    lastCommandAt = Date.now()
  }
}
// reflexes (lib/reflexes.js) pause the current task and resume it when they end
function beginReflex (name, text) {
  if (task) {
    if (!suspended) suspended = makeSuspension(task)
    task.token.suspension = suspended
    task.token.cancelled = true; task.token.reason = `reflex:${name}`
    task = null
  }
  stopMotion(); setMoves()
  reflex = { name, id: ++reflexSeq }
  log('reflex', text)
  return reflex.id
}
function endReflex (why) {
  if (!reflex) return
  log('reflex', `${reflex.name} ended: ${why}`)
  reflex = null
  stopMotion()
  lastCommandAt = Date.now()
  if (suspended) {
    const s = suspended; suspended = null
    log('task', `resuming ${s.name}`)
    runTask(s.name, s.fn, s.args).then(s.resolve, s.reject) // reported by the /cmd call that started it
  }
}

// ================================================================ wiring: the shared context the modules see
Object.assign(ctx, {
  goals, Vec3, sleep, log, optimization, opt,
  spawned: () => spawned,
  smalltalk: () => require('./smalltalk'),
  // a question asked during an order: answering it does not end the order
  openQuestion: () => question && Date.now() < question.until ? question : null,
  closeQuestion: () => { question = null },
  orderWords: () => (ctx.openQuestion() || order || { text: '' }).text,
  offContext: () => ctx.openQuestion() || order ? filter.offContext(ctx.orderWords()) : 'unknown', // which answer fits an order that is none
  task: () => task,
  startTask: (name, args = {}) => runTask(name, skills.tasks[name], args).catch(e => log('task', `${name} failed: ${e.message}`)), // the bot's own idea, not an order
  reflex: () => reflex,
  lastCommandAt: () => lastCommandAt,
  taskText: () => task ? task.name : suspended ? `${suspended.name} (paused by reflex)` : 'none',
  idleStatus: () => idle.status(),
  beginReflex, endReflex, check, say, template, stopMotion, stopAll,
  // with a token, only the task that owns it may change movements (a cancelled task can't clobber a newer one)
  setMoves: (opts = {}, token) => { if (token && !isCurrent(token)) return; setMoves(opts) },
  getMoves: () => movesOpts,
  fail, ask, askText, requireConfirm, requireSwim,
  swimAllowed: () => !!(order && order.swim),
  hasOrder: () => !!order,
  acked: () => { if (order) order.acked = true },
  understood: () => { if (order) { order.acked = order.understood = true; say(MSG().understood) } },
  orderText: () => order ? `${order.player}: ${order.text}` : 'none',
  orderPlayer: () => order && order.player,
  lastOrderPlayer: () => lastOrderPlayer,
  endOrder,
  setAwaitReply: player => { awaitReply = { player, until: replyUntil() } },
  setAwaitConfirm: (player, msg) => { awaitConfirm = { player, msg, until: confirmUntil() } },
  touch: () => { lastCommandAt = Date.now() },
  setIdle: on => { idle.setEnabled(on); lastCommandAt = Date.now(); if (!on) stopMotion(); return on },
  events: n => recent.slice(-n).map(fmt).join('\n') || 'no events'
})
ctx.memory = memory = require('../lib/memory-manager')(path.join(WORLD_DIR, 'memory.json'))
Object.assign(ctx, helpers = require('../lib/helpers')(ctx))
Object.assign(ctx, protection = require('../lib/protection')(ctx))
Object.assign(ctx, reflexes = require('../lib/reflexes')(ctx))
idle = require('../lib/idle')(ctx)

function loadSkills () {
  skills = optimization.loadCommands(ctx)
  return `commands loaded: ${Object.keys(skills.tasks).length} tasks, ${Object.keys(skills.instant).length} instant`
}
loadSkills()

// playbooks reload by themselves when edited
function onPlaybookChange (name, err) {
  if (err) return log('error', `optimization/${name} not reloaded: ${err.message}`)
  protection.clearProtectCache()
  if (name === 'idle') idle.reset()
  if (name === 'movement' && spawned) { setMoves(movesOpts); bot.pathfinder.thinkTimeout = opt('movement').thinkTimeoutMs }
  log('optimization', `${name} reloaded`)
}
optimization.watch(onPlaybookChange)

// ================================================================ command dispatch
const CORE = {
  events: ({ n = 30 }) => ctx.events(n),
  reload: () => {
    config = loadJson(METADATA_FILE, config)
    for (const f of ['./smalltalk', './questions', './filter']) delete require.cache[require.resolve(f)]
    filter = require('./filter')
    const books = optimization.reload()
    if (spawned) applyServerSettings()
    protection.clearProtectCache()
    idle.reset()
    return `metadata, filter and ${books.length} task folders reloaded; ${loadSkills()}`
  },
  quit: () => { noReconnect = true; stopAll('quit'); if (bot) bot.quit('bye'); return 'disconnected (process keeps running; use connect)' },
  shutdown: () => { noReconnect = true; shutdown(); return 'bot stopped' }, // ends the process, on any OS
  connect: () => { if (spawned) return 'already connected'; reconnectAttempts = 0; start(); return 'connecting' },
  worlds: () => worlds.list().map(n => n + (n === worldName ? ' (current)' : '')).join('\n') || 'none',
  forgetworld: async ({ name }) => { // cannot be undone
    touchOrder()
    const folder = name === undefined ? worldName : worlds.find(name) // unknown name: fails before asking
    await requireConfirm()
    return forgetWorld(folder)
  },
  status: () => `${spawned ? 'connected' : 'offline'} to ${serverName} (${server.host}:${server.port})`
}
// Delete what is saved about one server (default: the one the bot is on, which then starts empty).
function forgetWorld (text) {
  const name = text === undefined ? worldName : worlds.find(text)
  if (name !== worldName) worlds.remove(name)
  else { // still in use: empty it instead of removing files that are open
    memory.clear()
    fs.truncateSync(LOG_FILE)
    recent.length = 0
    protection.clearProtectCache()
  }
  log('worlds', `saved data for ${name} deleted`)
  return `deleted saved data for ${name}`
}
async function handleCommand ({ cmd, args = {}, wait }) {
  const o = order
  const last = args.last === true // last step of the order: say done and end it when it worked
  delete args.last
  if (args.stacks !== undefined) { args.count = args.stacks * 64; delete args.stacks }
  const told = e => { e.message += ' [player told]'; return e }
  if (CORE[cmd]) {
    try {
      const r = await CORE[cmd](args)
      if (last) finishOrder(o)
      return r
    } catch (e) { throw reportFailure(e, o, last) ? told(e) : e }
  }
  if (!spawned) throw new Error('bot is not connected to the server')
  touchOrder() // Claude is still working on the order
  if (skills.instant[cmd]) { const r = await skills.instant[cmd](args); if (last) finishOrder(o); return r }
  const fn = skills.tasks[cmd]
  if (!fn) throw new Error(`unknown command ${cmd}. Commands: ${[...Object.keys(CORE), ...Object.keys(skills.instant), ...Object.keys(skills.tasks)].join(', ')}`)
  if (!order && Date.now() < blockedUntil) throw new Error('refused: the player just stopped or cancelled this order; do not continue it')
  // A reflex (fight, eat, escape) is short: wait for it instead of failing the command.
  for (let t = 0; reflex && t < 120; t++) await sleep(500)
  if (reflex) throw new Error(`busy with reflex "${reflex.name}" for over a minute; retry later`)
  let replied = false
  const cancelled = e => /^cancelled \(/.test(e.message) // replaced by a newer command, stop, @cancel: not a failure
  const ackTimer = setTimeout(() => acknowledge(o), 700) // not when it fails at once (missing tool ...)
  const p = runTask(cmd, fn, args).then(
    r => {
      clearTimeout(ackTimer)
      const ended = last && o && o === order
      if (last) finishOrder(o, args.result); else acknowledge(o)
      if (replied) log('task', `${cmd} done: ${r}`, !ended) // background task finished: wake Claude if there is more to do
      return r
    },
    e => {
      clearTimeout(ackTimer)
      const known = !cancelled(e) && reportFailure(e, o, last)
      if (known) told(e)
      if (replied) log('task', `${cmd} ${cancelled(e) ? 'ended' : 'failed'}: ${e.message}`, !cancelled(e) && !known)
      throw e
    })
  const seconds = wait ?? (skills.quickWait || {})[cmd] ?? 60
  const TIMEOUT = Symbol('timeout')
  const r = await Promise.race([p, sleep(seconds * 1000).then(() => TIMEOUT)])
  if (r === TIMEOUT) { replied = true; p.catch(() => {}); return `${cmd} running; failures will be reported` }
  return r
}

// ================================================================ local control API (127.0.0.1 only)
const api = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost')
  res.setHeader('Content-Type', 'text/plain; charset=utf-8')
  if (req.method === 'GET' && url.pathname === '/wait') {
    if (pending.length) return res.end(pending.splice(0).map(fmt).join('\n'))
    const w = { res, timer: setTimeout(() => { const i = waiters.indexOf(w); if (i >= 0) waiters.splice(i, 1); res.end('timeout: no new events') }, Number(url.searchParams.get('timeout') || 1500) * 1000) }
    waiters.push(w)
    res.on('close', () => { clearTimeout(w.timer); const i = waiters.indexOf(w); if (i >= 0) waiters.splice(i, 1) })
    return
  }
  if (req.method === 'POST' && url.pathname === '/cmd') {
    let body = ''
    req.on('data', c => { body += c })
    req.on('end', async () => {
      try { res.end(String(await handleCommand(JSON.parse(body || '{}')))) } catch (e) { res.statusCode = 400; res.end('error: ' + e.message) }
    })
    return
  }
  res.statusCode = 404; res.end('use POST /cmd or GET /wait')
})
api.requestTimeout = 0
api.on('error', e => { console.error(`control API: ${e.message} (is another bot already running?)`); process.exit(1) })
const CONTROL_PORT = Number(process.env.CLAUDEFLAYER_PORT) || config.control.port // CLAUDEFLAYER_PORT: several bots at once
api.listen(CONTROL_PORT, config.control.host, () => log('control', `API on http://${config.control.host}:${CONTROL_PORT}, server profile "${serverName}"`))

if (!(OWNERS_ENV || config.owners).length) log('warning', 'owners is empty: any player can give instructions')
start()
