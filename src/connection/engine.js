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
// Building with step blocks. The library shortens a new way to where the bot is, and then often began with "place one below yourself" while
// the bot stood beside that column: the pillar grew next to it, it dug it away and began again. First into the column.
// And after a block to the side it goes back to where it stood, height included: once on top of a pillar it never got there, rocked to
// and fro and planned no way any more. Only the place on the map counts, and only while it is close.
const TOWER = { inside: 0.35, back: 1.5 } // blocks from the middle that count as in the column; further away than this from where it stood: goes on from here
function towerFix (bot) {
  bot.on('path_update', ({ path }) => {
    if (!path || !path.length) return
    for (const n of path) for (const q of n.toPlace || []) {
      if (!q.returnPos || q.returnPos.live) continue
      const { x, z } = q.returnPos
      const live = { live: true, clone: () => live, offset: (dx, dy, dz) => { const me = bot.entity.position; const far = Math.hypot(me.x - x - dx, me.z - z - dz) > TOWER.back; return far ? me.clone() : new Vec3(x + dx, me.y, z + dz) } }
      q.returnPos = live
    }
    const first = path[0]; const up = (first.toPlace || []).find(q => q.jump); const me = bot.entity.position
    if (!up || Math.max(Math.abs(me.x - up.x - 0.5), Math.abs(me.z - up.z - 0.5)) <= TOWER.inside) return
    path.unshift(Object.assign(Object.create(Object.getPrototypeOf(first)), first, { x: up.x + 0.5, y: up.y + 1, z: up.z + 0.5, toBreak: [], toPlace: [] }))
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
// To put a block over an edge the bot leans out, sneaking, with nothing under its middle. When its goal changed right then, the library let
// go of the sneak key and planned the next way from the air below it: one step, and it fell 24 blocks to its death. Now it keeps
// sneaking, steps back onto the block it came from and plans again from there.
// And sneaking did not hold it: the library takes a wall or a trunk beside the bot for something to stand on. A step that ends with
// nothing under its feet is not made.
const EDGE = { deep: 4, leanTicks: 10, backTicks: 40 } // blocks of nothing below that count as deep; how long ago it leaned out; how long it tries to get back
function edgeFix (bot) {
  if (!bot.physics || !bot.physics.simulatePlayer) return
  const simulate = bot.physics.simulatePlayer; const setGoal = bot.pathfinder.setGoal; let dynamic = false; let leaned = 0; let back = 0
  bot.pathfinder.setGoal = (goal, moves = false) => { dynamic = moves; return setGoal.call(bot.pathfinder, goal, moves) }
  const at = (x, y, z) => bot.blockAt(new Vec3(Math.floor(x), Math.floor(y), Math.floor(z)))
  const hangs = p => { for (let i = 0; i < EDGE.deep; i++) { const b = at(p.x, p.y - 0.01 - i, p.z); if (!b || b.boundingBox !== 'empty' || /water|lava|ladder|vine|scaffolding/.test(b.name)) return false } return true }
  const firm = p => { // the middle of the nearest block it can stand on
    const all = []; for (const x of [-1, 0, 1]) for (const z of [-1, 0, 1]) { const b = at(p.x + x, p.y - 0.01, p.z + z); if (b && b.boundingBox === 'block') all.push([Math.floor(p.x + x) + 0.5 - p.x, Math.floor(p.z + z) + 0.5 - p.z]) }
    return all.sort((a, b) => Math.hypot(...a) - Math.hypot(...b))[0]
  }
  const inside = p => Math.max(Math.abs(p.x - Math.floor(p.x) - 0.5), Math.abs(p.z - Math.floor(p.z) - 0.5)) < 0.3 // well on its block, not just past the edge
  const stands = p => { for (const x of [-0.299, 0.299]) for (const z of [-0.299, 0.299]) for (const y of [0.01, 0.51]) { const b = at(p.x + x, p.y - y, p.z + z); if (!b || b.boundingBox === 'block') return true } return false }
  const step = function (state, ...rest) {
    const { x, y, z } = state.pos; const holds = state.control.sneak && !state.control.jump && state.onGround && stands(state.pos)
    const result = simulate.call(this, state, ...rest)
    if (holds && state.pos.y > y - 0.1 && !stands(state.pos)) { state.pos.x = x; state.pos.z = z; state.vel.x = 0; state.vel.z = 0 }
    return result
  }
  bot.physics.simulatePlayer = function (state, ...rest) {
    const c = state.control; leaned--
    if (!state.onGround || c.jump || !(c.sneak || leaned > 0 || back) || !(hangs(state.pos) || (back && back <= EDGE.backTicks && !inside(state.pos)))) {
      if (back && state.onGround && !c.jump) { const goal = bot.pathfinder.goal; if (goal) setImmediate(() => { if (bot.pathfinder.goal === goal) bot.pathfinder.setGoal(goal, dynamic) }) } // its way began in the air
      if (back) leaned = EDGE.leanTicks
      back = 0; return step.call(this, state, ...rest)
    }
    if (c.sneak) { leaned = EDGE.leanTicks; back = 0; return step.call(this, state, ...rest) }
    const to = firm(state.pos)
    if (!to || ++back > EDGE.backTicks) { state.control = { ...c, sneak: true, forward: false, back: false, left: false, right: false, sprint: false }; return step.call(this, state, ...rest) } // stays where it is
    const yaw = state.yaw; state.yaw = Math.atan2(-to[0], -to[1]); state.control = { ...c, sneak: true, forward: true, back: false, left: false, right: false, sprint: false }
    const result = step.call(this, state, ...rest); state.yaw = yaw; return result
  }
}
// Ores and metal blocks: since 1.20.5 the library lists them under what a wooden tool is too weak for, not under the tool they are dug
// with. It then counts the time of a bare hand, and the bot hit every iron ore for 4.5 seconds that a stone pickaxe breaks in 1.2.
const OLD_MATERIALS = { pickaxe: 'rock', axe: 'wood', shovel: 'dirt' } // 1.16
function digTimeFix (registry) {
  for (const b of registry.blocksArray) {
    if (b.material && !/^incorrect_for_/.test(b.material)) continue
    const item = registry.items[Object.keys(b.harvestTools || {})[0]]; const tool = item && item.name.split('_').pop()
    const material = [`mineable/${tool}`, OLD_MATERIALS[tool]].find(m => registry.materials[m])
    if (material) b.material = material
  }
}
// 1.20.6: the library knows only the first variant of every recipe, so sticks, tables and tools were possible with oak only. The recipes
// are the same as in 1.20.4: taken from there by name, the numbers of the items differ
function recipeFix (registry) {
  if (registry.version.minecraftVersion !== '1.20.6') return
  const full = require('minecraft-data')('1.20.4')
  const own = id => { const item = full.items[id] && registry.itemsByName[full.items[id].name]; return item ? item.id : undefined }
  let known = true
  const part = x => { if (Array.isArray(x)) return x.map(part); if (x === null || x === undefined || x === -1) return x; const id = own(typeof x === 'object' ? x.id : x); if (id === undefined) known = false; return typeof x === 'object' ? { ...x, id } : id }
  for (const [id, list] of Object.entries(full.recipes)) {
    const item = own(id); if (item === undefined || list.length <= (registry.recipes[item] || []).length) continue
    const mine = []
    for (const recipe of list) { known = true; const r = Object.fromEntries(Object.entries(recipe).map(([k, x]) => [k, part(x)])); if (known) mine.push(r) }
    if (mine.length > (registry.recipes[item] || []).length) registry.recipes[item] = mine
  }
}
// Asks the server for the whole inventory again. After an answer that got lost the library believes things lie where they do not, and
// every click after that goes wrong, also when it is done again
function resyncFix (bot) { bot.resync = () => bot._syncWindow(bot.inventory) }

function createBot (options) {
  const bot = mineflayer.createBot(options)
  bot.loadPlugin(pathfinder)
  bot.loadPlugin(toolFix)
  bot.loadPlugin(bot => digTimeFix(bot.registry))
  bot.loadPlugin(bot => recipeFix(bot.registry))
  bot.loadPlugin(goalFix)
  bot.loadPlugin(swimFix)
  bot.loadPlugin(towerFix)
  bot.loadPlugin(resyncFix)
  bot.loadPlugin(rideFix)
  bot.loadPlugin(boatFloor)
  bot.loadPlugin(edgeFix)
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

module.exports = { createBot, Movements, goals, Vec3, detect, choose, OLDEST, NEWEST, fixPhysics, goalFix, swimFix, rideFix, boatFloor, edgeFix, digTimeFix, recipeFix, towerFix, resyncFix }
