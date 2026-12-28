'use strict'
// Loads Mineflayer and its libraries, with our fixes, and checks the server's Minecraft version. The only file that touches the
// engine itself. Where the libraries are: links made by dependencies/install.js, so plain names work.
const mineflayer = require('mineflayer')
const { pathfinder, Movements, goals } = require('mineflayer-pathfinder')
const { Vec3 } = require('vec3')

// ================================================================ fixes, applied in memory: the files of the libraries stay as they are
// The physics library compares box edges exactly. A bot pressed against a block at x or z = 2, -2, 32 or -32 is, by rounding
// (2.3 - 0.3 = 1.9999999999999998), "already inside" it: it then walks into the block and the server throws it back, for
// good. Here edges that differ by less than EPS count as touching. Changes the library's class in memory, not its files.
const EPS = 1e-7
function fixPhysics (AABB) {
  const P = AABB.prototype
  if (P.edgesFixed) return
  P.edgesFixed = true
  for (const [axis, min, max] of [['X', 'minX', 'maxX'], ['Z', 'minZ', 'maxZ']]) {
    const original = P[`computeOffset${axis}`]
    P[`computeOffset${axis}`] = function (other, offset) {
      const gap = offset > 0 ? this[min] - other[max] : other[min] - this[max]
      if (gap >= 0 || gap < -EPS) return original.call(this, other, offset)
      const touching = other.clone() // put its edge exactly on the block's edge
      if (offset > 0) touching[max] = this[min]; else touching[min] = this[max]
      return original.call(this, touching, offset)
    }
  }
}
try { fixPhysics(require('prismarine-physics/lib/aabb')) } catch (e) { console.error(`physics fix not applied: ${String(e.message).split('\n')[0]}`) }

// An open trapdoor above a ladder can be climbed since 1.9, but the library's list of versions ends with 1.20: in 1.21 the bot
// hung below the edge of every cellar and tower hatch.
function trapdoorFix (features) {
  const f = features.find(x => x.name === 'climbableTrapdoor'); if (f && !f.versions.includes('1.21')) f.versions.push('1.21')
}
try { trapdoorFix(require('prismarine-physics/lib/features')) } catch (e) { console.error(`trapdoor fix not applied: ${String(e.message).split('\n')[0]}`) }

