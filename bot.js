'use strict'
// ClaudeBot core: connection, safety reflexes, idle behaviour, build protection, memory cache,
// chat intake and the local control API. Skills (what Claude can order) live in lib/skills.js
// and can be hot-reloaded with the `reload` command, so code changes never need a reconnect.
//
// Priority: danger reflexes > Claude's commands > idle actions (idle.json).
// Usage: node bot.js [serverName]      (server profiles are in config.json -> servers)
const fs = require('fs')
const path = require('path')
const http = require('http')
const mineflayer = require('mineflayer')
const { pathfinder, Movements, goals } = require('mineflayer-pathfinder')
const { Vec3 } = require('vec3')

const DIR = __dirname
const CONFIG_FILE = path.join(DIR, 'config.json')
const IDLE_FILE = path.join(DIR, 'idle.json')
const MEMORY_FILE = path.join(DIR, 'memory.json')
const LOG_DIR = path.join(DIR, 'logs')
fs.mkdirSync(LOG_DIR, { recursive: true })
const LOG_FILE = path.join(LOG_DIR, 'events.log')
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function loadJson (file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch (e) {
    if (fallback !== undefined) return fallback
    throw new Error(`${path.basename(file)}: ${e.message}`)
  }
}
let config = loadJson(CONFIG_FILE)
const serverName = process.argv[2] || config.defaultServer
const server = config.servers[serverName]
if (!server) { console.error(`Unknown server "${serverName}". Known: ${Object.keys(config.servers).join(', ')}`); process.exit(1) }
const R = () => config.reflexes
const MSG = () => config.messages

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

// ================================================================ memory cache (memory.json)
const memory = (() => {
  const d = loadJson(MEMORY_FILE, {})
  const m = {
    places: d.places || {}, // name -> { x, y, z, owner, note }
    zones: d.zones || [], // { name, owner, min:[x,y,z], max:[x,y,z] } never dig/place inside (+margin)
    resources: d.resources || {}, // block name -> [[x,y,z], ...] last seen
    players: d.players || {}, // name -> { pos:[x,y,z], seen: iso }
    playerBlocks: new Set(d.playerBlocks || []), // "x,y,z" blocks players placed while the bot watched
    notes: d.notes || []
  }
  let timer = null
  m.flush = () => {
    clearTimeout(timer); timer = null
    const out = { places: m.places, zones: m.zones, resources: m.resources, players: m.players, notes: m.notes, playerBlocks: [...m.playerBlocks].slice(-20000) }
    const text = JSON.stringify(out, null, 1).replace(/\[\s*(-?\d+),\s*(-?\d+),\s*(-?\d+)\s*\]/g, '[$1, $2, $3]')
    fs.writeFileSync(MEMORY_FILE + '.tmp', text)
    fs.renameSync(MEMORY_FILE + '.tmp', MEMORY_FILE)
  }
  m.save = () => { if (!timer) timer = setTimeout(m.flush, 3000) }
  m.addZone = z => { m.zones = m.zones.filter(o => o.name !== z.name); m.zones.push(z); m.save() }
  m.zoneAt = (p, margin = 0) => m.zones.find(z =>
    p.x >= z.min[0] - margin && p.x <= z.max[0] + margin &&
    p.y >= z.min[1] - margin && p.y <= z.max[1] + margin &&
    p.z >= z.min[2] - margin && p.z <= z.max[2] + margin)
  m.addResource = (name, positions) => {
    const keep = new Map((m.resources[name] || []).map(p => [p.join(','), p]))
    for (const p of positions) keep.set(`${p.x},${p.y},${p.z}`, [p.x, p.y, p.z])
    m.resources[name] = [...keep.values()].slice(-30)
    m.save()
  }
  return m
})()
function shutdown () { try { memory.flush() } catch {} try { bot && bot.quit() } catch {} setTimeout(() => process.exit(0), 300) }
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)

