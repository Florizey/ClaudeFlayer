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

// The pathfinder asks for the best tool while digging along a path, also for a block in a chunk that is not loaded (null):
// that threw inside the physics timer and ended the whole bot. No block → no tool; its dig then fails and it plans again.
// A plugin of its own: mineflayer puts plugins in later, in order, so bot.pathfinder exists only from then on
function toolFix (bot) {
  const bestTool = bot.pathfinder.bestHarvestTool
  bot.pathfinder.bestHarvestTool = block => block ? bestTool(block) : null
}
// Riding: the server sends who sits in a boat now. The library only reads who got in, so the bot thought it still sat in a boat
// it had left, or one that was gone.
function rideFix (bot) {
  const out = e => { const was = e.vehicle; e.vehicle = null; if (e === bot.entity) { bot.vehicle = null; bot.emit('dismount', was) } }
  const inside = boat => Object.values(bot.entities).filter(e => e.vehicle === boat)
  bot._client.on('set_passengers', ({ entityId, passengers }) => {
    const boat = bot.entities[entityId]
    if (!boat) return
    for (const e of inside(boat)) if (!passengers.includes(e.id)) out(e)
    boat.passengers = passengers.map(id => bot.entities[id]).filter(Boolean)
  })
  bot.on('entityGone', boat => { inside(boat).forEach(out); if (bot.vehicle === boat) out(bot.entity) })
}
function createBot (options) {
  const bot = mineflayer.createBot(options)
  bot.loadPlugin(pathfinder)
  bot.loadPlugin(toolFix)
  bot.loadPlugin(rideFix)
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

module.exports = { createBot, Movements, goals, Vec3, detect, choose, OLDEST, NEWEST, fixPhysics }