// The pathfinder asks for the best tool while digging along a path, also for a block in a chunk that is not loaded (null):
// that threw inside the physics timer and ended the whole bot. No block → no tool; its dig then fails and it plans again.
// A plugin of its own: mineflayer puts plugins in later, in order, so bot.pathfinder exists only from then on
function toolFix (bot) {
  const bestTool = bot.pathfinder.bestHarvestTool
  bot.pathfinder.bestHarvestTool = block => block ? bestTool(block) : null
}
// A walk that found no way kept its goal: as soon as digging was allowed again the pathfinder set off after it once more, and stopped
// whatever the bot was digging by then. With no first step at all it even ends without an error. A walk that is over gives its goal up.
function goalFix (bot) {
  const goto = bot.pathfinder.goto
  bot.pathfinder.goto = async (goal, ...rest) => {
    try { return await goto.call(bot.pathfinder, goal, ...rest) } finally { if (bot.pathfinder.goal === goal) bot.pathfinder.setGoal(null) }
  }
}
// Swimming: the points of a way lie in the top block of the water, but the bot swims with its feet above that. A point counts as
// reached less than one block below it: it swam around every single one until a wave took it low enough. They go up to where it
// floats, on copies, because the search still works with them. Not the last one: the goal is measured there.
const FLOATS = 0.9
function swimFix (bot) {
  bot.on('path_update', ({ path }) => {
    for (let i = 0; path && i < path.length - 1; i++) {
      const n = path[i]
      if ((n.toBreak && n.toBreak.length) || (n.toPlace && n.toPlace.length)) continue
      const cell = new Vec3(Math.floor(n.x), Math.floor(n.y), Math.floor(n.z)); const b = bot.blockAt(cell); const above = bot.blockAt(cell.offset(0, 1, 0))
      if (!b || b.name !== 'water' || !above || above.name === 'water' || above.boundingBox !== 'empty') continue
      path[i] = Object.assign(Object.create(Object.getPrototypeOf(n)), n, { y: cell.y + FLOATS })
    }
  })
}
// Riding: the server sends who sits in a boat now. The library only reads who got in, so the bot thought it still sat in a boat
// it had left, or one that was gone. And it sends no position for who sits in one: they are where the boat is, not where they got in.
function rideFix (bot) {
  const out = e => { const was = e.vehicle; e.vehicle = null; if (e === bot.entity) { bot.vehicle = null; bot.emit('dismount', was) } }
  const inside = boat => Object.values(bot.entities).filter(e => e.vehicle === boat)
  bot._client.on('set_passengers', ({ entityId, passengers }) => {
    const boat = bot.entities[entityId]
    if (!boat) return
    for (const e of inside(boat)) if (!passengers.includes(e.id)) out(e)
    boat.passengers = passengers.map(id => bot.entities[id]).filter(Boolean)
    carry(boat)
  })
  const carry = boat => { for (const e of boat.passengers || []) if (e && e !== bot.entity && e.position) { e.position = boat.position.clone(); bot.emit('entityMoved', e) } }
  bot.on('entityMoved', e => { if (e.passengers && e.passengers.length) carry(e) })
  bot.on('entityGone', boat => { inside(boat).forEach(out); if (bot.vehicle === boat) out(bot.entity) })
}
// A boat is solid to stand on, the server says so; the physics library knows only blocks. The bot "fell" into the boat it had got out
// of, the server put it back, and that every tick: it stood there for eight seconds and hardly moved.
const BOAT = { kinds: /(^|_)(boat|raft)$/, high: 0.5625, half: 0.6875 + 0.3 } // half its width and half the width of a player
function boatFloor (bot) {
  if (!bot.physics || !bot.physics.simulatePlayer) return
  const simulate = bot.physics.simulatePlayer; let boats = []; let looked = 0
  bot.physics.simulatePlayer = function (state, ...rest) {
    if (Date.now() - looked > 250) { looked = Date.now(); boats = Object.values(bot.entities).filter(e => BOAT.kinds.test(e.name || '') && e !== bot.vehicle && e.position) }
    const from = state.pos.y; const result = simulate.call(this, state, ...rest)
    for (const b of boats) {
      const top = b.position.y + BOAT.high
      if (from >= top - 0.05 && state.pos.y < top && Math.abs(state.pos.x - b.position.x) < BOAT.half && Math.abs(state.pos.z - b.position.z) < BOAT.half) { state.pos.y = top; state.vel.y = 0; state.onGround = true }
    }
    return result
  }
}
// The head: `force` made it jump to the new direction in one tick, and the usual turn took two seconds for a full circle, so the
// bot walked sideways and backwards meanwhile. Now:
//   aiming (dig, hit, throw, look at someone)   a quick turn like with a mouse; a forced look waits until it is there
//   walking (the pathfinder steers, pitch 0)    the feet follow every step of the path, the head looks a few blocks ahead and does
//                                               not swing along with a zigzag. Never far off the feet: a player strafes a little too
const TURN = 9 // radians per second
const FOLLOW = 5 // walking: how much of what is left it turns per second
const AHEAD = 4 // walking: looks at this point of the path
const OFF = 50 * Math.PI / 180 // walking: at most this far away from where the feet go
const angle = a => Math.atan2(Math.sin(a), Math.cos(a))
function headFix (bot) {
  if (!bot.look || !bot.physics || !bot.physics.simulatePlayer) return
  bot.physics.yawSpeed = bot.physics.pitchSpeed = TURN
  const look = bot.look; const simulate = bot.physics.simulatePlayer; let feet = null; let path = []
  bot.on('path_update', r => { path = r.path || [] })
  // the bot's own step goes where the feet point; the steps the pathfinder only tries out bring their own direction
  bot.physics.simulatePlayer = function (state, ...rest) {
    if (feet !== null && state.yaw === bot.entity.yaw) state.yaw = feet
    return simulate.call(this, state, ...rest)
  }
  bot.on('physicsTick', () => {
    if (feet === null) return
    const p = bot.entity.position; const to = path[Math.min(AHEAD, path.length) - 1]; let way = feet
    if (to && Math.hypot(to.x - p.x, to.z - p.z) > 1) way = feet + Math.max(-OFF, Math.min(OFF, angle(Math.atan2(p.x - to.x, p.z - to.z) - feet)))
    const ease = left => Math.max(-TURN / 20, Math.min(TURN / 20, left * FOLLOW / 20))
    bot.entity.yaw += ease(angle(way - bot.entity.yaw)); bot.entity.pitch += ease(-bot.entity.pitch)
  })
  bot.look = (yaw, pitch, force) => {
    if (!force && pitch === 0) { feet = yaw; return Promise.resolve() }
    feet = null
    const far = Math.max(Math.abs(angle(yaw - bot.entity.yaw)), Math.abs(pitch - bot.entity.pitch))
    const turned = look(yaw, pitch, false)
    return force ? Promise.race([turned, new Promise(resolve => setTimeout(resolve, 60 + far / TURN * 1000))]) : turned
  }
}
function createBot (options) {
  const bot = mineflayer.createBot(options)
  bot.loadPlugin(pathfinder)
  bot.loadPlugin(toolFix)
  bot.loadPlugin(goalFix)
  bot.loadPlugin(swimFix)
  bot.loadPlugin(rideFix)
  bot.loadPlugin(boatFloor)
  bot.loadPlugin(headFix)
  return bot
}