// ================================================================ build protection (rule: never break player builds)
const ARTIFICIAL = /planks|_slab$|_stairs$|_fence|_wall$|_door$|trapdoor|glass|wool|carpet|bricks|brick_|concrete|terracotta|torch|lantern|chest|barrel|furnace|smoker|crafting_table|_bed$|ladder|_sign$|_hanging_sign|banner|bookshelf|lectern|anvil|hopper|dispenser|dropper|piston|observer|redstone|repeater|comparator|lever|_button$|pressure_plate|rail$|smooth_|polished_|chiseled_|cut_|stripped_|quartz|_block$|bell$|campfire|composter|cauldron|loom|cartography|fletching|smithing|stonecutter|grindstone|enchanting|brewing|beacon|flower_pot|candle|scaffolding|^target$|^tnt$|^cobblestone$|^sponge$|^jukebox$|note_block|^bed$|shulker_box|ender_chest|respawn_anchor|lodestone|crafter|decorated_pot|chain$|iron_bars|^glowstone$|sea_lantern|^bricks$|daylight_detector/
const NATURAL = /^(grass_block|snow_block|brown_mushroom_block|red_mushroom_block|mushroom_stem|magma_block|moss_block|packed_ice|blue_ice|dripstone_block|amethyst_block|budding_amethyst|bone_block|slime_block|honey_block|sculk|sculk_catalyst|nether_wart_block|warped_wart_block|dried_kelp_block|terracotta|(white|orange|yellow|red|brown|light_gray)_terracotta|raw_\w+_block|mud|packed_mud|calcite|tuff|basalt|polished_basalt|smooth_basalt|quartz_ore|nether_quartz_ore)$/
function isArtificial (b) {
  if (!b || b.boundingBox === 'empty' && !/torch|rail|button|lever|pressure_plate|sign|carpet|redstone|flower_pot|candle/.test(b.name)) return false
  if (/_log$|_wood$|_stem$|_hyphae$/.test(b.name) && !/^stripped_/.test(b.name)) {
    const axis = b.getProperties && b.getProperties().axis
    return axis === 'x' || axis === 'z' // sideways logs are almost always built
  }
  return ARTIFICIAL.test(b.name) && !NATURAL.test(b.name)
}
// Returns a reason string if digging/placing at p would touch or come near a player build, else null.
function isProtected (p, margin = config.protection.margin, zoneMargin = Math.max(margin, config.protection.zoneMargin ?? margin)) {
  p = new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z))
  const z = memory.zoneAt(p, margin === 0 ? 0 : zoneMargin)
  if (z) return `near ${z.name}`
  for (let dx = -margin; dx <= margin; dx++) {
    for (let dy = -margin; dy <= margin; dy++) {
      for (let dz = -margin; dz <= margin; dz++) {
        const q = p.offset(dx, dy, dz)
        if (memory.playerBlocks.has(`${q.x},${q.y},${q.z}`)) return `near a player-placed block at ${q.x},${q.y},${q.z}`
        const b = bot.blockAt(q)
        if (isArtificial(b)) return `near ${b.name} at ${q.x},${q.y},${q.z}`
      }
    }
  }
  return null
}
const protectCache = new Map()
setInterval(() => protectCache.clear(), 10000)
function protectedCached (p) { // breaking: full margins
  const k = `b${p.x},${p.y},${p.z}`
  if (!protectCache.has(k)) protectCache.set(k, isProtected(p))
  return protectCache.get(k)
}
function placeBlockedCached (p) { // placing step blocks: only not inside a build or touching it
  const k = `p${p.x},${p.y},${p.z}`
  if (!protectCache.has(k)) protectCache.set(k, isProtected(p, 1, 0))
  return protectCache.get(k)
}
let botPlacingUntil = 0
function onBlockUpdate (oldB, newB) { // remember blocks that players place
  if (!newB || !oldB || oldB.type === newB.type || Date.now() < botPlacingUntil) return
  if (newB.boundingBox === 'empty' || /water|lava|fire|snow|vine|leaves|sand$|gravel|powder|bubble/.test(newB.name)) return
  if (oldB.boundingBox !== 'empty' && !/water|lava/.test(oldB.name)) return
  const p = newB.position
  const c = p.offset(0.5, 0.5, 0.5)
  const others = Object.values(bot.players).filter(pl => pl.entity && pl.username !== bot.username).map(pl => pl.entity.position.distanceTo(c))
  if (!others.length || Math.min(...others) >= 7) return
  if (bot.entity && bot.entity.position.distanceTo(c) <= Math.min(...others)) return // the bot is closer: its own step block
  memory.playerBlocks.add(`${p.x},${p.y},${p.z}`)
  protectCache.clear()
  memory.save()
}

// ================================================================ movement profiles
// default: never break or place blocks while walking (no tunnelling through houses, no pillars).
// mining: may dig and scaffold, but never at or near protected blocks.
function makeMoves ({ dig = false, scaffold = false } = {}) {
  const m = new Movements(bot)
  m.allowSprinting = true
  m.allowParkour = true
  m.canOpenDoors = false // pathfinder's own door logic is unreliable; skills.passDoor handles doors
  m.canDig = dig
  if (!scaffold) { m.scafoldingBlocks = []; m.allow1by1towers = false }
  m.exclusionAreasBreak = [b => protectedCached(b.position) ? 1000 : 0]
  m.exclusionAreasPlace = [b => placeBlockedCached(b.position) ? 1000 : 0]
  return m
}
let movesOpts = {}
function setMoves (opts = {}) { movesOpts = opts; bot.pathfinder.setMovements(makeMoves(opts)) }

