'use strict'
// A small fake Minecraft for test.js: replaces the mineflayer libraries inside bot.js (node -r test-world.js).
// Flat grass at y 63, instant walking, players "P" and "Q". test.js changes the world with IPC messages.
const Module = require('module')
const { EventEmitter } = require('events')
const load = Module._load
let lib
const real = name => load(name, module, false)
const world = {}
const MC = process.env.TEST_MC || '1.21.11' // the game data of this version

function createBot () {
  const { Vec3 } = real('vec3')
  const registry = real('prismarine-registry')(MC)
  const { Recipe } = real('prismarine-recipe')(registry)
  const bot = new EventEmitter()
  const blocks = new Map()
  let ids = 100; let inv = {}; let takes = true; let failWalks = 0; let digMs = 1; let loseDrops = 0; let realDrops = false; let hangAt = null; let hangs = Infinity; let unhang = null; let climbCost = 0; let looked = null; let throws = []; let path = []; let under = 0; let breakAfter = 0; let trace = []; let goal = null
  const K = p => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`
  const drops = require('../optimization/mining/settings').settings.drops
  const add = (n, c) => { inv[n] = (inv[n] || 0) + c; if (inv[n] <= 0) delete inv[n] }
  const player = (id, username, x) => ({ id, type: 'player', name: 'player', username, position: new Vec3(x, 64, 0), height: 1.8, isValid: true })
  const P = player(2, 'P', 5); const Q = player(3, 'Q', 8)
  let refuse = 0; let abort = 0
  const name = p => (blocks.get(K(p)) || '').split(':')[0] || (p.y < 63 ? 'dirt' : p.y < 64 ? 'grass_block' : 'air')
  const spawnItem = (n, c, position) => { const e = { id: ++ids, type: 'other', name: 'item', position, isValid: true, n: c, getDroppedItem: () => ({ name: n, count: e.n }) }; bot.entities[e.id] = e; return e }
  const remove = e => { e.isValid = false; delete bot.entities[e.id] }
  const pick = () => { for (const e of Object.values(bot.entities)) if (e.name === 'item' && e.position.distanceTo(bot.entity.position) < 1.6) { trace.push('pick'); bot.emit('playerCollect', bot.entity, e); add(e.getDroppedItem().name, e.n); remove(e) } }
  const moveTo = g => { if (g.p) bot.entity.position = g.p(); if (g.ring) bot.entity.position = bot.entity.position.offset(g.ring - 0.5, 0, 0.5); pick(); if (climbCost && g.ring) { add('dirt', -climbCost); climbCost = 0 } } // climbCost: dirt used to get out of a hole
  Object.assign(bot, {
    username: 'Bot', version: 'test', registry, health: 20, food: 20, oxygenLevel: 20, game: { dimension: 'overworld', serverViewDistance: 5 }, time: { timeOfDay: 0 },
    entity: { id: 1, position: new Vec3(0, 64, 0), yaw: 0, eyeHeight: 1.62 }, players: { Bot: {}, P: { username: 'P', entity: P }, Q: { username: 'Q', entity: Q } }, world: { raycast: () => null },
    inventory: { slots: [], items: () => Object.entries(inv).flatMap(([n, c]) => { const out = []; for (; c > 0; c -= 64) out.push({ name: n, type: registry.itemsByName[n].id, count: Math.min(64, c) }); return out }) },
    loadPlugin () {}, quit () {}, clearControlStates () {}, stopDigging () {}, setControlState: (k, on) => { if (k === 'forward' && on && looked) { bot.entity.position = new Vec3(looked.p.x, Math.round(looked.p.y - 1.6), looked.p.z); path.push(K(bot.entity.position)); pick() } }, lookAt: async p => { looked = { p, t: Date.now() } }, look: async () => {}, equip: async () => {},
    chat: text => process.send({ said: text }),
    consume: async () => { const f = Object.keys(inv).find(n => registry.foodsByName[n]); add(f, -1); bot.food = 20 },
    blockAt: p => { const b = registry.blocksByName[name(p)]; return { ...b, type: b.id, position: new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)), getProperties: () => { const how = (blocks.get(K(p)) || '').split(':')[1]; return /_log$/.test(b.name) ? { axis: how || 'y' } : /_leaves$/.test(b.name) ? { persistent: how === 'placed' } : {} } } },
    findBlocks: ({ matching, maxDistance, count }) => {
      const idsWanted = [].concat(matching)
      return typeof matching === 'function' ? [] : [...blocks].filter(([, n]) => idsWanted.includes(registry.blocksByName[n.split(':')[0]].id)).map(([k]) => new Vec3(...k.split(',').map(Number)))
        .filter(p => p.distanceTo(bot.entity.position) <= maxDistance).sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position)).slice(0, count)
    },
    findBlock: o => { const p = bot.findBlocks({ ...o, count: 1 })[0]; return p ? bot.blockAt(p) : null },
    nearestEntity: f => Object.values(bot.entities).filter(f).sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position))[0] || null,
    dig: async b => { await new Promise(resolve => setTimeout(resolve, digMs)); if (abort > 0) { abort--; throw new Error('Digging aborted') }
      const was = blocks.get(K(b.position)) || b.name; const back = refuse > 0 && refuse--; blocks.set(K(b.position), 'air')
      setTimeout(() => { const old = bot.blockAt(b.position); if (back) blocks.set(K(b.position), was); const now = bot.blockAt(b.position); bot.emit('blockUpdate', old, now); bot.emit(`blockUpdate:${b.position}`, old, now) }, 1) // the server's answer
      if (back) { trace.push('refused'); return }
      trace.push('dig'); if (breakAfter && !--breakAfter) for (const n of Object.keys(inv)) if (/_pickaxe$/.test(n)) delete inv[n]; { const f = bot.entity.position.floored(); if (f.x === b.position.x && f.z === b.position.z && b.position.y < f.y) under++ } if (loseDrops > 0) { loseDrops--; return } const n = registry.itemsByName[drops[b.name]] ? drops[b.name] : b.name; if (realDrops) spawnItem(n, 1, new Vec3(b.position.x, Math.min(64, b.position.y), b.position.z)); else add(n, 1) }, // realDrops: they fall to the ground and have to be collected
    placeBlock: async (ref, d) => { const h = world.held; blocks.set(K(ref.position.plus(d)), h); add(h, -1) },
    attack: e => { if (--e.hp <= 0) { remove(e); if (e.drop) spawnItem(e.drop, 2, e.position) } },
    recipesAll: (id, m, table) => Recipe.find(id, null).filter(r => !r.requiresTable || table),
    recipesFor: (id, m, n, table) => bot.recipesAll(id, m, table).filter(r => r.delta.every(d => d.count >= 0 || (inv[registry.items[d.id].name] || 0) >= -d.count)),
    craft: async (r, n) => { for (const d of r.delta) add(registry.items[d.id].name, d.count * n) }
  })
  bot.entities = { 1: bot.entity, 2: P, 3: Q }
  bot.equip = async i => { world.held = i.name }
  bot.toss = async (type, m, n) => {
    throws.push(!looked ? 'not aimed' : Date.now() - looked.t < 100 ? 'too soon' : looked.p.distanceTo(P.position.offset(0, 1.62, 0)) < 0.1 ? 'face from ' + Math.round(bot.entity.position.distanceTo(P.position)) : 'elsewhere'); looked = null
    const e = spawnItem(registry.items[type].name, n, P.position.offset(0, 0, 2)); add(registry.items[type].name, -n)
    if (takes) setTimeout(() => { if (e.isValid) { bot.emit('playerCollect', P, e); remove(e); process.send({ got: e.getDroppedItem().name, n: e.n }) } }, 150)
  }
  bot.tossStack = i => bot.toss(i.type, null, i.count)
  bot.pathfinder = {
    setMovements () {}, bestHarvestTool: () => null, isMoving: () => false,
    setGoal: g => { goal = g; if (unhang) { unhang(); unhang = null } if (g) setTimeout(() => { if (goal === g) moveTo(g) }, 20) },
    goto: async g => { await new Promise(resolve => setTimeout(resolve, 2)); if (failWalks > 0) { failWalks--; throw new Error('No path to the goal!') } if (hangAt !== null && g.x === hangAt && hangs-- > 0) { await new Promise(resolve => { unhang = resolve }); throw new Error('goal changed') } moveTo(g) } // hangAt: a walk to this x never ends
  }
  process.on('message', m => {
    if (m.reset) { blocks.clear(); inv = {}; takes = true; failWalks = 0; digMs = 1; loseDrops = 0; realDrops = false; hangAt = null; hangs = Infinity; climbCost = 0; path = []; under = 0; breakAfter = 0; trace = []; throws = []; bot.food = 20; bot.health = 20; bot.entity.position = new Vec3(0, 64, 0); for (const e of Object.values(bot.entities)) if (e.id > 3) remove(e) }
    if (m.chat) bot.emit('chat', m.chat[0], m.chat[1])
    if (m.inv) inv = { ...m.inv }
    if (m.blocks) for (const [x, y, z, n] of m.blocks) blocks.set(`${x},${y},${z}`, n)
    // blocks that change while the bot watches: [x, y, z, new name], in the order the server sends them
    if (m.change) for (const [x, y, z, n] of m.change) { const p = new Vec3(x, y, z); const old = bot.blockAt(p); blocks.set(K(p), n); bot.emit('blockUpdate', old, bot.blockAt(p)) }
    if (m.mobs) for (const [n, x, drop] of m.mobs) { const known = registry.entitiesByName[n]; const e = { id: ++ids, type: known.type, kind: known.category, name: n, position: new Vec3(x, 64, 0), height: 1, isValid: true, hp: 1, drop }; bot.entities[e.id] = e }
    if (m.item) spawnItem(m.item[0], m.item[1], bot.entity.position.offset(4, 0, 0))
    if (m.at) bot.entity.position = new Vec3(...m.at)
    if (m.set) { if ('takes' in m.set) takes = m.set.takes; if ('food' in m.set) bot.food = m.set.food; if ('failWalks' in m.set) failWalks = m.set.failWalks; if ('loseDrops' in m.set) loseDrops = m.set.loseDrops; if ('hangAt' in m.set) hangAt = m.set.hangAt; if ('climbCost' in m.set) climbCost = m.set.climbCost; if ('breakAfter' in m.set) breakAfter = m.set.breakAfter; if ('hangs' in m.set) hangs = m.set.hangs; if ('realDrops' in m.set) realDrops = m.set.realDrops; if ('digMs' in m.set) digMs = m.set.digMs }
    if (m.set) { if ('refuse' in m.set) refuse = m.set.refuse; if ('abort' in m.set) abort = m.set.abort }
    if (m.hurt) bot.emit('entityHurt', bot.entity)
    if (m.ask) process.send({ inv, trace, throws, path, under, at: K(bot.entity.position), block: m.ask.block && name(new Vec3(...m.ask.block)) })
  })
  setTimeout(() => bot.emit('spawn'), 20)
  return bot
}

Module._load = function (request, ...rest) {
  if (request === 'mineflayer') return { createBot }
  if (request === '../lib/versions') return { detect: async () => ({ version: MC, name: MC }) } // tested on its own
  if (request !== 'mineflayer-pathfinder') return load.call(this, request, ...rest)
  if (lib) return lib
  const { Vec3 } = real('vec3')
  const near = class { constructor (x, y, z, r) { this.x = x; this.y = y; this.z = z; this.r = r || 0; this.p = () => new Vec3(x, y, z) } isEnd (p) { return Math.hypot(p.x - this.x, p.z - this.z) <= this.r + 1 } }
  const at = class { constructor (v) { this.pos = v; this.p = () => new Vec3(v.x + 1, 64, v.z) } isEnd (p) { return Math.hypot(p.x - this.pos.x, p.z - this.pos.z) < 4 } }
  lib = {
    pathfinder: {}, Movements: class {},
    goals: {
      GoalNear: near, GoalBlock: near, GoalLookAtBlock: at, GoalPlaceBlock: at,
      GoalNearXZ: class { constructor (x, z) { this.x = x; this.z = z; this.p = () => new Vec3(x, 64, z) } isEnd () { return true } },
      GoalFollow: class { constructor (e) { this.entity = e; this.p = () => e.position.offset(1, 0, 0) } isEnd () { return true } }
    }
  }
  return lib
}
