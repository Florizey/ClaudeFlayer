'use strict'
// Starts the bot: reads the configuration, creates the modules and joins them through one shared context, ctx. No behaviour here.
// Usage: node src/main.js <ip> <port> <botName>   or   node src/main.js [server]   (servers: src/config/metadata.json)
// Normally started by src/init_actions/start.sh. The way of an order: game chat → connection/ → filter/ → bot/orders.js (ID,
// queue, plan by code or by the agent through api/) → bot/skills.js, movement.js → bot/check.js → "Done" in the chat.
const fs = require('fs')
const path = require('path')
const storage = require('./bot/memory')

const stop = text => { console.error(text); process.exit(1) }
let engine
try { engine = require('./connection/engine') } catch (e) { stop(`Libraries missing (${String(e.message).split('\n')[0]}). Install them with: npm run setup`) }

// ================================================================ which server, which bot
const USAGE = 'Usage: node src/main.js <ip> <port> <botName>'
const [argServer, argPort, argName] = process.argv.slice(2)
if (argPort !== undefined && !(/^\d+$/.test(argPort) && argPort >= 1 && argPort <= 65535)) stop(`Bad port "${argPort}". ${USAGE}`)
if (argName !== undefined && !/^\w{3,16}$/.test(argName)) stop(`Bad bot name "${argName}": use 3-16 letters, digits or _`)
let config = storage.loadConfig(argName)
const username = config.account.username
const serverName = argPort ? `${argServer}:${argPort}` : argServer || config.defaultServer
// a version set for this address in metadata.json counts, for servers that do not tell theirs
const known = argPort && Object.values(config.servers).find(s => s.host === argServer && s.port === Number(argPort))
const server = argPort ? { host: argServer, port: Number(argPort), version: known ? known.version : 'auto' } : config.servers[serverName]
if (!server) stop(`Unknown server "${serverName}". Known: ${Object.keys(config.servers).join(', ')}`)

// everything the bot saves belongs to this bot and the server it is on
const worlds = storage.createWorlds(storage.cacheDir(username))
const worldName = worlds.folderName(server.host, server.port)
const saved = name => path.join(worlds.dir(worldName), name)
fs.mkdirSync(saved('logs'), { recursive: true })

// ================================================================ wiring
// files that `reload` loads again without a restart; a broken edit keeps the previous version of all of them
const HOT = ['./bot/commands', './bot/check', './filter/chat', './filter/policies', './bot/movement', './bot/skills']
function loadHot () {
  const old = HOT.map(f => [require.resolve(f), require.cache[require.resolve(f)]])
  for (const [id] of old) delete require.cache[id]
  try {
    const [commands, checks, chat, policies, movement, skills] = HOT.map(f => require(f))
    Object.assign(ctx, skills.worldQueries(ctx), movement.profiles(ctx), { digSure: skills.carefulDigging(ctx) })
    const moving = movement.createMovement(ctx)
    return { commands, checks, chat, policies, boats: moving.boats, skills: skills.loadSkills(ctx, moving) }
  } catch (e) { for (const [id, m] of old) if (m) require.cache[id] = m; throw e }
}
let hot = {}
let connection = null
const tuning = storage.createTuning()
// getters stay live: their values change
const ctx = {
  get bot () { return connection && connection.bot },
  get config () { return config },
  get commands () { return hot.commands },
  get checks () { return hot.checks },
  get policies () { return hot.policies },
  get skills () { return hot.skills },
  get boats () { return hot.boats },
  smalltalk: () => hot.chat,
  goals: engine.goals, Vec3: engine.Vec3, Movements: engine.Movements,
  sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
  tuning, opt: tuning.opt, worlds, worldName,
  memory: storage.createMemory(saved('memory.json')),
  orderLog: storage.createOrderLog(saved('orders.json')),
  plans: storage.createPlanCache(saved('plans.json'), require('./bot/commands').version),
  memo: storage.createMemo(),
  spawned: () => !!connection && connection.spawned(),
  idleStatus: () => ctx.idle.status(),
  reload
}
const api = require('./api/server')(saved(path.join('logs', 'events.log')), () => ctx.spawned() ? ctx.stateText() : '')
Object.assign(ctx, { api, log: api.log, events: api.events })
Object.assign(ctx, require('./api/sender_api').createChat(ctx))
ctx.orders = require('./bot/orders')(ctx)
Object.assign(ctx, ctx.orders.shared)
ctx.tally = require('./bot/check').createTally(ctx)
Object.assign(ctx, require('./bot/skills').worldQueries(ctx))
Object.assign(ctx, require('./bot/protection').createProtection(ctx))
const { createReflexes, createIdle } = require('./bot/reflexes')
Object.assign(ctx, createReflexes(ctx))
ctx.idle = createIdle(ctx)
hot = loadHot()
ctx.connection = connection = require('./connection/connection')(ctx, {
  server, serverName, username,
  serverSettings: storage.createServerSettings(saved('settings.json'), path.join(__dirname, 'config', 'server-settings.json'))
})

// ================================================================ changed files
function applyTuning () {
  ctx.clearProtectCache()
  ctx.idle.reset()
  if (ctx.spawned()) { ctx.setMoves(ctx.getMoves()); ctx.bot.pathfinder.thinkTimeout = ctx.opt('movement').thinkTimeoutMs }
}
function reload () {
  const next = storage.loadConfig(argName)
  hot = loadHot()
  tuning.reload() // after movement.js, which holds the movement settings
  config = next
  if (ctx.spawned()) connection.applyServerSettings()
  applyTuning()
  return `config, tuning, filter and commands reloaded: ${Object.keys(hot.skills.tasks).length} tasks, ${Object.keys(hot.skills.instant).length} instant`
}
tuning.watch(e => {
  if (e) return ctx.log('error', `tuning.js not reloaded: ${e.message}`)
  applyTuning(); ctx.log('tuning', 'reloaded')
})

// ================================================================ start
process.on('SIGINT', connection.shutdown)
process.on('SIGTERM', connection.shutdown)
const { host, port } = config.control
api.listen({ host, port, onCommand: ctx.orders.handleCommand, onListening: () => ctx.log('control', `API on http://${host}:${port}, server profile "${serverName}"`) })
if (!config.owners.length) ctx.log('warning', 'owners is empty: any player can give instructions')
connection.start()