// ================================================================ bot lifecycle
let bot = null
let spawned = false
let timers = []
let reconnectDelay = 5000
let reconnectAttempts = 0
let noReconnect = false

function start () {
  noReconnect = false
  bot = mineflayer.createBot({
    host: server.host,
    port: server.port,
    version: server.version === 'auto' ? false : server.version,
    username: config.account.username,
    auth: config.account.auth
  })
  bot.loadPlugin(pathfinder)
  bot.once('spawn', onFirstSpawn)
  bot.on('chat', (u, m) => onChat(u, m, false))
  bot.on('whisper', (u, m) => onChat(u, m, true))
  bot.on('entityHurt', onHurt)
  bot.on('blockUpdate', onBlockUpdate)
  bot.on('playerCollect', collector => { if (collector === bot.entity) scheduleArmor() })
  bot.on('death', () => { log('death', `died at ${pos()}`, true); stopAll('died') })
  bot.on('kicked', r => {
    if (!config.reconnect.onKick) noReconnect = true
    log('kicked', typeof r === 'string' ? r : JSON.stringify(r), true)
  })
  bot.on('error', e => log('error', e.message, spawned))
  bot.on('end', reason => {
    timers.forEach(clearInterval); timers = []
    const was = spawned
    spawned = false; task = null; reflex = null; dropSuspended('disconnected'); order = null; awaitReply = null; awaitConfirm = null
    if (noReconnect) { log('disconnected', `${reason}; staying offline (use the connect command)`, was); return }
    if (++reconnectAttempts > config.reconnect.maxAttempts) { log('disconnected', `${reason}; gave up after ${config.reconnect.maxAttempts} attempts`, true); return }
    log('disconnected', `${reason}; reconnecting in ${reconnectDelay / 1000}s`, was)
    setTimeout(start, reconnectDelay)
    reconnectDelay = Math.min(reconnectDelay * 2, 60000)
  })
}

function onFirstSpawn () {
  spawned = true; reconnectDelay = 5000; reconnectAttempts = 0
  setMoves()
  bot.pathfinder.thinkTimeout = 5000
  lastCommandAt = Date.now()
  timers.push(setInterval(() => safe(dangerTick), 250))
  timers.push(setInterval(() => safe(idleTick), 500))
  timers.push(setInterval(() => safe(rememberPlayers), 10000))
  timers.push(setInterval(pumpChat, config.chat.minIntervalMs))
  setTimeout(scheduleArmor, 2000)
  log('spawn', `joined ${serverName} as ${bot.username} (MC ${bot.version}) at ${pos()}`, true)
}
const safe = fn => { try { const p = fn(); if (p && p.catch) p.catch(e => log('error', e.message)) } catch (e) { log('error', e.message) } }

function rememberPlayers () {
  for (const p of Object.values(bot.players)) {
    if (!p.entity || p.username === bot.username) continue
    const e = p.entity.position
    memory.players[p.username] = { pos: [Math.floor(e.x), Math.floor(e.y), Math.floor(e.z)], seen: new Date().toISOString() }
  }
  memory.save()
}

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
  const t = MSG()[key]
  if (t === undefined) return null
  return t.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '')
}

// ================================================================ chat in
let awaitConfirm = null // { player, until }
const HARM_VERB = /\b(kill|murder|attack|hurt|harm|hit|punch|shoot|slay|burn|trap|grief|damage|fight|stab|drown|explode|blow\s+up|knock\s*back)\b\s+(?:the\s+|a\s+|an\s+|that\s+|this\s+)?([\w.]+)/i
const PEOPLE = new Set(['me', 'him', 'her', 'them', 'us', 'player', 'players', 'everyone', 'everybody', 'people', 'someone', 'somebody', 'anyone', 'all', 'human', 'humans'])
function isHarmRequest (text) {
  const m = text.match(HARM_VERB)
  if (!m) return false
  const target = m[2].toLowerCase()
  if (PEOPLE.has(target)) return true
  return Object.keys(bot.players).some(n => n.toLowerCase() === target && n !== bot.username)
}

// ---- orders: who the bot is working for right now (one player at a time)
// An order starts when an @claude instruction is accepted and lasts while a task runs or is paused by a
// reflex, while the bot waits for that player's answer, and for orders.graceSec after the last activity
// (Claude thinking between commands). `free`, @cancel, !stop and stop end it at once.
let order = null // { player, text, at, last }
let awaitReply = null // { player, until }  the bot asked this player something (need / confirm ...)
const ORD = () => config.orders || {}
function touchOrder () { if (order) order.last = Date.now() }
function endOrder (why) {
  if (order) log('order', `${order.player}'s order ended: ${why}`)
  order = null; awaitReply = null; awaitConfirm = null
}
const waitingFor = p => (awaitReply && awaitReply.player === p && Date.now() < awaitReply.until) ||
  (awaitConfirm && awaitConfirm.player === p && Date.now() < awaitConfirm.until)
