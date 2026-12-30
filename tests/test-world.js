'use strict'
// A small fake Minecraft for test.js: replaces the mineflayer libraries inside src/main.js (node -r test-world.js).
// Flat grass at y 63, players "P" and "Q". test.js changes the world with IPC messages.
// Like the real one, only faster: walking goes step by step, digging takes as long as the tool needs, the server answers late and has
// its own view: a block dug faster than it can be stays there for the server, and it puts a bot that walks into it back.
const Module = require('module')
const { EventEmitter } = require('events')
const load = Module._load
let blind = false // nothing is in sight, walls everywhere
let lib
const real = name => load(name, module, false)
const world = {}
const TIME = { step: 15, speed: 0.043, answer: 40, dig: 1 / 15, early: 0.7 } // ms between two steps, blocks per ms (ten times a player), ms until the server answers, part of the real digging time, dug at least so much of it: the server agrees
const MC = process.env.TEST_MC || '1.21.11' // the game data of this version

function createBot () {
  const { Vec3 } = real('vec3')
  const registry = real('prismarine-registry')(MC)
  require('../src/connection/engine').recipeFix(registry)
  const { Recipe } = real('prismarine-recipe')(registry)
  const bot = new EventEmitter()
  const blocks = new Map()
  let ids = 100; let deafCraft = 0; let outOfStep = false; let inv = {}; let takes = true; let failWalks = 0; let noFollow = false; let seeks = false; let digMs = 0; let loseDrops = 0; let realDrops = false; let detour = 0; let hangAt = null; let hangs = Infinity; let unhang = null; let climbCost = 0; let looked = null; let throws = []; let path = []; let under = 0; let trace = []; let goal = null; let unloadedDig = false; let stuckCraft = 0; let grid = []; const plugins = []; let chests = {}; let fullChests = new Set(); let cursor = null // chests: 'x,y,z' -> { item: count }
  const K = p => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`
  const drops = require('../src/config/tuning').mining.drops
  const add = (n, c) => { inv[n] = (inv[n] || 0) + c; if (inv[n] <= 0) delete inv[n] }
  const player = (id, username, x) => ({ id, type: 'player', name: 'player', username, position: new Vec3(x, 64, 0), height: 1.8, isValid: true })
  const P = player(2, 'P', 5); const Q = player(3, 'Q', 8)
  let refuse = 0; let abort = 0; let silent = 0; const later = f => setTimeout(f, TIME.answer)
  let shore = null; let pool = false; const float = () => { if (pool) { bot.entity.isInWater = name(bot.entity.position) === 'water'; bot.entity.onGround = !bot.entity.isInWater } } // real water: the pathfinder finds no way out of it
  const name = p => (blocks.get(K(p)) || '').split(':')[0] || (p.y < 63 ? 'dirt' : p.y < 64 ? 'grass_block' : 'air')
  let grabs = 0; let fell = 0; let slots = 36; let slips = 0; let slipped = false // this many walks end in the water
  const spawnItem = (n, c, position) => { const e = { id: ++ids, type: 'other', name: 'item', position, isValid: true, n: c, getDroppedItem: () => ({ name: n, count: e.n }) }; bot.entities[e.id] = e; return e }
  const remove = e => { e.isValid = false; delete bot.entities[e.id] }
  bot._client = new EventEmitter()
  const collect = (who, e) => bot._client.emit('collect', { collectorEntityId: who.id, collectedEntityId: e.id, pickupItemCount: e.n }) // the server says who took how many
  const pick = () => { for (const e of Object.values(bot.entities)) if (e.name === 'item' && e.position.distanceTo(bot.entity.position) < 1.6 && (slots > bot.inventory.items().length || inv[e.getDroppedItem().name] % 64)) { trace.push('pick'); collect(bot.entity, e); bot.emit('playerCollect', bot.entity, e); add(e.getDroppedItem().name, e.n); remove(e) } }
  // a goal without a place (away from something): the nearest spot on the ground that fits
  const nearestFor = g => { const me = bot.entity.position; let best = null; for (let x = -40; x <= 40; x++) for (let z = -40; z <= 40; z++) { const q = me.offset(x, 0, z); if (g.isEnd(q) && (!best || q.distanceTo(me) < best.distanceTo(me))) best = q } return best }
  // walking by hand: up a step that is in the way, down one or two where nothing is below
  const full = p => { const b = registry.blocksByName[name(p)]; return !!b && b.boundingBox !== 'empty' }
  const onFeet = p => { if (full(p)) return p.offset(0, 1, 0); if (Math.abs(p.y - bot.entity.position.y) > 0.5) return p; for (let d = 0; d < 3; d++) if (full(p.offset(0, -d - 1, 0))) return p.offset(0, -d, 0); return p }
  // tools: how often each can still be used, for the server; the bot hears of it later
  const uses = {}; const wearOf = n => { const d = (registry.itemsByName[n] || {}).maxDurability || 0; return d === 1 ? 131 : d } // the data of 1.20.6 says 1 for every tool
  const left = n => uses[n] === undefined ? wearOf(n) : uses[n]
  const digTime = (b, tool) => { const known = registry.blocksByName[b.name]; const id = tool && (registry.itemsByName[tool] || {}).id; const fits = !known.harvestTools || known.harvestTools[id]; const speed = ((registry.materials[known.material] || {})[id]) || 1; return (known.hardness || 0) * (fits ? 1500 : 5000) / speed * TIME.dig }
  let serverHeld = null; let digging = null
  // what the server still has where the bot sees air: walking into it, the bot is put back, and nothing it clicks is answered meanwhile
  const kept = new Set(); let pulls = 0; let pulledAt = 0
  const there = p => [p, p.offset(0, 1, 0)].some(q => kept.has(K(q)) && !full(q)) // one it sees again it steps over
  const stand = p => { if (there(p)) { pulls++; pulledAt = Date.now(); bot.emit('forcedMove'); return false } bot.entity.position = p; return true }
  let walks = 0; let reached = null; const down = new Set()
  // the way of the pathfinder: straight there, in steps. → false: another goal came
  const glide = async to => {
    const mine = ++walks
    for (let d; (d = to.minus(bot.entity.position)).norm() > 0.01;) {
      const far = TIME.speed * TIME.step; const p = d.norm() <= far ? to : bot.entity.position.plus(d.normalize().scaled(far))
      await new Promise(resolve => setTimeout(resolve, TIME.step)); if (mine !== walks) return false
      bot.entity.position = p
    }
    return true
  }
  // walking by hand, while the key is down
  setInterval(() => {
    if (!down.has('forward') || !looked || looked === reached) return
    const at = bot.entity.position; const to = onFeet(new Vec3(looked.p.x, Math.round(looked.p.y - 1.6), looked.p.z)); const dx = to.x - at.x; const dz = to.z - at.z; const d = Math.hypot(dx, dz); const far = TIME.speed * TIME.step
    const p = d <= far ? to : new Vec3(at.x + dx / d * far, at.y, at.z + dz / d * far)
    const was = K(at); if (d > far && K(p) !== was && full(p) && full(p.offset(0, 1, 0))) return // a wall
    if (!stand(p)) return
    if (d <= far) { reached = looked; if (K(p) !== path[path.length - 1]) path.push(K(p)) }
    float(); pick()
  }, TIME.step).unref()
  const moveTo = async g => { let ok = true; const go = async q => { ok = await glide(q) }
    if (slips > 0) { slips--; slipped = true; bot.entity.isInWater = true } if (!g.p && g.heuristic) { const q = nearestFor(g); if (q) await go(q) } if (g.p) { const q = g.p(); if (q) await go(q) } if (g.ring) await go(bot.entity.position.offset(g.ring - 0.5, 0, 0.5)); if (!ok) return false; pick(); if (climbCost && g.ring) { add('dirt', -climbCost); climbCost = 0 } return true } // climbCost: dirt used to get out of a hole
  Object.assign(bot, {
    username: 'Bot', version: 'test', registry, health: 20, food: 20, oxygenLevel: 20, game: { dimension: 'overworld', serverViewDistance: 5 }, time: { timeOfDay: 0 },
    entity: { id: 1, username: 'Bot', position: new Vec3(0, 64, 0), velocity: new Vec3(0, 0, 0), yaw: 0, eyeHeight: 1.62, onGround: true, isInWater: false }, players: { Bot: {}, P: { username: 'P', entity: P }, Q: { username: 'Q', entity: Q } }, world: { raycast: eye => blind ? { position: eye.offset(-0.5, -0.5, -0.5) } : null },
    inventory: { slots: [], emptySlotCount: () => slots - bot.inventory.items().length, items: () => Object.entries(inv).flatMap(([n, c]) => { const out = []; for (; c > 0; c -= 64) out.push({ name: n, type: registry.itemsByName[n].id, count: Math.min(64, c), ...(wearOf(n) ? { maxDurability: wearOf(n), durabilityUsed: wearOf(n) - left(n) } : {}) }); return out }) },
    loadPlugin: p => plugins.push(p), getControlState: k => down.has(k), quit () {}, clearControlStates () { down.clear() }, stopDigging () { if (digging) digging(new Error('Digging aborted')) }, setControlState: (k, on) => { if (on) down.add(k); else down.delete(k); (world.keys = world.keys || []).push([k, on]); if (world.keys.length > 400) world.keys.shift(); if (k === 'forward' && on && slipped) bot.entity.isInWater = false; if (k === 'forward' && on && shore && bot.entity.isInWater) { const to = shore; shore = null; setTimeout(() => { bot.entity.position = new Vec3(...to); float() }, 200) } }, lookAt: async (p, atOnce) => { looked = { p, t: Date.now(), atOnce: !!atOnce } }, look: async () => {}, unequip: async () => { world.held = null; bot.heldItem = null; serverHeld = null },
    chat: text => process.send({ said: text }),
    consume: async () => { const f = Object.keys(inv).find(n => registry.foodsByName[n]); add(f, -1); bot.food = 20 },
    blockAt: p => { const b = registry.blocksByName[name(p)]; return { ...b, type: b.id, stateId: b.defaultState, digTime: id => digTime(b, id === null ? null : registry.items[id].name) / TIME.dig, position: new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)), getProperties: () => { const how = (blocks.get(K(p)) || '').split(':')[1]; return /_log$/.test(b.name) ? { axis: how || 'y' } : /_bed$/.test(b.name) ? { facing: 'south', part: /head/.test(how) ? 'head' : 'foot', occupied: /taken/.test(how) }: /_leaves$/.test(b.name) ? { persistent: how === 'placed' } : {} } } },
    findBlocks: ({ matching, maxDistance, count }) => {
      const idsWanted = [].concat(matching)
      return typeof matching === 'function' ? !(slipped || seeks) ? [] : [...blocks.keys()].map(k => new Vec3(...k.split(',').map(Number))).filter(p => p.distanceTo(bot.entity.position) <= maxDistance && matching(bot.blockAt(p))).sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position)).slice(0, count) : [...blocks].filter(([, n]) => idsWanted.includes(registry.blocksByName[n.split(':')[0]].id)).map(([k]) => new Vec3(...k.split(',').map(Number)))
        .filter(p => p.distanceTo(bot.entity.position) <= maxDistance).sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position)).slice(0, count)
    },
    findBlock: o => { const p = bot.findBlocks({ ...o, count: 1 })[0]; return p ? bot.blockAt(p) : null },
    nearestEntity: f => Object.values(bot.entities).filter(f).sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position))[0] || null,
    dig: async b => { bot.stopDigging(); const took = digMs || digTime(b, bot.heldItem && bot.heldItem.name); const needed = digMs || digTime(b, serverHeld) // the server knows at once when a tool broke
      if (bot.entity.isInWater) trace.push('dug in the water'); await new Promise((resolve, reject) => { const t = setTimeout(() => { digging = null; resolve() }, Math.max(1, took)); digging = e => { clearTimeout(t); digging = null; reject(e) } }); if (abort > 0) { abort--; throw new Error('Digging aborted') }
      const was = blocks.get(K(b.position)) || b.name; const back = refuse > 0 && refuse--; blocks.set(K(b.position), 'air')
      if (took < needed * TIME.early || (silent > 0 && silent--)) { kept.add(K(b.position)); trace.push('too early'); return } // it says nothing about it
      kept.delete(K(b.position))
      later(() => { const old = bot.blockAt(b.position); if (back) blocks.set(K(b.position), was); const now = bot.blockAt(b.position); bot.emit('blockUpdate', old, now); bot.emit(`blockUpdate:${b.position}`, old, now) }) // the server's answer
      if (back) { trace.push('refused'); return }
      if (/^(stone|deepslate)$/.test(b.name) && !Object.keys(inv).some(n => /_pickaxe$/.test(n))) trace.push('bare hand')
      trace.push('dig')
      if (serverHeld && wearOf(serverHeld) && registry.blocksByName[b.name].hardness) { const n = serverHeld; uses[n] = left(n) - 1; if (uses[n] <= 0) serverHeld = null; later(() => { if (uses[n] <= 0) { delete uses[n]; add(n, -1); if (world.held === n) { world.held = null; bot.heldItem = null } } else if (bot.heldItem && bot.heldItem.name === n) bot.heldItem = bot.inventory.items().find(i => i.name === n) || null }) }
      { const f = bot.entity.position.floored(); if (f.x === b.position.x && f.z === b.position.z && b.position.y < f.y) { under++; let air = 0; while (air < 9 && !full(b.position.offset(0, -1 - air, 0))) air++; if (b.position.y === f.y - 1) { if (air > 3) fell++; bot.entity.position = bot.entity.position.offset(0, -1 - air, 0) } } } if (loseDrops > 0) { loseDrops--; return } const n = registry.itemsByName[drops[b.name]] ? drops[b.name] : b.name; if (grabs > 0) { grabs--; const e = spawnItem(n, 1, P.position); collect(P, e); remove(e); return } if (realDrops) later(() => spawnItem(n, 1, new Vec3(b.position.x, Math.min(64, b.position.y), b.position.z))); else later(() => add(n, 1)) }, // realDrops: they fall to the ground and have to be collected
    placeBlock: async (ref, d) => { await new Promise(later); const h = world.held; const p = ref.position.plus(d); const old = bot.blockAt(p); blocks.set(K(p), h); add(h, -1); bot.emit('blockPlaced', old, bot.blockAt(p)) },
    _updateBlockState: (p, id) => { blocks.set(K(p), registry.blocksByStateId[id].name) }, // only what the bot sees
    supportFeature: () => true, mount: e => { bot.vehicle = e; e.passengers = [...(e.passengers || []), bot.entity]; bot.emit('mount') },
    attack: e => { (world.hits = world.hits || []).push(world.held || 'hand'); if (--e.hp <= 0) { bot.emit('entityDead', e); remove(e); if (e.drop) spawnItem(e.drop, 2, e.position) } },
    recipesAll: (id, m, table) => Recipe.find(id, null).filter(r => !r.requiresTable || table),
    recipesFor: (id, m, n = 1, table) => bot.recipesAll(id, m, table).filter(r => r.delta.every(d => d.count >= 0 || (inv[registry.items[d.id].name] || 0) >= -d.count * Math.ceil(n / r.result.count))), // like mineflayer: enough for n items
    _syncWindow: async () => { outOfStep = false },
    craft: async (r, n) => { await new Promise(later); if (Date.now() - pulledAt < 1500) { await new Promise(resolve => setTimeout(resolve, 300)); throw new Error('Event windowOpen did not fire within timeout of 20000ms') } if (deafCraft || outOfStep) { if (deafCraft) deafCraft--; throw new Error('Event updateSlot:0 did not fire within timeout of 20000ms') } for (let i = 0; i < n; i++) { const full = () => { const made = r.delta.find(d => d.count > 0); const name = registry.items[made.id].name; return bot.inventory.emptySlotCount() < 0 && inv[name] <= made.count && made } /* no slot for it: thrown on the ground */; if (stuckCraft) { stuckCraft--; for (const d of r.delta) if (d.count < 0) { add(registry.items[d.id].name, d.count); grid.push([registry.items[d.id].name, -d.count]) } continue } for (const d of r.delta) add(registry.items[d.id].name, d.count); const lost = full(); if (lost) add(registry.items[lost.id].name, -lost.count) } }, // stuckCraft: like the server, the ingredients stay in the 2x2 grid
    closeWindow: w => { if (w === bot.inventory) { for (const [n, c] of grid) add(n, c); grid = [] } }, // closing the inventory gives the grid back
  })
  bot.entities = { 1: bot.entity, 2: P, 3: Q }
  bot.equip = async (i, dest = 'hand') => { const slot = { head: 5, torso: 6, legs: 7, feet: 8, 'off-hand': 45 }[dest]; if (slot) { const was = bot.inventory.slots[slot]; if (was) add(was.name, 1); add(i.name, -1); bot.inventory.slots[slot] = { ...i, count: 1 }; return } world.held = i.name; bot.heldItem = i; serverHeld = inv[i.name] && (uses[i.name] === undefined || uses[i.name] > 0) ? i.name : null } // broken a moment ago: the server has nothing to put in the hand
  bot.toss = async (type, m, n) => {
    throws.push(!looked ? 'not aimed' : Date.now() - looked.t < 100 ? 'too soon' : looked.p.distanceTo(P.position.offset(0, 1.62, 0)) < 0.1 ? 'face from ' + Math.round(bot.entity.position.distanceTo(P.position)) : looked.p.y > P.position.y + 1.7 ? 'above the face' : 'elsewhere'); looked = null
    const e = spawnItem(registry.items[type].name, n, P.position.offset(0, 0, 2)); add(registry.items[type].name, -n)
    if (takes) setTimeout(() => { if (e.isValid) { collect(P, e); bot.emit('playerCollect', P, e); remove(e); process.send({ got: e.getDroppedItem().name, n: e.n }) } }, 150)
  }
  bot.tossStack = i => bot.toss(i.type, null, i.count)
  // furnaces: what lies in one stays there; it cooks as long as it has fuel, 10 ms a piece
  const ovens = {}; const cooks = { raw_iron: 'iron_ingot', raw_gold: 'gold_ingot', raw_copper: 'copper_ingot', ...require('../src/config/tuning').food.cooked }
  bot.openFurnace = async b => {
    const o = ovens[K(b.position)] = ovens[K(b.position)] || { in: null, fuel: null, out: null }; trace.push(`open ${b.name}`)
    const put = (slot, type, n) => { const it = registry.items[type].name; if ((inv[it] || 0) < n) throw new Error(`no ${it}`); add(it, -n); o[slot] = { name: it, count: n } }
    const heat = () => { if (!o.in || !(o.fuel || o.warm)) return; let n = 0; const from = o.in.name; for (o.warm = o.warm || 0; n < o.in.count; n++) { if (o.warm < 1) { if (!o.fuel) break; o.warm += /coal/.test(o.fuel.name) ? 8 : 1.5; if (!--o.fuel.count) o.fuel = null } o.warm-- } setTimeout(() => { o.in.count -= n; if (!o.in.count) o.in = null; o.out = { name: cooks[from], count: n } }, n * 10) }
    const get = slot => { if (o[slot]) add(o[slot].name, o[slot].count); o[slot] = null }
    return { inputItem: () => o.in, fuelItem: () => o.fuel, outputItem: () => o.out, putInput: async (t, m, n) => { put('in', t, n); heat() }, putFuel: async (t, m, n) => { put('fuel', t, n); heat() }, takeOutput: async () => get('out'), takeInput: async () => get('in'), takeFuel: async () => get('fuel'), close () {} }
  }
  // beds: `red_bed:foot`, `red_bed:foot-taken`; lying down is told by the server
  bot.isSleeping = false; const up = () => { if (bot.isSleeping) { bot.isSleeping = false; trace.push('woke'); bot.emit('wake') } }
  bot.sleep = async b => { trace.push(`sleeps at ${K(b.position)}`); bot.isSleeping = true; bot.emit('sleep') }; bot.wake = async () => { setTimeout(up, 20) }
  // chests: what is put in stays there; a full one refuses like the library ("destination full")
  bot.openContainer = async b => { const k = [b.position.x, b.position.y, b.position.z].join(','); return { slots: fullChests.has(k) ? Array.from({ length: 27 }, () => ({ type: registry.itemsByName.stone.id, count: 64, stackSize: 64 })) : Array(27).fill(null), inventoryStart: 27, deposit: async (type, meta, n) => { if (fullChests.has(k)) { const it = registry.items[type].name; add(it, -n); cursor = [it, n]; throw new Error('destination full') } const it = registry.items[type].name; add(it, -n); (chests[k] = chests[k] || {})[it] = (chests[k][it] || 0) + n }, withdraw: async (type, meta, n) => { const it = registry.items[type].name; chests[k][it] -= n; add(it, n) }, containerItems: () => Object.entries(chests[k] || {}).map(([name, count]) => ({ name, count, type: registry.itemsByName[name].id })), close () { if (cursor) { const c = cursor; cursor = null; setTimeout(() => add(c[0], c[1]), 300) } } } } // closing gives back what is on the cursor, a moment later
  const pathfinderApi = {
    setMovements: m => { world.moves = m }, bestHarvestTool: b => { if (!b) throw new TypeError("Cannot read properties of null (reading 'digTime')"); const hand = digTime(b, null); const best = bot.inventory.items().map(i => ({ i, t: digTime(b, i.name) })).sort((x, y) => x.t - y.t)[0]; return best && best.t < hand ? best.i : null }, isMoving: () => false, // like the library: no block → throws
    setGoal: g => { goal = g; walks++; if (unhang) { unhang(); unhang = null } if (g) setTimeout(() => { if (goal === g && !(pool && bot.entity.isInWater) && !noFollow) moveTo(g) }, 20) },
    goto: async g => { if (pool && bot.entity.isInWater) throw new Error('No path to the goal!'); await new Promise(resolve => setTimeout(resolve, 2)); if (unloadedDig) { unloadedDig = false; setTimeout(() => bot.pathfinder.bestHarvestTool(bot.blockAt(new Vec3(0, -999, 0), false) && null), 1) } if (detour) { // a long way round, like the library reports it; the walk can be stopped
      const far = detour; detour = 0; const to = new Vec3(g.x, g.y, g.z); let stopped = false
      bot.emit('path_update', { status: 'success', path: [bot.entity.position.offset(0, 0, far / 2), to.offset(0, 0, far / 2), to] })
      await new Promise(resolve => { unhang = () => { stopped = true; resolve() }; setTimeout(resolve, 250) }); unhang = null
      if (stopped) throw new Error('Path was stopped before it could be completed!')
    }
    if (failWalks > 0) { failWalks--; throw new Error('No path to the goal!') } if (hangAt !== null && g.x === hangAt && hangs-- > 0) { await new Promise(resolve => { unhang = resolve }); throw new Error('goal changed') } if (!await moveTo(g)) throw new Error('The goal was changed before it could be completed!') } // hangAt: a walk to this x never ends
  }
  process.on('message', m => {
    if (m.reset) { bot.inventory.slots.length = 0; silent = 0; noFollow = false; seeks = false; shore = null; pool = false; grabs = 0; fell = 0; slots = 36; chests = {}; fullChests = new Set(); world.hits = []; world.held = null; bot.heldItem = null; blocks.clear(); inv = {}; takes = true; failWalks = 0; digMs = 0; loseDrops = 0; realDrops = false; detour = 0; hangAt = null; hangs = Infinity; climbCost = 0; path = []; kept.clear(); walks++; serverHeld = null; for (const k of Object.keys(uses)) delete uses[k]; under = 0; trace = []; throws = []; bot.food = 20; bot.health = 20; bot.entity.position = new Vec3(0, 64, 0); for (const e of Object.values(bot.entities)) if (e.id > 3) remove(e) }
    if (m.chat) bot.emit('chat', m.chat[0], m.chat[1])
    if (m.inv) inv = { ...m.inv }
    if (m.blocks) for (const [x, y, z, n] of m.blocks) blocks.set(`${x},${y},${z}`, n)
    // blocks that change while the bot watches: [x, y, z, new name], in the order the server sends them
    if (m.change) for (const [x, y, z, n] of m.change) { const p = new Vec3(x, y, z); const old = bot.blockAt(p); blocks.set(K(p), n); bot.emit('blockUpdate', old, bot.blockAt(p)) }
    if (m.mobTo) for (const e of Object.values(bot.entities)) if (e.name === m.mobTo[0]) e.position = new Vec3(...m.mobTo[1])
    if (m.mobs) for (const [n, x, drop, fenced, baby] of m.mobs) { const known = registry.entitiesByName[n]; const e = { id: ++ids, type: known.type, kind: known.category, name: n, position: new Vec3(x, 64, 0), height: 1, isValid: true, hp: 1, drop, fenced, metadata: { 15: !!baby, 16: !!baby } }; bot.entities[e.id] = e }
    if (m.chase) { const step = m.chase; const t = setInterval(() => { const e = Object.values(bot.entities).find(x => x.name === 'creeper'); if (!e) return clearInterval(t); const d = bot.entity.position.minus(e.position); if (d.norm() < 16 && d.norm() > 1) e.position = e.position.plus(d.normalize().scaled(step)) }, 100) } // the creeper follows, this many blocks each 100 ms
    if (m.gone && bot.vehicle && bot.vehicle.name === m.gone) { bot.vehicle = P.vehicle = null } // the boat broke
    if (m.gone) for (const e of Object.values(bot.entities)) if (e.name === m.gone) remove(e)
    if (m.put) for (const [x, y, z, n] of m.put) { const p = new Vec3(x, y, z); const old = bot.blockAt(p); blocks.set(K(p), n); bot.emit('blockPlaced', old, bot.blockAt(p)) } // step blocks of its way
    if (m.item) spawnItem(m.item[0], m.item[1], bot.entity.position.offset(...(m.item[2] || [4, 0, 0]))) // [name, count, how far away]
    if ('time' in m) { bot.time.timeOfDay = m.time; if (m.time < 12000) up() }
    if (m.at || (m.set && m.set.pos)) walks++
    if (m.at) bot.entity.position = new Vec3(...m.at)
    if (m.qat) Q.position = new Vec3(...m.qat)
    if (m.pat) P.position = new Vec3(...m.pat) // where player P stands
    if (m.set) { if ('noFollow' in m.set) noFollow = m.set.noFollow; if ('deafCraft' in m.set) deafCraft = m.set.deafCraft; if ('outOfStep' in m.set) outOfStep = m.set.outOfStep; if ('slots' in m.set) slots = m.set.slots; if ('grabs' in m.set) grabs = m.set.grabs; if ('blind' in m.set) blind = m.set.blind; if ('shore' in m.set) shore = m.set.shore; if ('seeks' in m.set) seeks = m.set.seeks; if ('takes' in m.set) takes = m.set.takes; if ('food' in m.set) bot.food = m.set.food; if ('pool' in m.set) pool = m.set.pool; if ('failWalks' in m.set) failWalks = m.set.failWalks; if ('loseDrops' in m.set) loseDrops = m.set.loseDrops; if ('detour' in m.set) detour = m.set.detour; if ('hangAt' in m.set) hangAt = m.set.hangAt; if ('climbCost' in m.set) climbCost = m.set.climbCost; if ('hangs' in m.set) hangs = m.set.hangs; if ('realDrops' in m.set) realDrops = m.set.realDrops; if ('digMs' in m.set) digMs = m.set.digMs; if ('unloadedDig' in m.set) unloadedDig = m.set.unloadedDig; if ('stuckCraft' in m.set) stuckCraft = m.set.stuckCraft; if (m.set.fullChests) fullChests = new Set(m.set.fullChests.map(p => p.join(','))); if ('inWater' in m.set) bot.entity.isInWater = m.set.inWater; if ('oxygen' in m.set) bot.oxygenLevel = m.set.oxygen; if ('onGround' in m.set) bot.entity.onGround = m.set.onGround; if (m.set.pos) bot.entity.position = new Vec3(...m.set.pos); if ('breakAfter' in m.set) for (const n of Object.keys(inv)) if (/_pickaxe$/.test(n)) uses[n] = m.set.breakAfter }
    if (m.set) { if ('slips' in m.set) slips = m.set.slips; if ('refuse' in m.set) refuse = m.set.refuse; if ('silent' in m.set) silent = m.set.silent; if ('abort' in m.set) abort = m.set.abort }
    if (m.boat) { // [x, who sits in it]
      const e = { id: ++ids, type: 'other', name: 'oak_boat', position: new Vec3(m.boat[0], 64, 0), isValid: true, passengers: [] }; bot.entities[e.id] = e
      if (m.boat[1]) { e.passengers.push(P); P.vehicle = e }
      if (m.boat[2]) bot.mount(e) // the bot sits in it too, put there by someone else
    }
    if (m.outOfBoat) { P.vehicle.passengers = P.vehicle.passengers.filter(x => x !== P); P.vehicle = null }
    if (m.die) { inv = {}; bot.health = 0; bot.emit('death'); setTimeout(() => { bot.health = 20 }, 200) }
    if (m.hurt) bot.emit('entityHurt', bot.entity)
    if (m.path) bot.emit('path_update', { status: 'success', path: m.path.map(([x, y, z]) => new Vec3(x, y, z)) }) // the route the pathfinder planned
    if (m.ask) {
      const mv = world.moves
      const moves = mv && { liquidCost: mv.liquidCost, maxDropDown: mv.maxDropDown, infiniteLiquidDropdownDistance: mv.infiniteLiquidDropdownDistance }
      const at = m.ask.cost === 'unloaded' ? {} : m.ask.cost && { position: new Vec3(...m.ask.cost) } // unloaded: the pathfinder's stand-in block, no position
      const cost = at && mv ? [...mv.exclusionAreasStep, ...(mv.exclusionAreasBreak || []), ...(mv.exclusionAreasPlace || [])].reduce((s, f) => s + f(at), 0) : undefined
      process.send({ fell, pulls, digging: !!digging, keys: world.keys || [], looked: looked ? [looked.p.x, looked.p.y, looked.p.z] : null, atOnce: looked && looked.atOnce, riding: !!bot.vehicle, hits: world.hits || [], chests, inv, trace, throws, path, under, at: K(bot.entity.position), block: m.ask.block && name(new Vec3(...m.ask.block)), moves, cost })
    }
  })
  // like mineflayer: plugins are put in later (once the server lets it), in the order they were loaded
  setImmediate(() => { bot.pathfinder = pathfinderApi; for (const p of plugins) if (typeof p === 'function') p(bot); setTimeout(() => bot.emit('spawn'), 20) }) // it joins only after that, also on a busy PC
  bot._client.write = (name, data) => { if (name === 'player_input' && data.inputs.shift && bot.vehicle) { const v = bot.vehicle; v.passengers = v.passengers.filter(x => x !== bot.entity); bot.vehicle = null; bot.emit('dismount', v) } }
  return bot
}

Module._load = function (request, ...rest) {
  if (request === 'mineflayer') return { createBot }
  if (request === './engine' || request === './connection/engine') return { ...load.call(this, request, ...rest), detect: async () => ({ version: MC, name: MC }) } // tested on its own
  if (request !== 'mineflayer-pathfinder') return load.call(this, request, ...rest)
  if (lib) return lib
  const { Vec3 } = real('vec3')
  const near = class { constructor (x, y, z, r) { this.x = x; this.y = y; this.z = z; this.r = r || 0; this.p = () => new Vec3(x, y, z) } isEnd (p) { return Math.hypot(p.x - this.x, p.z - this.z) <= this.r + 1 } }
  const at = class { constructor (v) { this.pos = v; this.p = () => new Vec3(v.x + 1, 64, v.z) } isEnd (p) { return Math.hypot(p.x - this.pos.x, p.z - this.pos.z) < 4 } }
  lib = {
    pathfinder: {}, Movements: class { blocksToAvoid = new Set(); safeToBreak () { return true } },
    goals: {
      GoalNear: near, GoalBlock: near, GoalLookAtBlock: at, GoalPlaceBlock: at,
      GoalNearXZ: class { constructor (x, z) { this.x = x; this.z = z; this.p = () => new Vec3(x, 64, z) } isEnd () { return true } },
      GoalFollow: class { constructor (e) { this.entity = e; this.p = () => e.fenced ? null : e.position.offset(1, 0, 0) } isEnd () { return true } }, // fenced: no way to it
    }
  }
  return lib
}