// ================================================================ versions: which one does a server run, and can the bot play on it?
// detect   in: { host, port } → out: { version, name }; throws an error with unsupported = true when it is too new or too old.
// Fixed on purpose, also when the installed Mineflayer supports newer ones. To allow more: change NEWEST and run the tests.
const OLDEST = '1.16.5'
const NEWEST = '1.21.11'
const SNAPSHOT = 0x40000000 // protocol numbers of test versions start here

const lib = () => ({ data: require('minecraft-data'), tested: require('mineflayer').testedVersions })
const unsupported = text => Object.assign(new Error(text), { unsupported: true })

// in: what the server says about itself: { name: "Paper 1.21.11", protocol: 774 }
function choose ({ name = '', protocol }) {
  const { data, tested } = lib()
  const range = `The bot supports ${OLDEST} to ${NEWEST}`
  const shown = String(name).replace(/§./g, '').slice(0, 60) || `protocol ${protocol}`
  if (protocol >= SNAPSHOT) throw unsupported(`The server runs a test version of Minecraft (${shown}). ${range}`)
  if (protocol > data(NEWEST).version.version) throw unsupported(`The server runs Minecraft ${shown}, which is newer than the bot supports. ${range}`)
  if (protocol < data(OLDEST).version.version) throw unsupported(`The server runs Minecraft ${shown}, which is older than the bot supports. ${range}`)
  // several versions can share one protocol: take the one the server names, else the one Mineflayer is tested with
  const same = (data.postNettyVersionsByProtocolVersion.pc[protocol] || []).map(v => v.minecraftVersion).filter(v => data(v))
  const version = same.find(v => String(name).split(/[^\d.]+/).includes(v)) || same.find(v => tested.includes(v)) || same[0]
  if (!version) throw unsupported(`The server runs Minecraft ${shown}, which the bot does not know. ${range}`)
  return { version, name: shown }
}

async function detect ({ host, port }) {
  const answer = await require('minecraft-protocol').ping({ host, port, closeTimeout: 15000, noPongTimeout: 1000 })
  if (!answer || !answer.version || !Number.isInteger(answer.version.protocol)) throw new Error('the server did not say which version it runs')
  return choose(answer.version)
}

module.exports = { createBot, Movements, goals, Vec3, detect, choose, OLDEST, NEWEST, fixPhysics, goalFix, swimFix, headFix, rideFix, boatFloor }