function orderBusy () {
  if (!order) return false
  if (task || suspended || waitingFor(order.player)) return true
  if (Date.now() - order.last < (ORD().graceSec ?? 30) * 1000) return true
  endOrder('finished'); return false
}

const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
function onChat (username, message, whisper) {
  if (!bot || username === bot.username) return
  const msg = String(message).trim()
  const lower = msg.toLowerCase()
  log('chat', `${username}${whisper ? ' (whisper)' : ''}: ${msg}`)
  if (config.owners.length && !config.owners.includes(username)) return
  if (lower === '!stop') return playerStop(username, '!stop')

  // a bare yes/no right after the bot asked this player for confirmation
  if (awaitConfirm && awaitConfirm.player === username && Date.now() < awaitConfirm.until) {
    const yes = /^(yes|y|yeah|yep|sure|ok|okay|continue|go|do it)[.!]*$/i.test(msg)
    const no = /^(no|n|nope|cancel|stop|don'?t)[.!]*$/i.test(msg)
    if (yes || no) {
      awaitConfirm = null; awaitReply = null
      log('instruction', `${username}: CONFIRM ${yes ? 'yes' : 'no'}`, true)
      if (no) endOrder('declined'); else touchOrder()
      return
    }
  }

  // @cancel (also "@cancle", "@claude cancel"): drop the current order so another one can be given
  if (/^@(cancel|cancle)\b/i.test(msg)) return playerCancel(username)

  // Only messages that START with the prefix (default "@claude") are orders. No bare "claude ...",
  // no bot name, no plain whispers: anything else is ordinary chat and is ignored.
  const m = msg.match(new RegExp(`^${esc(config.prefix)}(?![\\w])[\\s,:]*`, 'i'))
  if (!m) return
  const text = msg.slice(m[0].length).trim()
  if (!text) return
  if (/^(cancel|cancle)\b/i.test(text)) return playerCancel(username)
  if (/^(stop|stay|stop following( me)?)[.!]*$/i.test(text)) return playerStop(username, `${config.prefix} ${text}`)

  if (isHarmRequest(text)) { say(MSG().harm); log('denied', `${username}: ${text}`); return } // rule 3, no tokens spent

  // busy with someone's order: answer locally (no tokens), unless this player is answering the bot's question
  const answering = order && order.player === username && waitingFor(username)
  if (orderBusy() && !answering) {
    say(template('busy', { player: order.player }) || `Currently I'm working with ${order.player}'s task, sorry.`)
    log('busy', `${username}: ${text} (working on ${order.player}'s order: ${order.text})`)
    return
  }
  if (answering) { awaitReply = null; touchOrder() } else order = { player: username, text, at: Date.now(), last: Date.now() }
  log('instruction', `${username}${whisper ? ' (whisper)' : ''}: ${text}${answering ? ' (answer)' : ''}`, true)
  if (config.chat.autoAck) say(MSG().ok)
}
function playerStop (username, how) {
  stopAll(`${how} from ${username}`, true)
  endOrder(`${how} from ${username}`)
  say(MSG().ok)
  log('stop', `${how} from ${username}: everything stopped, idle paused`, true)
}
function playerCancel (username) {
  if (!order && !task && !suspended) { log('cancel', `${username}: nothing to cancel`); return }
  const whose = order ? `${order.player}'s order (${order.text})` : 'the current task'
  cancelTask(`cancelled by ${username}`)
  dropSuspended(`cancelled by ${username}`)
  stopMotion(); setMoves()
  endOrder(`cancelled by ${username}`)
  say(MSG().ok)
  log('cancel', `${username} cancelled ${whose}. Do not continue it.`, true)
}

// ================================================================ tasks (Claude's commands)
let task = null
let suspended = null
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
  if (pauseIdle) idlePaused = true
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
  lastCommandAt = Date.now(); idleActive = false; idlePaused = false // a new order ends a stop-pause
  try {
    return await fn(args, token)
  } catch (e) {
    if (token.suspension) return await token.suspension.promise // paused by a reflex: follow the resumed run
    throw e
  } finally {
    if (isCurrent(token)) task = null
    // Only reset movements if nothing else has taken over. Before, a cancelled task finishing late
    // reset the movements of the task that had replaced it (the resumed `mine` lost dig/scaffold).
    if (!task && !reflex) setMoves()
    touchOrder()
    lastCommandAt = Date.now()
  }
}

// ================================================================ reflexes (the only self-started actions)
let reflex = null
let reflexSeq = 0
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
const active = id => reflex && reflex.id === id
function isHostile (e) { return e.type === 'hostile' || e.kind === 'Hostile mobs' }
const RANGED = /skeleton|stray|bogged|pillager|blaze|ghast|witch|drowned|breeze/
function label (e) { return e.username || e.name || 'entity' }
function dist (e) { return e.position.distanceTo(bot.entity.position) }

// Can the bot clearly see this entity? (in range and no solid block between its eyes and the target)
function canSee (e, range) {
  if (!e || !e.position || dist(e) > range) return false
  const eye = bot.entity.position.offset(0, bot.entity.eyeHeight || 1.62, 0)
  const target = e.position.offset(0, (e.height || 1) * 0.6, 0)
  const d = eye.distanceTo(target)
  const hit = bot.world.raycast(eye, target.minus(eye).normalize(), d, b => b.boundingBox === 'block')
  return !hit || hit.position.offset(0.5, 0.5, 0.5).distanceTo(eye) >= d - 0.7
}
// A player got hurt: if a hostile mob is next to them and the bot can clearly see it, fight it. No retreat.
function onPlayerHurt (player) {
  if (!R().helpPlayers || player.username === bot.username) return
  if (reflex && (reflex.name === 'escape' || (reflex.name === 'defend' && reflex.guarding))) return
  let mob = null
  for (const e of Object.values(bot.entities)) {
    if (!e.position || !isHostile(e)) continue
    const d = e.position.distanceTo(player.position)
    if (d < (RANGED.test(e.name) ? 20 : 5) && (!mob || d < mob.position.distanceTo(player.position))) mob = e
  }
  if (!mob || !canSee(mob, R().helpRange)) return
  defend(mob, player.username)
}

function onHurt (entity) {
  if (!spawned || !bot.entity) return
  if (entity.type === 'player' && entity.id !== bot.entity.id) return onPlayerHurt(entity)
  if (entity.id !== bot.entity.id) return
  if (reflex && ['escape', 'retreat'].includes(reflex.name)) return
  if (reflex && reflex.guarding) return // defending a player: keep fighting whatever it costs
  // Players hitting the bot are ignored. Only hostile mobs trigger a reaction.
  let mob = null
  for (const e of Object.values(bot.entities)) {
    if (e === bot.entity || !e.position || !isHostile(e)) continue
    const d = dist(e)
    if (d < (RANGED.test(e.name) ? 20 : 6) && (!mob || d < dist(mob))) mob = e
  }
  if (!mob || R().onMobAttack !== 'fight') return
  if (bot.health <= R().retreatHealthBelow && retreatToPlayer(mob)) return
  defend(mob)
}
function nearestPlayer (range) {
  return bot.nearestEntity(e => e.type === 'player' && e.username !== bot.username && dist(e) <= range)
}
// guarding = name of the player being defended: then it never retreats.
async function defend (target, guarding = null) {
  if (reflex && reflex.name === 'defend' && reflex.target === target.id) return
  const id = beginReflex('defend', guarding ? `defending ${guarding} from ${label(target)}` : `fighting ${label(target)}`)
  reflex.target = target.id
  reflex.guarding = guarding
  await equipWeapon()
  bot.pathfinder.setGoal(new goals.GoalFollow(target, 2), true)
  const started = Date.now()
  while (active(id)) {
    const e = bot.entities[target.id]
    if (!e || !e.isValid) return endReflex(`${label(target)} gone`)
    if (dist(e) > (guarding ? 24 : 16) || Date.now() - started > (guarding ? 60000 : 30000)) return endReflex('target out of range')
    if (!guarding && bot.health <= R().retreatHealthBelow && retreatToPlayer(e)) return
    if (dist(e) < 3.5) { await bot.lookAt(e.position.offset(0, e.height * 0.8, 0), true); bot.attack(e) }
    await sleep(600)
  }
}
// Low health: run to the nearest player instead of running away. Returns false if nobody is in range.
function retreatToPlayer (mob) {
  const p = nearestPlayer(R().retreatPlayerRange)
  if (!p) return false
  const id = beginReflex('retreat', `low health (${Math.round(bot.health)}), going to ${p.username}`)
  bot.pathfinder.setGoal(new goals.GoalFollow(p, 2), true)
  const started = Date.now()
  ;(async () => {
    while (active(id)) {
      const pl = bot.entities[p.id]
      if (!pl) return endReflex(`${p.username} out of sight`)
      if (dist(pl) < 3.5 || Date.now() - started > 20000) return endReflex(`with ${p.username}`)
      await sleep(400)
    }
  })().catch(e => log('error', e.message))
  return true
}
const hazardAt = p => { const b = bot.blockAt(p); return !!b && /lava|fire/.test(b.name) }
function inHazard () { return bot.entity.isInLava || hazardAt(bot.entity.position) }
function findSafeSpot (radius) {
  const spots = bot.findBlocks({ matching: b => b.boundingBox === 'block' && !/magma|cactus|lava|fire/.test(b.name), useExtraInfo: true, maxDistance: radius, count: 200 })
  return spots
    .filter(p => [1, 2].every(dy => { const b = bot.blockAt(p.offset(0, dy, 0)); return b && b.boundingBox === 'empty' && !/lava|fire/.test(b.name) }))
    .sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position))[0]
}
async function escapeHazard () {
  const id = beginReflex('escape', 'in lava/fire, getting out')
  const spot = findSafeSpot(8)
  const started = Date.now()
  while (active(id)) {
    const elapsed = Date.now() - started
    if (!inHazard() && elapsed > 400) { bot.clearControlStates(); return endReflex('safe') }
    if (elapsed > 10000) { bot.clearControlStates(); return endReflex('no way out found') }
    if (spot) await bot.lookAt(spot.offset(0.5, 1.6, 0.5), true)
    for (const c of ['forward', 'jump', 'sprint']) bot.setControlState(c, true)
    await sleep(150)
  }
}
const BAD_FOOD = new Set(['rotten_flesh', 'spider_eye', 'poisonous_potato', 'pufferfish', 'suspicious_stew', 'chorus_fruit'])
let eating = false
let lastFoodAsk = 0
async function maybeEat () {
  if (eating || (reflex && reflex.name !== 'surface')) return
  if (!(bot.food <= R().eatWhenFoodBelow || (bot.health < 14 && bot.food < 20))) return
  const foods = bot.registry.foodsByName
  const food = bot.inventory.items().filter(i => foods[i.name] && !BAD_FOOD.has(i.name)).sort((a, b) => foods[b.name].foodPoints - foods[a.name].foodPoints)[0]
  if (!food) {
    // really hungry and nothing to eat: ask the players (no Claude needed), at most every askFoodEverySec
    if (bot.food < R().askFoodBelow && Date.now() - lastFoodAsk > R().askFoodEverySec * 1000) {
      lastFoodAsk = Date.now()
      say(MSG().askFood)
      log('hunger', `food ${bot.food}, no food: asked players`)
    }
    return
  }
  lastFoodAsk = 0
  eating = true
  const held = bot.heldItem && bot.heldItem.name
  try { await bot.equip(food, 'hand'); await bot.consume(); log('eat', `ate ${food.name}`) } catch (e) { log('eat', `could not eat: ${e.message}`) } finally {
    eating = false
    const back = held && bot.inventory.items().find(i => i.name === held)
    if (back) bot.equip(back, 'hand').catch(() => {})
  }
}
async function dangerTick () {
  if (!spawned || !bot.entity) return
  if (inHazard()) { if (!reflex || reflex.name !== 'escape') escapeHazard().catch(e => log('error', e.message)); return }
  const air = bot.oxygenLevel
  if (bot.entity.isInWater && air !== undefined && air < 8 && !reflex) { beginReflex('surface', `low air (${air})`); bot.setControlState('jump', true) }
  if (reflex && reflex.name === 'surface' && (air >= 18 || !bot.entity.isInWater)) endReflex('breathing')
  await maybeEat()
}

// ================================================================ armor (equip the best armor it carries)
const ARMOR_TIERS = ['netherite', 'diamond', 'iron', 'chainmail', 'turtle', 'golden', 'leather']
const ARMOR_SLOTS = { head: [5, /_helmet$|turtle_helmet/], torso: [6, /_chestplate$/], legs: [7, /_leggings$/], feet: [8, /_boots$/] }
let armorTimer = null
function scheduleArmor () { if (!config.autoArmor) return; clearTimeout(armorTimer); armorTimer = setTimeout(() => safe(equipBestArmor), 800) }
async function equipBestArmor () {
  if (!spawned || reflex || task) return
  const tier = n => { const i = ARMOR_TIERS.findIndex(t => n.startsWith(t)); return i < 0 ? 99 : i }
  for (const [dest, [slot, re]] of Object.entries(ARMOR_SLOTS)) {
    const worn = bot.inventory.slots[slot]
    const best = bot.inventory.items().filter(i => re.test(i.name)).sort((a, b) => tier(a.name) - tier(b.name))[0]
    if (best && (!worn || tier(best.name) < tier(worn.name))) { await bot.equip(best, dest); log('armor', `wearing ${best.name}`) }
  }
}

// ================================================================ idle (idle.json)
let idleCfg = loadJson(IDLE_FILE, null)
let idleEnabled = true
let idlePaused = false
let idleActive = false
let idleBusy = false
let idleFollowing = null
let patrolIndex = 0
fs.watchFile(IDLE_FILE, { interval: 2000 }, () => { idleCfg = loadJson(IDLE_FILE, idleCfg); patrolIndex = 0; idleFollowing = null; log('idle', 'idle.json reloaded') })
async function idleTick () {
  if (!spawned || !idleEnabled || idlePaused || !idleCfg || task || reflex || eating) { idleActive = false; idleFollowing = null; return }
  if (Date.now() - lastCommandAt < (idleCfg.startAfterSeconds || 30) * 1000) return
  if (!idleActive) { idleActive = true; log('idle', 'idle actions started') }
  if (idleBusy) return
  idleBusy = true
  try {
    let moved = false
    for (const a of idleCfg.actions || []) {
      if (a.type === 'followNearestPlayer' && !moved) {
        moved = true
        const p = nearestPlayer(a.range || 48)
        if (!p) { idleFollowing = null; continue }
        if (idleFollowing !== p.id) { idleFollowing = p.id; bot.pathfinder.setGoal(new goals.GoalFollow(p, a.distance || 3), true) }
      } else if (a.type === 'lookAtNearestPlayer' && !bot.pathfinder.isMoving()) {
        const p = nearestPlayer(a.range || 16)
        if (p) await bot.lookAt(p.position.offset(0, p.height, 0))
      } else if (a.type === 'stayNear' && !moved) {
        moved = true
        const p = bot.players[a.player] && bot.players[a.player].entity
        if (p && dist(p) > (a.distance || 5) && !bot.pathfinder.isMoving()) bot.pathfinder.setGoal(new goals.GoalNear(p.position.x, p.position.y, p.position.z, Math.max(1, (a.distance || 5) - 2)))
      } else if (a.type === 'patrol' && !moved && Array.isArray(a.points) && a.points.length) {
        moved = true
        if (!bot.pathfinder.isMoving()) {
          const [x, y, z] = a.points[patrolIndex % a.points.length]
          if (bot.entity.position.distanceTo(new Vec3(x, y, z)) < 2) patrolIndex++
          const [nx, ny, nz] = a.points[patrolIndex % a.points.length]
          bot.pathfinder.setGoal(new goals.GoalNear(nx, ny, nz, 1))
        }
      } else if (a.type === 'standStill') moved = true
    }
  } finally { idleBusy = false }
}

// ================================================================ shared helpers (also used by skills)
const pos = () => { const p = bot.entity.position; return `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}` }
const DIRS = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] }
function facing () {
  const dx = -Math.sin(bot.entity.yaw); const dz = -Math.cos(bot.entity.yaw)
  return Math.abs(dx) > Math.abs(dz) ? (dx > 0 ? 'east' : 'west') : (dz > 0 ? 'south' : 'north')
}
function countItem (name) { return bot.inventory.items().filter(i => i.name === name).reduce((n, i) => n + i.count, 0) }
function invText () {
  const totals = {}
  for (const i of bot.inventory.items()) totals[i.name] = (totals[i.name] || 0) + i.count
  return 'inv: ' + (Object.entries(totals).map(([n, c]) => `${c} ${n}`).join(', ') || 'empty')
}
function nearbyText (radius = 16) {
  const list = Object.values(bot.entities).filter(e => e !== bot.entity && e.position && dist(e) <= radius)
    .sort((a, b) => dist(a) - dist(b)).slice(0, 15).map(e => `${label(e)}${isHostile(e) ? '(hostile)' : ''} ${dist(e).toFixed(0)}m`)
  return 'nearby: ' + (list.join(', ') || 'nothing')
}
function stateText () {
  const dim = String(bot.game.dimension || '').replace('minecraft:', '')
  const zone = memory.zoneAt(bot.entity.position.floored())
  const worn = [5, 6, 7, 8].map(s => bot.inventory.slots[s]).filter(Boolean).map(i => i.name.split('_')[0])
  return [
    `pos ${pos()} ${dim} facing ${facing()}${zone ? ` in "${zone.name}"` : ''} | hp ${bot.health === undefined ? '?' : Math.round(bot.health)} food ${bot.food ?? '?'} | time ${bot.time.timeOfDay}`,
    `hand: ${bot.heldItem ? bot.heldItem.name : 'empty'} | armor: ${worn.join(',') || 'none'} | task: ${task ? task.name : suspended ? suspended.name + ' (paused by reflex)' : 'none'} | reflex: ${reflex ? reflex.name : 'none'} | idle: ${idleActive ? 'running' : !idleEnabled ? 'off' : idlePaused ? 'paused (stopped by player)' : 'waiting'}`,
    `order: ${order ? `${order.player}: ${order.text}` : 'none'}`,
    nearbyText(24),
    invText()
  ].join('\n')
}
function playerEntity (name) {
  const p = bot.players[name]
  if (!p || !p.entity) throw new Error(`player ${name} is not in view`)
  return p.entity
}
function blockId (name) { const b = bot.registry.blocksByName[name]; if (!b) throw new Error(`unknown block ${name}`); return b.id }
function invItem (name) { const it = bot.inventory.items().find(i => i.name === name); if (!it) throw new Error(`no ${name} in inventory`); return it }
async function equipWeapon () {
  const tiers = ['netherite', 'diamond', 'iron', 'stone', 'golden', 'wooden']
  const score = i => { const t = tiers.findIndex(m => i.name.startsWith(m)); return (t < 0 ? 9 : t) * 2 + (i.name.endsWith('_sword') ? 0 : 1) }
  const w = bot.inventory.items().filter(i => /_sword$|_axe$/.test(i.name)).sort((a, b) => score(a) - score(b))[0]
  if (w) await bot.equip(w, 'hand').catch(() => {})
}

// ================================================================ skills (hot-reloadable)
const ctx = {
  get bot () { return bot },
  goals, Vec3, sleep, log, memory, DIRS,
  get config () { return config },
  isProtected, isArtificial, check, say, template, stopMotion, stopAll,
  // with a token, only the task that owns it may change movements (a cancelled task can't clobber a newer one)
  setMoves: (opts = {}, token) => { if (token && !isCurrent(token)) return; setMoves(opts) },
  getMoves: () => movesOpts,
  orderText: () => order ? `${order.player}: ${order.text}` : 'none',
  orderPlayer: () => order && order.player,
  endOrder,
  setAwaitReply: player => { awaitReply = { player, until: Date.now() + (ORD().replyWindowSec ?? 300) * 1000 } },
  isEating: () => eating,
  markPlacing: (ms = 2000) => { botPlacingUntil = Date.now() + ms },
  touch: () => { lastCommandAt = Date.now() },
  setAwaitConfirm: player => { awaitConfirm = { player, until: Date.now() + config.chat.confirmWindowSec * 1000 } },
  setIdle: on => { idleEnabled = on; idlePaused = false; lastCommandAt = Date.now(); if (!on) stopMotion(); return idleEnabled },
  pos, facing, countItem, invText, nearbyText, stateText, playerEntity, blockId, invItem, equipWeapon, label, dist, isHostile, nearestPlayer,
  events: n => recent.slice(-n).map(fmt).join('\n') || 'no events'
}
let skills = null
function loadSkills () {
  const file = require.resolve('./lib/skills')
  delete require.cache[file]
  skills = require(file)(ctx)
  return `skills loaded: ${Object.keys(skills.tasks).length} tasks, ${Object.keys(skills.instant).length} instant`
}
loadSkills()

// ================================================================ command dispatch
const CORE = {
  events: ({ n = 30 }) => ctx.events(n),
  reload: () => {
    config = loadJson(CONFIG_FILE, config)
    protectCache.clear()
    return `config reloaded; ${loadSkills()}`
  },
  quit: () => { noReconnect = true; stopAll('quit'); if (bot) bot.quit('bye'); return 'disconnected (process keeps running; use connect)' },
  connect: () => { if (spawned) return 'already connected'; reconnectAttempts = 0; start(); return 'connecting' },
  status: () => `${spawned ? 'connected' : 'offline'} to ${serverName} (${server.host}:${server.port})`
}
async function handleCommand ({ cmd, args = {}, wait }) {
  if (CORE[cmd]) return CORE[cmd](args)
  if (!spawned) throw new Error('bot is not connected to the server')
  touchOrder() // Claude is still working on the order
  if (skills.instant[cmd]) return skills.instant[cmd](args)
  const fn = skills.tasks[cmd]
  if (!fn) throw new Error(`unknown command ${cmd}. Commands: ${[...Object.keys(CORE), ...Object.keys(skills.instant), ...Object.keys(skills.tasks)].join(', ')}`)
  // A reflex (fight, eat, escape) is short: wait for it instead of failing the command.
  for (let t = 0; reflex && t < 120; t++) await sleep(500)
  if (reflex) throw new Error(`busy with reflex "${reflex.name}" for over a minute; retry later`)
  let replied = false
  const cancelled = e => /^cancelled \(/.test(e.message) // replaced by a newer command, stop, @cancel: not a failure
  const p = runTask(cmd, fn, args).then(
    r => { if (replied) log('task', `${cmd} done: ${r}`, true); return r }, // background task finished: wake Claude for the next step
    e => {
      if (replied) log('task', `${cmd} ${cancelled(e) ? 'ended' : 'failed'}: ${e.message}`, !cancelled(e))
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
api.listen(config.control.port, config.control.host, () => log('control', `API on http://${config.control.host}:${config.control.port}, server profile "${serverName}"`))

if (!config.owners.length) log('warning', 'owners is empty: any player can give instructions')
start()
