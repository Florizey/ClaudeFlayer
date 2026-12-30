'use strict'
// Everything the bot does during orders, one block per topic. What the agent can call and how: commands.js. Moving around is in
// movement.js, numbers and block lists in src/config/tuning.js (ctx.opt('<task>')). `sender_api.js reload` applies edits.
//   world       questions about the world and the inventory; item patterns
//   digging     digs one block and makes sure the server agrees
//   hands       picks up drops, uses doors and levers
//   building    place, build, house, findsite
//   combat      attack, hunt
//   items       give, collect, craft, deposit, withdraw, drop, equip
//   memory      places, notes, forgetworld
//   mining      bring, mine, dig, findblock, block, tool (also wood)
//   protection  check, zones, protect
// A command block returns { tasks, instant }: tasks take time, are cancelled by stop and paused by reflexes: (args, token) =>
// result; what they need after a pause they keep in args. instant ones answer at once. args.result = { got, total } when the
// world has less than asked. ctx is the shared context put together in src/main.js. Every command needs a check in check.js.

const { digGoal } = require('./movement')

// ================================================================ world: read-only questions about the world and the inventory
function worldQueries (ctx) {
  const B = () => ctx.bot
  const DIRS = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] }

  const label = e => e.username || e.name || 'entity'
  const dist = e => e.position.distanceTo(B().entity.position)
  const isHostile = e => e.type === 'hostile' || e.kind === 'Hostile mobs'
  // a baby animal (the game keeps it in the entity's metadata; its place there moved in 1.17). Baby monsters do not count
  const isBaby = e => {
    if (isHostile(e) || e.type === 'player' || !e.metadata) return false
    const at = ((B().registry.entitiesByName[e.name] || {}).metadataKeys || []).indexOf('baby')
    return e.metadata[at >= 0 ? at : B().registry.isOlderThan('1.17') ? 15 : 16] === true
  }
  const nearestPlayer = range => B().nearestEntity(e => e.type === 'player' && e.username !== B().username && dist(e) <= range)
  const pos = () => { const p = B().entity.position; return `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}` }

  function facing () {
    const yaw = B().entity.yaw
    const dx = -Math.sin(yaw); const dz = -Math.cos(yaw)
    return Math.abs(dx) > Math.abs(dz) ? (dx > 0 ? 'east' : 'west') : (dz > 0 ? 'south' : 'north')
  }
  // item patterns: 'dirt', '*_log' (any wood), 'beef|leather' → a function that says whether a name fits
  const fits = pattern => {
    if (!/[*|]/.test(pattern)) return n => n === pattern
    const r = new RegExp(`^(${String(pattern).replace(/\*/g, '\\w*')})$`); return n => r.test(n)
  }
  const countItem = pattern => { const f = fits(pattern); return B().inventory.items().reduce((n, i) => n + (f(i.name) ? i.count : 0), 0) }
  // what of its kit (tuning.js equipment) it neither carries nor wears, in iron or better
  const unarmed = () => {
    const { kit, armorTiers } = ctx.opt('equipment'); const bot = B(); const good = armorTiers.slice(0, armorTiers.indexOf('iron') + 1)
    const names = new Set([...bot.inventory.items(), ...[5, 6, 7, 8, 45].map(i => bot.inventory.slots[i])].filter(Boolean).map(i => i.name))
    return Object.keys(kit).filter(k => !(/^iron_/.test(k) ? good.map(t => k.replace('iron', t)) : [k]).some(n => names.has(n)))
  }
  const carried = () => { const have = {}; for (const i of B().inventory.items()) have[i.name] = (have[i.name] || 0) + i.count; return have }
  // block → the item it gives; some drops do not exist in every version (raw iron came with 1.17; before, the ore drops itself)
  const itemOf = block => {
    if (block === 'wood') return '*_log'
    if (block === 'leaves') return '*_leaves'
    if (block === 'planks') return '*_planks'
    const d = ctx.opt('mining').drops[block]; return d && B().registry.itemsByName[d] ? d : block
  }
  function invText () {
    return 'inv: ' + (Object.entries(carried()).map(([n, c]) => `${c} ${n}`).join(', ') || 'empty')
  }
  function nearbyText (radius = ctx.opt('basics').nearbyRadius) {
    const bot = B()
    const list = Object.values(bot.entities).filter(e => e !== bot.entity && e.position && dist(e) <= radius)
      .sort((a, b) => dist(a) - dist(b)).slice(0, 15).map(e => `${label(e)}${isHostile(e) ? '(hostile)' : ''} ${dist(e).toFixed(0)}m`)
    return 'nearby: ' + (list.join(', ') || 'nothing')
  }
  function stateText () {
    const bot = B()
    const dim = String(bot.game.dimension || '').replace('minecraft:', '')
    const zone = ctx.memory.zoneAt(bot.entity.position.floored())
    const worn = [5, 6, 7, 8].map(s => bot.inventory.slots[s]).filter(Boolean).map(i => i.name.split('_')[0])
    const reflex = ctx.reflex()
    return [
      `pos ${pos()} ${dim} facing ${facing()}${zone ? ` in "${zone.name}"` : ''} | hp ${bot.health === undefined ? '?' : Math.round(bot.health)} food ${bot.food ?? '?'} | time ${bot.time.timeOfDay}`,
      `hand: ${bot.heldItem ? bot.heldItem.name : 'empty'} | armor: ${worn.join(',') || 'none'} | task: ${ctx.taskText()} | reflex: ${reflex ? reflex.name : 'none'} | idle: ${ctx.idleStatus()}`,
      `orders: ${ctx.ordersText().replace(/\n/g, '\n        ')}`,
      nearbyText(),
      invText()
    ].join('\n')
  }
  function playerEntity (name) {
    const p = B().players[name]
    if (!p || !p.entity) throw new Error(`player ${name} is not in view`)
    return p.entity
  }
  function blockId (name) { const b = B().registry.blocksByName[name]; if (!b) throw new Error(`unknown block ${name}`); return b.id }
  function invItem (name) { const it = B().inventory.items().find(i => i.name === name); if (!it) throw new Error(`no ${name} in inventory`); return it }

  // a block full of water: water, bubbles, water plants (always in water) or waterlogged
  const WATERY = /^(water|bubble_column|kelp|kelp_plant|seagrass|tall_seagrass)$/
  const isWater = b => !!b && (WATERY.test(b.name) || !!(b.getProperties && b.getProperties().waterlogged === true))
  const isAir = b => !!b && /^(cave_|void_)?air$/.test(b.name)

  return { fits, carried, unarmed, itemOf, isWater, isAir, DIRS, label, dist, isHostile, isBaby, nearestPlayer, pos, facing, countItem, invText, nearbyText, stateText, playerEntity, blockId, invItem }
}

// ================================================================ digging: digs one block and makes sure the server agrees that it is gone.
// bot.dig ends when its own time is over; the server may put the block back, or other code may interrupt it. Tuning: mining.dig
function carefulDigging (ctx) {
  const S = name => ctx.opt(name)
  const { sleep, check, log } = ctx
  const FALLS = /sand$|gravel$|concrete_powder$/
  const solid = b => !!b && b.boundingBox !== 'empty'

  // what the server says about the block: its answer, or what the bot sees when no answer comes
  function answer (pos, ms) {
    const bot = ctx.bot; const event = `blockUpdate:${pos}`
    return new Promise(resolve => {
      const done = b => { clearTimeout(timer); bot.removeListener(event, onUpdate); resolve(b) }
      const onUpdate = (old, now) => { if (now) done(now) }
      const timer = setTimeout(() => done(bot.blockAt(pos)), ms)
      bot.on(event, onUpdate)
    })
  }

  // quick: trusts that it is gone. Who needs to be sure looks later
  return async function digSure (block, token, quick = false) {
    const bot = ctx.bot; const s = S('mining').dig; const pos = block.position
    for (let i = 1; ; i++) {
      for (let t = 0; t < s.standStillMs && bot.entity.onGround === false && !bot.entity.isInWater; t += 50) await sleep(50) // in the air digging takes five times as long
      check(token)
      const now = bot.blockAt(pos)
      if (i > 1 && !solid(now)) return
      const tool = bot.pathfinder.bestHarvestTool(now || block)
      if (tool) await bot.equip(tool, 'hand')
      check(token)
      ctx.digging(block)
      const held = bot.heldItem; const spent = !!held && held.maxDurability > 0 && held.maxDurability - (held.durabilityUsed || 0) <= s.lastUses
      const steady = !bot.entity.isInWater && bot.entity.onGround !== false // swimming or in a hop the server may need far longer for it than the bot reckons
      let why = 'the server put it back'
      try {
        await bot.dig(now || block, true)
        if (FALLS.test(block.name)) return // the next one falls into its place
        if (quick && !spent && steady && !bot.entity.isInWater) return
        const left = await answer(pos, s.answerMs)
        if (spent) await sleep(s.brokenMs)
        if (!left || left.type !== block.type) return // gone, or something else fell into its place
      } catch (e) {
        check(token)
        if (!/aborted/i.test(e.message)) throw e
        why = 'interrupted'
      }
      check(token)
      log('dig', `${block.name} at ${pos.x},${pos.y},${pos.z} is still there (${why}), try ${i}/${s.tries}`)
      if (i >= s.tries) throw new Error(`${block.name} at ${pos.x},${pos.y},${pos.z} does not break`)
      while (ctx.isEating()) await sleep(200)
      await sleep(s.retryMs)
    }
  }
}

// ================================================================ hands: drops on the ground, doors and levers, raw keys
function hands (ctx, { goals, key, walkOrGiveUp, swimTo, v, B }) {
  const { sleep, check, log } = ctx
  // A drop in the water: from dry ground right beside it, else it is left alone. Who jumps in after it needs longer than for a new one
  async function fromBank (d, token, waitMs, clock) {
    const p = d.position.floored(); const at = (x, y, z) => B().blockAt(p.offset(x, y, z)) || {}
    const banks = []
    for (const x of [-1, 0, 1]) for (const z of [-1, 0, 1]) for (const y of [0, 1]) if (at(x, y - 1, z).boundingBox === 'block' && at(x, y, z).boundingBox === 'empty' && !ctx.isWater(at(x, y, z)) && at(x, y + 1, z).boundingBox === 'empty') banks.push(p.offset(x, y, z))
    const me = B().entity.position; const [q] = banks.sort((a, b) => a.distanceTo(me) - b.distanceTo(me))
    if (q && await walkOrGiveUp(new goals.GoalBlock(q.x, q.y, q.z), () => q, token, clock)) for (let t = 0; t < waitMs && d.isValid; t += 100) await sleep(100)
    if (d.isValid) log('items', `the drop at ${key(p)} fell into the water, leaving it`)
    return !d.isValid
  }
  // in: an item on the ground → out: true once it is picked up (or gone), false: skip it.
  // Close by is mostly enough; if it still lies there after nearMs, step onto it and wait onMs.
  async function fetchDrop (d, token, nearMs, onMs) {
    const clock = {}
    if (ctx.swimAllowed() && d.isValid && ctx.isWater(B().blockAt(d.position)) && await swimTo(() => d.position, () => !d.isValid, token)) return true
    if (!ctx.swimAllowed() && d.isValid && ctx.isWater(B().blockAt(d.position))) return fromBank(d, token, onMs, clock)
    if (ctx.swimAllowed() && d.isValid && B().entity.isInWater) { // it lies on the bank, and no way is found out of the water: up there by hand
      const me = () => B().entity
      await swimTo(() => d.position, () => !d.isValid || (!me().isInWater && me().onGround), token)
    }
    for (const [near, waitMs] of [[1, nearMs], [0, onMs]]) {
      check(token)
      if (!d.isValid) return true
      const p = d.position
      if (!await walkOrGiveUp(new goals.GoalNear(p.x, p.y, p.z, near), () => d.position, token, clock)) break
      for (let t = 0; t < waitMs && d.isValid; t += 100) await sleep(100)
    }
    if (d.isValid) log('items', `could not get the drop at ${key(d.position.floored())}, skipping it`)
    return !d.isValid
  }
  // Something fell close by → the drop, or null. Not what it threw itself (a player is to take that), not in water or lava, not
  // over an edge, and not what it could not get before.
  const own = new Set(); const left = new WeakSet() // own: by uuid, an item that comes into view again is a new object
  const nameOf = e => e.uuid || e.id; let thrownAt = 0
  function closeBy () {
    const bot = B(); const c = ctx.opt('items').closeBy
    if (!c || Date.now() - thrownAt < 1200 || !bot.inventory.emptySlotCount || !bot.inventory.emptySlotCount()) return null
    const lies = e => { const p = e.position.floored(); const under = B().blockAt(p.offset(0, -1, 0)); const at = B().blockAt(p); return !!at && !ctx.isWater(at) && !/lava|fire/.test(at.name) && !!under && (under.boundingBox === 'block' || at.boundingBox === 'block') && !/magma|cactus/.test(under.name) }
    return bot.nearestEntity(e => e.name === 'item' && !own.has(nameOf(e)) && !left.has(e) && e.position.distanceTo(bot.entity.position) <= c.range && Math.abs(e.position.y - bot.entity.position.y) < 1.6 && lies(e))
  }
  // → true: there was something, whether it got it or not
  async function takeCloseBy (token) {
    const d = closeBy()
    if (!d) return false
    const [near, on] = ctx.opt('items').closeBy.waitsMs
    if (await fetchDrop(d, token, near, on)) log('items', 'picked up what lay close by'); else left.add(d)
    return true
  }
  // items that appear right after it threw something are its own
  async function markOwn (before, name) { // name: only this item, the block it digs meanwhile is not its own
    thrownAt = Date.now()
    for (let i = 0; i < 10; i++) { await sleep(100); for (const e of Object.values(B().entities)) if (e.name === 'item' && !before.has(e.id) && e.position && e.position.distanceTo(B().entity.position) < 7 && (!name || ((e.getDroppedItem && e.getDroppedItem()) || {}).name === name)) own.add(nameOf(e)) }
    while (own.size > 500) own.delete(own.values().next().value)
  }
  // what it has more of than `before`, of items that fit the pattern → [{ item, count }]
  const gained = (before, pattern) => { const f = ctx.fits(pattern); return Object.entries(ctx.carried()).map(([item, n]) => ({ item, count: n - (before[item] || 0) })).filter(p => p.count > 0 && f(p.item)) }
  // Room for what an order gets (name or pattern)? A full bag picks nothing up: the player says whether some earth or stone may go.
  // Once per order (args.room), then one stack each time it is full again.
  // toward: where it goes next; what it drops lands behind it, else it walks over it and has it again. keep: names of which one stack
  // has to stay. slots: so many free ones when it has to drop something
  async function makeRoom (item, args, token, { toward = null, keep = [], slots = 1 } = {}) {
    const bot = B(); const fits = ctx.fits(item); const stacks = () => bot.inventory.items()
    const room = () => bot.inventory.emptySlotCount() > 0 || stacks().some(i => fits(i.name) && i.count < (i.stackSize || 64))
    if (room()) return
    const drop = () => stacks().filter(i => ctx.opt('items').junk.test(i.name) && !fits(i.name) && !(keep.includes(i.name) && stacks().filter(o => o.name === i.name).length < 2)).sort((a, b) => a.count - b.count)[0]
    const no = () => ctx.fail('the bag is full', { reply: { msg: 'bagFullNo' } })
    if (!drop() || !ctx.hasOrder()) throw no()
    if (!args.room && !(args.room = await ctx.ask('bagFull', token))) throw no()
    if (room()) return // meanwhile somebody took something
    for (let junk = drop(); junk && bot.inventory.emptySlotCount() < slots; junk = drop()) {
      log('items', `the bag is full: drops ${junk.count} ${junk.name}`)
      ctx.markOwn(new Set(Object.values(bot.entities).map(e => e.id)), junk.name).catch(() => {})
      if (toward) { const me = bot.entity.position; await bot.lookAt(me.offset(me.x - toward.x, 1.6, me.z - toward.z)).catch(() => {}) }
      await bot.tossStack(junk); await sleep(300)
    }
  }
  return {
    makeRoom,
    isOwn: e => own.has(nameOf(e)),
    fetchDrop,
    gained,
    takeCloseBy,
    markOwn,
    instant: {
      // right-click a block within reach (door, lever, button)
      use: async ({ x, y, z }) => {
        const b = B().blockAt(v(x, y, z))
        if (!b) throw new Error('not loaded')
        await B().activateBlock(b); await sleep(300)
        return `${b.name} ${JSON.stringify(B().blockAt(b.position).getProperties())}`
      },
      // raw keys: face=north|south|east|west keys=forward,jump,sprint ms=800
      press: async ({ keys = 'forward', ms = 800, face }) => {
        const YAW = { north: 0, west: Math.PI / 2, south: Math.PI, east: -Math.PI / 2 }
        if (face !== undefined) { if (!(face in YAW)) throw new Error('face: north/south/east/west'); await B().look(YAW[face], 0, true) }
        const list = String(keys).split(',').map(k => k.trim())
        ctx.touch()
        for (const k of list) B().setControlState(k, true)
        await sleep(Math.min(ms, 5000))
        for (const k of list) B().setControlState(k, false)
        await sleep(300)
        return `at ${ctx.pos()} facing ${ctx.facing()}`
      }
    }
  }
}

// ================================================================ building
function buildingCommands (ctx, actions) {
  const { goals, Vec3, sleep, log, memory, check } = ctx
  const { B, v, key, S, smartGoto } = actions

  // ---------------------------------------------------------------- placing and building
  async function placeOne (item, target, token) {
    const bot = B()
    const at = bot.blockAt(target)
    if (at && at.boundingBox !== 'empty') return at.name === item ? 'already' : `blocked by ${at.name}`
    let ref = null
    for (const [dx, dy, dz] of [[0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]]) {
      const b = bot.blockAt(target.offset(dx, dy, dz))
      if (b && b.boundingBox === 'block') { ref = b; break }
    }
    if (!ref) return 'nothing to place against'
    const eye = bot.entity.position.offset(0, bot.entity.eyeHeight || 1.62, 0)
    const feet = bot.entity.position.floored()
    const inMyBody = target.x === feet.x && target.z === feet.z && (target.y === feet.y || target.y === feet.y + 1)
    if (eye.distanceTo(target.offset(0.5, 0.5, 0.5)) > S('building').placeReach || inMyBody) {
      await smartGoto(new goals.GoalPlaceBlock(target, bot.world, { range: 4 }), token, 1)
    }
    check(token)
    while (ctx.isEating()) await sleep(200)
    await bot.equip(ctx.invItem(item), 'hand')
    check(token)
    ctx.markPlacing()
    try { await bot.placeBlock(ref, target.minus(ref.position)) } catch (e) {
      const now = bot.blockAt(target)
      if (!now || now.boundingBox === 'empty') throw e
    }
    return 'placed'
  }
  // out (optional): { got, total } is filled in: blocks that stand there now, of all asked
  async function buildList (list, token, out = {}) {
    let placed = 0; let already = 0; const failed = []; const placedAt = []; const again = []
    out.total = list.length; out.got = 0
    const all = list; list = list.slice()
    for (let i = 0; i < list.length || again.length; i++) {
      check(token)
      if (i === list.length) { failed.length = 0; list.push(...again.splice(0)) } // refused ones once more, now that the rest stands
      const b = list[i]; const second = i >= all.length
      if (!ctx.countItem(b.item)) {
        const need = list.slice(i).filter(x => x.item === b.item).length
        out.got = placed + already
        return `placed ${placed}; stopped: out of ${b.item} (need ${need} more)`
      }
      try {
        const r = await placeOne(b.item, b.pos, token)
        if (r === 'placed') { placed++; if (placedAt.length < 8) placedAt.push(key(b.pos)) } else if (r === 'already') already++; else { failed.push(`${key(b.pos)}: ${r}`); if (!second) again.push(b) }
      } catch (e) {
        if (token.cancelled) throw e
        failed.push(`${key(b.pos)}: ${e.message}`); if (!second) again.push(b)
      }
    }
    out.got = placed + already
    return `placed ${placed}${placed && placed <= 8 ? ` (${placedAt.join(' ')})` : ''}, already ${already}, failed ${failed.length}${failed.length ? ': ' + failed.slice(0, 6).join('; ') : ''}`
  }
  function groundY (x, z, fromY) {
    for (let y = fromY + 8; y >= fromY - 8; y--) {
      const b = B().blockAt(new Vec3(x, y, z))
      if (b && b.boundingBox === 'block' && !/leaves|log/.test(b.name)) return y
    }
    return null
  }
  // in: [{ pos, item }] → throws "I need 12 cobblestone" when the inventory does not cover what is still to place
  function needBlocks (list) {
    const need = {}
    for (const b of list) { const at = B().blockAt(b.pos); if (!at || at.name !== b.item) need[b.item] = (need[b.item] || 0) + 1 }
    const missing = Object.entries(need).map(([item, n]) => [item, n - ctx.countItem(item)]).filter(([, n]) => n > 0).map(([item, n]) => `${n} ${item}`).join(', ')
    if (missing) throw ctx.fail(`missing ${missing}`, { reply: { msg: 'need', item: missing } })
  }
  const isClear = b => b && b.boundingBox === 'empty' && !/water|lava/.test(b.name)

  // a flat, free square near the player or x,z
  function findSite (args) {
    const { player, x, z, size, height, radius, minDist } = { ...S('building').site, ...args }
    const bot = B()
    let c
    if (player) { const p = ctx.playerEntity(player).position; c = { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) } } else c = { x, y: Math.floor(bot.entity.position.y), z }
    const cands = []
    for (let dx = -radius; dx <= radius; dx++) for (let dz = -radius; dz <= radius; dz++) cands.push([c.x + dx, c.z + dz])
    const ctr = ([cx, cz]) => Math.hypot(cx + size / 2 - c.x, cz + size / 2 - c.z)
    cands.sort((a, b) => ctr(a) - ctr(b))
    for (const [cx, cz] of cands) {
      if (ctr([cx, cz]) < size / 2 + minDist) continue
      const h = groundY(cx, cz, c.y)
      if (h === null) continue
      let ok = true
      for (let dx = -1; dx <= size && ok; dx++) {
        for (let dz = -1; dz <= size && ok; dz++) {
          const inside = dx >= 0 && dz >= 0 && dx < size && dz < size
          if (inside && groundY(cx + dx, cz + dz, h) !== h) { ok = false; break }
          for (let dy = 1; dy <= height && ok; dy++) if (!isClear(bot.blockAt(v(cx + dx, h + dy, cz + dz)))) ok = false
          if (ok && memory.zoneAt(v(cx + dx, h + 1, cz + dz), 2)) ok = false
        }
      }
      if (ok) return { x: cx, y: h + 1, z: cz }
    }
    return null
  }

  return {
    tasks: {
      async place ({ item, x, y, z }, token) {
        ctx.invItem(item)
        const r = await placeOne(item, v(x, y, z), token)
        if (r !== 'placed' && r !== 'already') throw new Error(r)
        return `${item} at ${x},${y},${z}`
      },
      // blocks: [[x,y,z,item?], ...] placed in order. name= registers the build as a protected zone.
      async build (args, token) {
        const { blocks, item, name, owner } = args
        const num = n => n !== '' && n !== null && Number.isFinite(Number(n))
        if (!Array.isArray(blocks) || !blocks.every(b => Array.isArray(b) && b.slice(0, 3).every(num))) throw new Error('blocks must be [[x,y,z,item?], ...] with numbers')
        const list = blocks.map(b => ({ pos: v(b[0], b[1], b[2]), item: b[3] || item }))
        if (list.length >= S('building').confirmBlocks) await ctx.requireConfirm(token)
        needBlocks(list)
        const counts = {}
        const out = await buildList(list, token, counts)
        args.result = counts // fewer than asked: the bot says so instead of "Done"
        if (name) {
          const xs = list.map(b => b.pos.x); const ys = list.map(b => b.pos.y); const zs = list.map(b => b.pos.z)
          memory.addZone({ name, owner, min: [Math.min(...xs), Math.min(...ys), Math.min(...zs)], max: [Math.max(...xs), Math.max(...ys), Math.max(...zs)] })
        }
        return out
      },
      // simple box house; x,y,z = floor-level corner (lowest x and z). Registered as a protected zone + place.
      async house (args, token) {
        await ctx.requireConfirm(token)
        if (args.x === undefined) { // no spot given: a flat one near the player
          args.owner = args.owner || args.player || ctx.orderPlayer()
          const site = findSite({ player: args.player || ctx.orderPlayer(), size: args.size || S('building').house.size })
          if (!site) throw new Error('no flat spot near the player')
          Object.assign(args, site)
        }
        const { x, y, z, size, height, wall, door, doorSide, owner = args.player || ctx.orderPlayer() } = { ...S('building').house, ...args }
        let { roof, name } = args
        roof = roof || wall
        const n = size - 1; const mid = Math.floor(n / 2)
        const gap = { south: [mid, n], north: [mid, 0], east: [n, mid], west: [0, mid] }[doorSide]
        if (!gap) throw new Error('doorSide: north/south/east/west')
        const list = []
        for (let dy = 0; dy < height; dy++) {
          for (let dx = 0; dx <= n; dx++) {
            for (let dz = 0; dz <= n; dz++) {
              if (!(dx === 0 || dz === 0 || dx === n || dz === n)) continue
              if (dy < 2 && dx === gap[0] && dz === gap[1]) continue
              list.push({ pos: v(x + dx, y + dy, z + dz), item: wall })
            }
          }
        }
        const roofTiles = []
        for (let dx = 0; dx <= n; dx++) for (let dz = 0; dz <= n; dz++) roofTiles.push({ ring: Math.min(dx, dz, n - dx, n - dz), pos: v(x + dx, y + height, z + dz), item: roof })
        roofTiles.sort((a, b) => a.ring - b.ring)
        list.push(...roofTiles)
        needBlocks(list)
        const out = await buildList(list, token)
        // the door goes in from outside, facing into the house, so it sits flush with the wall
        if (door && door !== 'none' && ctx.countItem(door)) {
          const dpos = v(x + gap[0], y, z + gap[1])
          const out1 = { south: [0, 2], north: [0, -2], east: [2, 0], west: [-2, 0] }[doorSide]
          const stand = dpos.offset(out1[0], 0, out1[1])
          try {
            await smartGoto(new goals.GoalBlock(stand.x, stand.y, stand.z), token)
            await B().lookAt(dpos.offset(0.5, 0, 0.5), true)
            await placeOne(door, dpos, token)
          } catch (e) { if (token.cancelled) throw e; log('task', `door not placed: ${e.message}`) }
        }
        name = name || `house ${x},${y},${z}`
        memory.addZone({ name, owner, min: [x, y, z], max: [x + n, y + height, z + n], walls: { size, height, wall, roof, door, doorSide, name, player: owner } }) // walls: how check.js knows it
        memory.places[name] = { x: x + mid, y, z: z + mid, owner, note: `${size}x${size} ${wall} house, door ${doorSide}` }
        memory.save()
        return `${name}: ${out}`
      }
    },
    instant: {
      findsite: args => { const s = findSite(args); return s ? `site ${s.x},${s.y},${s.z}` : `no flat ${args.size || S('building').site.size} blocks wide spot nearby` }
    }
  }
}

// ================================================================ combat. Fighting back and defending players is automatic (reflexes.js)
function combatCommands (ctx, actions, tasks) {
  const { goals, sleep, check, log } = ctx
  const { B, S, explore, smartGoto, dryFirst } = actions

  async function killOne (args, token) {
    const { target } = args
    const bot = B()
    const c = S('combat')
    if (bot.players[target] || c.neverAttack.test(target)) throw ctx.fail('refused: players are never attacked', { reply: { msg: 'harm' } })
    if (!bot.registry.entitiesByName[target]) throw new Error(`unknown mob ${target}`)
    if (c.avoid.mobs.test(target)) throw ctx.fail(`it keeps away from every ${target}`, { reply: { msg: 'cant' } })
    const right = e => ctx.isBaby(e) === !!args.baby || ctx.isHostile(e) // babies only when the player asked for one
    const skip = args.unreachable = args.unreachable || new Set() // ids of mobs it could not get to
    const swims = e => !!c.meat[target] && !c.aquatic.test(target) && !ctx.swimAllowed() && ctx.isWater(bot.blockAt(e.position)) // killed there, its meat sinks and drifts off
    const nearest = ok => bot.nearestEntity(e => e !== bot.entity && e.type !== 'player' && e.name === target && right(e) && (args.only === undefined || e.id === args.only) && !skip.has(e.id) && ctx.dist(e) < (args.only === undefined ? c.attackSearchRange : 200) && ok(e))
    const find = () => nearest(e => !swims(e)) || nearest(() => true)
    let e = find()
    while (!e && args.only === undefined && await explore(args, target, token)) e = find()
    if (!e && skip.size) throw ctx.fail(`could not get to any ${target} (${skip.size} tried)`, { reply: { msg: 'cant' } })
    if (!e) throw ctx.fail(`no ${target} within ${c.attackSearchRange} blocks, searched further ${args.exploreStep} times`, { reply: { msg: 'notFound', item: target } })
    await ctx.equipWeapon()
    bot.pathfinder.setGoal(new goals.GoalFollow(e, c.chaseDistance), true)
    // gave up on when it gets no closer and lands no hit for a while: then the next one (it used to follow it until the order timed out)
    let best = Infinity; let progressAt = Date.now(); let wetSince = 0; let walked = false; let waits = false
    while (true) {
      check(token)
      const id = e.id
      e = bot.entities[id]
      if (!e || !e.isValid) return
      const d = ctx.dist(e)
      if (d < best - 1) { best = d; progressAt = Date.now() }
      // An animal in the water comes out by itself: waits for it on dry ground, for a while
      if (swims(e) && (waits || d < c.wadeRange || bot.entity.isInWater) && Date.now() - (wetSince = wetSince || Date.now()) < c.wadeMs) {
        if (!waits) { waits = true; log('combat', `the ${target} is in the water, waiting for it to come out`); bot.pathfinder.setGoal(null) }
        await dryFirst(token); progressAt = Date.now(); await sleep(c.swingMs); continue
      }
      if (waits) { waits = false; best = Infinity; progressAt = Date.now(); bot.pathfinder.setGoal(new goals.GoalFollow(e, c.chaseDistance), true) }
      if (d < c.hitRange) { await ctx.hit(e); progressAt = Date.now() } // no sword sweep next to a player
      if (Date.now() - progressAt > c.chaseStuckSec * 1000 && !walked) { // following alone does not get it there (up a bank, through a gate): the way with all means
        walked = true; const p = e.position.floored()
        try { await smartGoto(new goals.GoalNear(p.x, p.y, p.z, 2), token) } catch (err) { check(token) }
        if (bot.entities[id]) bot.pathfinder.setGoal(new goals.GoalFollow(e, c.chaseDistance), true)
        progressAt = Date.now() - c.chaseStuckSec * 1000; continue
      }
      if (Date.now() - progressAt > c.chaseGiveUpSec * 1000) {
        skip.add(id); bot.pathfinder.setGoal(null)
        log('combat', `could not get to the ${target} at ${e.position.floored()} in ${c.chaseGiveUpSec}s, trying another`)
        return killOne(args, token)
      }
      await sleep(c.swingMs)
    }
  }

  // also what it killed in between while fighting back (a reflex pauses the task, which then starts again with the same args)
  function kills (args) { args.since = args.since || Date.now(); return Math.max(args.done || 0, ctx.tally.killed(args.target, args.since)) }

  return {
    tasks: {
      // in: { target, count } → out: that many killed. Mobs only, players are never attacked (rule 3).
      async attack (args, token) {
        if (S('combat').aquatic.test(args.target)) await ctx.requireSwim(token)
        for (args.done = kills(args); args.done < (args.count || 1); args.done = Math.max(args.done + 1, kills(args))) await killOne(args, token)
        return `${args.done} ${args.target} defeated or gone`
      },
      // in: { target, player, count: mobs | items: pieces of `item` } → out: all their drops are with the player
      async hunt (args, token) {
        const { target, player } = args
        const s = S('combat')
        const wanted = args.item || s.meat[target] // what is counted
        if (!wanted) throw new Error(`what does ${target} drop? give item=`)
        const all = [...(s.drops[target] || []), wanted].join('|') // what is picked up and handed over
        if (s.aquatic.test(target)) await ctx.requireSwim(token)
        const count = args.items ? Infinity : args.count || 1
        if (args.before === undefined) { args.before = ctx.countItem(wanted); args.had = ctx.carried(); args.done = 0 }
        await ctx.makeRoom(wanted, args, token)
        const got = () => ctx.countItem(wanted) - args.before
        const enough = () => args.items ? got() >= args.items : args.done >= count
        let note = ''
        args.done = kills(args)
        while (!args.parts && !enough()) {
          try { await killOne(args, token) } catch (e) {
            if (!args.done || !e.reply) throw e
            args.result = args.items ? { got: got(), total: args.items } : { got: args.done, total: count }
            note = `; no more ${target} found after ${args.done}`; break
          }
          args.done++
          await sleep(s.dropDelayMs)
          await tasks.collect({ item: all }, token)
          if (args.items && !(got() > 0) && args.done >= s.dryKills) break // it does not drop this
        }
        if (!args.parts) {
          args.parts = ctx.gained(args.had, all)
          if (!args.parts.length) throw ctx.fail(`${target} dropped no ${wanted}`, { reply: { msg: 'notFound', item: wanted.replace(/^\*_/, '') } })
        }
        return `${await tasks.give({ player, parts: args.parts }, token)}${note}`
      }
    }
  }
}

// A job inside a job (craft: dig the stone first). Its args stay in args.nested, so that a reflex in between does not make it start
// all over again, at the place that did not work before. run: (args of the job) → does it
async function nested (args, token, name, make, run) {
  const jobs = args.nested = args.nested || {}; const job = jobs[name] = jobs[name] || make()
  try { const r = await run(job); delete jobs[name]; return r } catch (e) { if (!token.cancelled) delete jobs[name]; throw e }
}

// ================================================================ food: gathering everything to eat, cooking it. Numbers: tuning.js food
function foodCommands (ctx, actions, tasks) {
  const { goals, sleep, check, log } = ctx
  const { B, S, smartGoto, explore, key } = actions
  const count = re => B().inventory.items().filter(i => re.test(i.name)).reduce((n, i) => n + i.count, 0)
  const edible = n => !!B().registry.foodsByName[n] && !S('food').neverEat.includes(n)
  const rawOf = item => Object.keys(S('food').cooked).find(r => S('food').cooked[r] === item) || item
  const isRaw = n => !!S('food').cooked[n] && !!B().registry.itemsByName[S('food').cooked[n]]

  // Does this animal belong to a player? It has a name, or it stands where it cannot walk out of and something built is around it
  const pens = new Map() // id → [answer, when]
  function owned (e) {
    if (e.metadata && e.metadata[2]) return true
    const old = pens.get(e.id); if (old && Date.now() - old[1] < 20000) return old[0]
    if (pens.size > 300) pens.clear()
    const built = S('food').penWalls; const at = p => B().blockAt(p)
    const open = b => !!b && b.boundingBox === 'empty'
    const start = e.position.floored(); const seen = new Set([key(start)]); const todo = [start]; let wall = false
    for (let i = 0; i < todo.length && todo.length < S('food').penCells; i++) {
      for (const [x, z] of Object.values(ctx.DIRS)) {
        const q = todo[i].offset(x, 0, z); const b = at(q)
        if (b && built.test(b.name) && !open(b)) { wall = true; continue }
        const to = [0, 1, -1, -2, -3].map(y => q.offset(0, y, 0)).find(p => open(at(p)) && !open(at(p.offset(0, -1, 0))) && (p.y >= q.y || open(b)))
        if (to && !seen.has(key(to)) && !(at(to.offset(0, -1, 0)) && /fence|_wall$/.test(at(to.offset(0, -1, 0)).name))) { seen.add(key(to)); todo.push(to) }
      }
    }
    const answer = wall && todo.length < S('food').penCells
    pens.set(e.id, [answer, Date.now()]); return answer
  }

  // Everything to eat that it sees around the player and itself → [{ kind, pos, e | b, mine: false when it belongs to somebody }], nearest first
  function sources (args) {
    const bot = B(); const f = S('food').gather; const c = S('combat'); const me = bot.entity.position
    const pl = bot.players[args.player] && bot.players[args.player].entity; if (pl) args.around = pl.position.clone()
    const by = (p, q, far) => p.distanceTo(q) <= far && (Math.abs(p.y - q.y) <= f.high || actions.stairs.skyAbove(p.floored().offset(0, 1, 0))) // not what is in the caves below
    const close = p => by(p, me, f.near) || (!!args.around && by(p, args.around, f.radius))
    const wanted = n => (!args.raw || n === args.raw) && (!args.meat || isRaw(n) || /^cooked_/.test(n))
    const out = []
    for (const e of Object.values(bot.entities)) {
      if (!e.position || e === bot.entity || args.skip.has(e.id) || !close(e.position)) continue
      const item = e.name === 'item' && e.getDroppedItem && e.getDroppedItem()
      if (item && edible(item.name) && wanted(item.name) && (args.again || !ctx.isWater(bot.blockAt(e.position)))) out.push({ kind: 'item', pos: e.position, e, free: true })
      else if (c.meat[e.name] && !c.aquatic.test(e.name) && !ctx.isBaby(e) && wanted(c.meat[e.name])) out.push({ kind: 'animal', pos: e.position, e, free: !owned(e) })
    }
    const plants = Object.entries(f.plants).filter(([n, p]) => bot.registry.blocksByName[n] && wanted(p.gives))
    if (plants.length) {
      for (const p of bot.findBlocks({ matching: plants.map(([n]) => bot.registry.blocksByName[n].id), maxDistance: f.radius, count: f.maxPlants })) {
        const b = bot.blockAt(p); if (!b || args.skip.has(key(p)) || !close(p)) continue
        const how = f.plants[b.name]; const state = b.getProperties()
        if (how.age !== undefined && !(Number(state.age) >= how.age)) continue
        if (how.berries && String(state.berries) !== 'true') continue
        const under = bot.blockAt(p.offset(0, -1, 0))
        out.push({ kind: how.pick ? 'pick' : 'dig', pos: p, b, free: !(under && under.name === 'farmland') && !ctx.isProtected(p) })
      }
    }
    const swims = s => s.kind === 'animal' && ctx.isWater(bot.blockAt(s.pos)) // last: by then it is mostly on land again
    return out.sort((a, b) => swims(a) - swims(b) || a.pos.distanceTo(me) - b.pos.distanceTo(me))
  }

  async function take (s, args, token) {
    const bot = B()
    if (s.kind === 'item') { if (!await actions.fetchDrop(s.e, token, 300, 700)) args.skip.add(s.e.id); return }
    if (s.kind === 'animal') {
      args.skip.add(s.e.id) // once is enough: dead, or out of reach
      try { if (!s.free) { const p = s.e.position.floored(); await smartGoto(new goals.GoalBlock(p.x, p.y, p.z), token) } } catch (e) { check(token) } // to where it stands: in through the gate, not only up to the fence
      try { await tasks.attack({ target: s.e.name, count: 1, only: s.e.id }, token) } catch (e) { check(token); log('food', `${s.e.name}: ${e.message}`); return }
      await sleep(S('combat').dropDelayMs)
      await tasks.collect({ item: (S('combat').drops[s.e.name] || ['*']).join('|') }, token)
      return
    }
    args.skip.add(key(s.pos))
    try {
      if (!await actions.walkOrGiveUp(new goals.GoalNear(s.pos.x, s.pos.y, s.pos.z, 2), () => s.pos, token, {})) return log('food', `no way to the ${s.b.name} at ${key(s.pos)}`)
      if (s.kind === 'pick') await bot.activateBlock(bot.blockAt(s.pos))
      else {
        await ctx.digSure(s.b, token)
        const seed = S('food').gather.plants[s.b.name].seed; await sleep(S('mining').dropSettleMs)
        if (seed && ctx.countItem(seed)) { try { await bot.equip(ctx.invItem(seed), 'hand'); await bot.placeBlock(bot.blockAt(s.pos.offset(0, -1, 0)), new ctx.Vec3(0, 1, 0)) } catch (e) { check(token) } } // planted again
      }
      await sleep(S('mining').dropSettleMs)
      await tasks.collect({ item: S('food').gather.plants[s.b.name].gives, radius: 4 }, token)
    } catch (e) { check(token); log('food', `${s.b.name} at ${key(s.pos)}: ${e.message}`) }
  }
  // until enough() or nothing is left. What belongs to a player only when there is nothing else, and only after their yes.
  // None at all: looks further, some blocks at a time. → whether it got something
  async function gather (args, enough, token) {
    args.skip = args.skip || new Set()
    while (!enough()) {
      check(token)
      const all = sources(args); const [next] = all.filter(s => s.free || args.theirs)
      if (next) { await ctx.makeRoom('*', args, token); await take(next, args, token); continue }
      if (!args.again && Object.values(B().entities).some(e => e.name === 'item' && e.getDroppedItem && edible((e.getDroppedItem() || {}).name) && ctx.isWater(B().blockAt(e.position)))) {
        args.again = true; await sleep(S('food').floatMs); continue // what fell into the water comes up and drifts to the edge
      }
      if (args.some() && !args.count) break // asked for a number: looks further for the rest
      if (all.length && args.theirs === undefined) { args.theirs = ctx.hasOrder() ? await ctx.ask('theirs', token) : false; continue }
      if (!await explore(args, 'food', token)) break
    }
    const f = S('food').gather; const left = Object.values(B().entities).filter(e => e.position && S('combat').meat[e.name] && !ctx.isBaby(e) && ctx.dist(e) <= f.radius)
    if (left.length) log('food', `left alone: ${left.slice(0, 5).map(e => `${e.name} at ${key(e.position.floored())} (${args.skip.has(e.id) ? 'tried' : owned(e) ? 'somebody\'s' : 'too far or too deep'})`).join(', ')}`)
    return args.some()
  }

  // ---------------------------------------------------------------- the furnace
  const HEAT = [[/^coal_block$/, 80], [/^(coal|charcoal)$/, 8], [/_planks$/, 1.5], [/_(log|wood)$/, 1.5]] // fuel → how many pieces of food it cooks
  const heatOf = n => (HEAT.find(([re]) => re.test(n)) || [0, 0])[1]
  // Jobs of one lane share a furnace, one after the other, and its fuel. One kind of fuel that is enough for all lanes → its name
  const lanesOf = jobs => [...new Set(jobs.map(j => j.lane))].map(n => jobs.filter(j => j.lane === n))
  const fuelOf = (lane, name) => Math.ceil(lane.reduce((n, j) => n + j.count, 0) / heatOf(name)) + (heatOf(name) < 8 ? lane.length - 1 : 0) // wood burns down while it changes the food
  const needs = (jobs, name) => lanesOf(jobs).reduce((n, lane) => n + fuelOf(lane, name), 0)
  const fuelFor = jobs => [...new Set(B().inventory.items().map(i => i.name))].filter(heatOf).sort((a, b) => /_(log|wood)$/.test(a) - /_(log|wood)$/.test(b) || heatOf(a) - heatOf(b)).find(n => ctx.countItem(n) >= needs(jobs, n))
  async function getFuel (args, jobs, token) {
    if (fuelFor(jobs)) return fuelFor(jobs)
    const planks = needs(jobs, 'oak_planks'); const logs = Math.ceil(planks / 4)
    const most = () => B().inventory.items().filter(i => /_log$/.test(i.name) && ctx.countItem(i.name) >= logs)[0]
    if (!most()) {
      log('food', `no fuel: getting ${logs} wood`)
      try { await nested(args, token, 'fuel', () => ({ block: 'wood', count: logs, looked: true }), job => tasks.mine(job, token)) } catch (e) {
        check(token); log('food', `no wood (${e.message}), trying coal`)
        await tasks.mine({ block: 'coal_ore', count: needs(jobs, 'coal'), looked: true, near: true }, token)
      }
    }
    if (!fuelFor(jobs) && most()) { const kind = most().name.replace(/_log$/, '_planks'); await tasks.craft({ item: kind, count: planks, near: true }, token) }
    const fuel = fuelFor(jobs)
    if (!fuel) throw ctx.fail('no fuel', { reply: { msg: 'need', item: 'coal or wood' } })
    return fuel
  }
  const opened = async (p, token, use) => {
    await smartGoto(new goals.GoalNear(p.x, p.y, p.z, 2), token)
    const w = await B().openFurnace(B().blockAt(p))
    try { return await use(w) } finally { w.close() }
  }
  // A furnace that nobody uses, nearby; none: its own, next to it. → position
  async function freeFurnace (args, token) {
    const bot = B(); const f = S('food').cook
    const ids = (args.jobs.every(j => isRaw(j.item)) ? ['smoker', 'furnace'] : ['furnace']).map(n => bot.registry.blocksByName[n]).filter(Boolean).map(b => b.id)
    const mine = args.placed.map(key)
    for (const p of bot.findBlocks({ matching: ids, maxDistance: f.search, count: 8 })) {
      if (Math.abs(p.y - bot.entity.position.y) > S('items').craftingTableHigh) continue
      if (mine.includes(key(p)) || Object.values(args.lit || {}).some(l => key(l.at) === key(p)) || args.busy.has(key(p))) continue
      try { if (await opened(p, token, w => !w.inputItem() && !w.fuelItem() && !w.outputItem())) return p } catch (e) { check(token); log('food', `furnace at ${key(p)}: ${e.message}`) }
      args.busy.add(key(p))
    }
    return null
  }
  const COOK_SEC = b => b && b.name === 'smoker' ? 5 : 10
  async function cookJobs (args, token) {
    const f = S('food').cook
    while (args.jobs.some(j => !j.done)) {
      check(token)
      const open = args.jobs.filter(j => !j.done); const lit = args.lit = args.lit || {} // lane → { at, fuel }: its furnace, with fuel for all of it
      const cold = () => open.filter(o => !lit[o.lane] && !o.done)
      for (const lane of lanesOf(open)) {
        if (lane.some(j => j.at)) continue
        const j = lane[0] // as many furnaces as there are; one more of its own while it has the stone for it
        const used = Object.values(lit).map(l => key(l.at))
        let p = lit[j.lane] ? lit[j.lane].at : args.placed.find(q => !used.includes(key(q))) || await freeFurnace(args, token)
        const own = !p && (!used.length || (args.placed.length < f.furnaces && (ctx.countItem('furnace') || count(/^(cobblestone|cobbled_deepslate|blackstone)$/) >= 8)))
        if (!p && !own) break
        if (own && !ctx.countItem('furnace')) await nested(args, token, 'furnace', () => ({ item: 'furnace', count: 1 }), job => tasks.craft(job, token)) // before the fuel: a table takes planks too
        if (!lit[j.lane]) args.fuel = await getFuel(args, cold(), token)
        if (own) { p = await actions.putDown('furnace', token); args.placed.push(p) }
        j.count = Math.min(j.count, ctx.countItem(j.item)); if (!j.count) { j.done = true; continue } // eaten meanwhile
        await opened(p, token, async w => {
          if (!lit[j.lane]) { const n = Math.min(ctx.countItem(args.fuel), fuelOf(lane, args.fuel)); lit[j.lane] = { at: p }; await w.putFuel(ctx.invItem(args.fuel).type, null, n) }
          await w.putInput(ctx.invItem(j.item).type, null, j.count)
        })
        j.at = p; j.ready = Date.now() + j.count * COOK_SEC(B().blockAt(p)) * f.secMs
        log('food', `cooking ${j.count} ${j.item} at ${key(p)}`)
      }
      const [j] = args.jobs.filter(o => o.at && !o.done).sort((a, b) => a.ready - b.ready); if (!j) continue
      while (Date.now() < j.ready) { check(token); await sleep(100) }
      const last = !args.jobs.some(o => o !== j && o.lane === j.lane && !o.done)
      const n = await opened(j.at, token, async w => {
        for (let t = 0; t < f.lateMs && (w.outputItem() || { count: 0 }).count < j.count; t += 200) { check(token); await sleep(200) }
        const n = (w.outputItem() || { count: 0 }).count
        for (const [has, get] of [['outputItem', 'takeOutput'], ['inputItem', 'takeInput'], ['fuelItem', 'takeFuel']]) if (w[has]() && (last || n < j.count || has !== 'fuelItem')) await w[get]()
        return n
      })
      if (last || n < j.count) delete lit[j.lane]
      if (n < j.count && j.tries++ < 2) { log('food', `the fire went out: ${n} of ${j.count} ${j.item} done, again`); j.count -= n; j.at = null } else j.done = true
    }
  }
  // in: args.parts → what is in which furnace stays in args.jobs, so a reflex in between loses nothing. Afterwards it carries it cooked
  async function cookAll (args, token) {
    const f = S('food').cook
    if (!args.jobs) {
      args.jobs = []; args.placed = []; args.busy = new Set()
      const total = args.parts.reduce((n, p) => n + p.count, 0); if (!total) return
      const lanes = Math.max(1, Math.min(f.furnaces, Math.floor(total / f.perFurnace))); const load = Array(lanes).fill(0); const size = Math.min(64, Math.ceil(total / lanes))
      for (const p of args.parts) {
        for (let left = p.count; left > 0; left -= size) { const count = Math.min(left, size); const lane = load.indexOf(Math.min(...load)); load[lane] += count; args.jobs.push({ item: p.item, count, lane, at: null, done: false, tries: 0 }) }
      }
    }
    try { await cookJobs(args, token) } finally { if (!token.cancelled) for (const p of args.placed.splice(0)) await actions.takeAlong('furnace', p, token) } // its own furnace comes along again
  }

  actions.smelt = cookAll // args: { parts: [{ item, count }] }, for ingots too

  const parts = (had, ok) => ctx.gained(had, '*').filter(p => ok(p.item))
  const sum = list => list.reduce((n, p) => n + p.count, 0)
  // what it gathers or cooks for somebody it does not eat itself, unless it starves
  ctx.spares = name => { const t = ctx.task(); return !!t && /^(food|cook)$/.test(t.name) && B().food > S('food').askFoodBelow && (isRaw(name) || Object.values(S('food').cooked).includes(name) || t.name === 'food') }

  return {
    tasks: {
      // in: { player, count, meat } → out: everything to eat around the player (or count pieces of it) is cooked and with the player
      async food (args, token) {
        args.had = args.had || ctx.carried(); const limit = args.count || Infinity
        const got = () => parts(args.had, edible)
        args.some = () => sum(got()) > 0
        if (!args.gathered) {
          if (!await gather(args, () => sum(got()) >= limit, token)) throw ctx.fail('nothing to eat found', { reply: { msg: 'notFound', item: args.meat ? 'meat' : 'food' } })
          args.gathered = true
        }
        for (args.cooks = args.cooks || 0; args.cooks < 3; args.cooks++) { // more than once: it failed, or it came by more meat meanwhile
          args.parts = args.parts || parts(args.had, isRaw); if (!args.parts.length) break
          try { await cookAll(args, token) } catch (e) { check(token); log('food', `cannot cook: ${e.message}`) } // in the end it hands it over raw, and check# says so
          args.jobs = null; args.lit = null; args.parts = null
        }
        args.hand = args.hand || got()
        return tasks.give({ player: args.player, parts: args.hand }, token)
      },
      // in: { item: raw or cooked | all, count, player } → out: cooked, and with the player. What is missing it hunts first
      async cook (args, token) {
        const all = !args.item || args.item === 'all'; const raw = all ? null : rawOf(args.item)
        if (!all && !isRaw(raw)) throw ctx.fail(`${args.item} cannot be cooked`, { reply: { msg: 'cant' } })
        const done = all ? null : S('food').cooked[raw]
        const cookedNow = () => done && args.before ? Math.max(0, ctx.countItem(done) - args.before[done]) : 0
        if (!args.parts) {
          const carried = ctx.carried(); args.raw = raw; args.meat = all
          args.ready = args.ready ?? (args.count && !all ? Math.min(args.count, carried[done] || 0) : 0) // it has some already
          const have = () => all ? Object.entries(ctx.carried()).filter(([n]) => isRaw(n)).reduce((s, [, c]) => s + c, 0) : ctx.countItem(raw)
          args.before = args.before || Object.fromEntries(Object.values(S('food').cooked).map(n => [n, ctx.countItem(n)]))
          const want = args.count ? args.count - args.ready - cookedNow() : 1
          args.some = () => have() > 0
          if (have() < want && !await gather(args, () => have() >= want, token) && !cookedNow()) throw ctx.fail('no meat found', { reply: { msg: 'notFound', item: raw || 'meat' } })
          let left = args.count ? want : Infinity
          args.parts = Object.entries(ctx.carried()).filter(([n]) => all ? isRaw(n) : n === raw).map(([item, c]) => { const k = Math.min(c, left); left -= k; return { item, count: k } }).filter(p => p.count)
        }
        await cookAll(args, token)
        // fewer than asked (fell into the water, eaten): hunts for the rest
        if (!args.hand && args.count && !all && args.ready + cookedNow() < args.count && (args.rounds = (args.rounds || 0) + 1) <= S('food').cook.rounds) {
          log('food', `${args.ready + cookedNow()} of ${args.count} ${done}, getting the rest`); args.parts = null; args.jobs = null; args.lit = null; return tasks.cook(args, token)
        }
        if (!args.hand) {
          args.hand = Object.entries(ctx.carried()).map(([item, n]) => ({ item, count: n - (args.before[item] ?? Infinity) + (item === done ? args.ready : 0) })).filter(p => p.count > 0)
          args.result = args.count ? { got: sum(args.hand), total: args.count } : undefined
        }
        if (!args.hand.length) throw new Error('nothing got cooked')
        return args.player ? tasks.give({ player: args.player, parts: args.hand }, token) : `cooked ${args.hand.map(p => `${p.count} ${p.item}`).join(', ')}`
      }
    }
  }
}

// ================================================================ items
function itemCommands (ctx, actions, tasks) {
  const { goals, sleep, check, memory } = ctx
  const { B, S, smartGoto, resolveTarget, reachPlayer, fetchDrop, isBase, baseOf, goToBase, key } = actions

  // an empty slot in the chest, or a stack of the same item with space left
  function roomFor (c, i) {
    if (!c.slots || c.inventoryStart === undefined) return true // unknown: just try
    const slots = c.slots.slice(0, c.inventoryStart)
    return slots.some(s => !s) || slots.some(s => s && s.type === i.type && s.count < (s.stackSize || 64))
  }
  // containers around the bot, nearest first
  function containersNear () {
    const bot = B(); const it = S('items')
    const ids = Object.values(bot.registry.blocksByName).filter(x => it.containers.test(x.name)).map(x => x.id)
    return bot.findBlocks({ matching: ids, maxDistance: it.freeChestSearch, count: it.maxChests }).map(p => bot.blockAt(p)).filter(Boolean) // opening a player's chest is fine, also in a protected build
  }
  function chestAt (args) {
    const bot = B()
    const { pos } = resolveTarget(args)
    const b = bot.blockAt(pos)
    if (b && /chest|barrel|shulker_box/.test(b.name)) return b
    const it = S('items')
    const near = bot.findBlock({ point: pos, matching: Object.values(bot.registry.blocksByName).filter(x => it.containers.test(x.name)).map(x => x.id), maxDistance: it.containerSearch })
    if (!near) throw new Error('no chest or barrel there')
    return near
  }
  // Items fly where the bot looks. The server only learns that a moment after looking, so wait before dropping.
  // in: how far away and how far below the eyes it should land → out: the pitch, flattest first (an item leaves the hand 0.3 below the
  // eyes with 0.3 blocks a tick, 0.1 of it up, falls by 0.04 and keeps 98 %)
  function throwPitch (far, below) {
    let best = 0; let off = Infinity
    for (let pitch = -0.6; pitch <= 1; pitch += 0.05) {
      let x = 0; let y = -0.3; let vx = 0.3 * Math.cos(pitch); let vy = 0.3 * Math.sin(pitch) + 0.1
      for (let t = 0; t < 60 && (vy > 0 || y > -below); t++) { vy -= 0.04; x += vx; y += vy; vx *= 0.98; vy *= 0.98 }
      if (Math.abs(x - far) < off - 0.05) { off = Math.abs(x - far); best = pitch }
    }
    return best
  }
  async function aimAtFace (e) {
    const d = Math.hypot(e.position.x - B().entity.position.x, e.position.z - B().entity.position.z)
    if (e.vehicle) { // sits lower than a player stands: at the face it lands in front of the boat and drifts away. Onto the boat
      const eyes = B().entity.position.y + 1.62; const top = e.vehicle.position.y + 0.56
      await B().lookAt(e.position.offset(0, eyes + Math.tan(throwPitch(d, eyes - top)) * d - e.position.y, 0), true)
      return sleep(S('items').handover.aimMs)
    }
    const face = d >= S('items').handover.throwDistance - 1 // too close: thrown at the face it would fly past them, so at the feet
    await B().lookAt(e.position.offset(0, face ? e.height * 0.9 : 0, 0), true)
    await sleep(S('items').handover.aimMs)
  }
  // target: the player to throw them to, without: where it looks now
  async function tossItems (item, count, target) {
    const bot = B()
    ctx.invItem(item)
    let left = Math.min(count || Infinity, ctx.countItem(item))
    const want = left
    ctx.markOwn(new Set(Object.values(bot.entities).map(e => e.id))).catch(() => {})
    while (left > 0) {
      const stack = bot.inventory.items().find(i => i.name === item)
      if (!stack) break
      if (target && target.isValid !== false) await aimAtFace(target) // for every stack: they may have moved
      const n = Math.min(stack.count, left)
      if (n === stack.count) await bot.tossStack(stack); else await bot.toss(stack.type, null, n)
      left -= n
      await sleep(100)
    }
    return want - left
  }

  // ---------------------------------------------------------------- crafting
  const runs = (recipe, count) => Math.ceil(count / (recipe.result.count || 1)) // count = items wanted; one recipe run makes result.count
  const isLog = name => S('items').craft.gather.test(name)
  // in: item name, how many, have (name → count, is used up) → out: { steps: [{ name, recipe, runs }], lacks: { name: n } }
  // Parts it can make itself (tuning.js craft.parts: planks, sticks ...) become steps before it. The cheapest recipe wins:
  // nothing missing, else only logs, which it can get.
  function planCraft (name, count, have, above = []) {
    const bot = B()
    let best = null
    for (const recipe of ctx.memo(`recipes ${name}`, () => bot.recipesAll(bot.registry.itemsByName[name].id, null, true))) {
      const left = { ...have }; const steps = []; const lacks = {}
      for (const d of recipe.delta) {
        if (d.count >= 0) continue
        const part = bot.registry.items[d.id].name
        let need = -d.count * runs(recipe, count)
        const use = Math.min(need, left[part] || 0)
        left[part] = (left[part] || 0) - use; need -= use
        if (!need) continue
        const sub = S('items').craft.parts.test(part) && part !== name && !above.includes(part) && planCraft(part, need, left, [...above, name])
        if (!sub) { lacks[part] = (lacks[part] || 0) + need; continue }
        steps.push(...sub.steps)
        for (const [k, n] of Object.entries(sub.lacks)) lacks[k] = (lacks[k] || 0) + n
        Object.assign(left, sub.left); left[part] -= need
      }
      const n = runs(recipe, count)
      steps.push({ name, recipe, runs: n })
      left[name] = (left[name] || 0) + n * (recipe.result.count || 1)
      const cost = Object.entries(lacks).reduce((sum, [k, c]) => sum + c * (isLog(k) ? 1 : S('items').craft.common.test(k) ? 90 : 100), 0) + steps.length / 1000
      if (!best || cost < best.cost) best = { steps, lacks, left, cost }
    }
    return best
  }
  // one it can get to: seen through the rock, a table may stand in a mine deep below
  const badTables = new Map() // position → when there was no way to it
  const tableNear = () => {
    const s = S('items'); const bot = B(); const y = bot.entity.position.y
    const p = bot.findBlocks({ matching: ctx.blockId('crafting_table'), maxDistance: s.craftingTableSearch, count: 20 }).find(q => Math.abs(q.y - y) <= s.craftingTableHigh && !(Date.now() - badTables.get(key(q)) < s.badTableMin * 60000))
    return p ? bot.blockAt(p) : null
  }
  // the whole job, with a crafting table when one is needed and none is near: it carries one or makes one
  function planAll (item, count) {
    const plan = planCraft(item, count, ctx.carried())
    if (!plan) throw new Error(`${item} cannot be crafted`)
    const byHand = plan.steps.filter(s => !s.recipe.requiresTable); const atTable = plan.steps.filter(s => s.recipe.requiresTable)
    const lacks = { ...plan.lacks }
    if (atTable.length && !tableNear() && !ctx.countItem('crafting_table')) {
      const t = planCraft('crafting_table', 1, plan.left)
      byHand.push(...t.steps)
      for (const [k, n] of Object.entries(t.lacks)) lacks[k] = (lacks[k] || 0) + n
    }
    return { byHand, atTable, lacks }
  }
  // one run at a time: on a busy server a run can leave its ingredients in the 2x2 grid with nothing made. Closing
  // the inventory gives them back (a table's window is closed by mineflayer itself); then that run is done again
  async function craftStep ({ name, recipe, runs: todo }, table, args, keep, token) {
    const bot = B()
    // with no slot left for it the engine throws what was made on the ground; a stack the craft uses up leaves its slot
    const leaves = () => recipe.delta.some(d => d.count < 0 && bot.inventory.items().some(i => i.type === d.id && i.count <= -d.count))
    let tries = S('items').craftRetries
    while (todo > 0) {
      check(token)
      if (!leaves()) await ctx.makeRoom(name, args, token, { keep, slots: 2 }) // one more: some of what it dropped may come back
      const before = ctx.countItem(name)
      try { await bot.craft(recipe, 1, table) } catch (e) { check(token); ctx.log('task', `crafting ${name}: ${String(e.message).split('\n')[0]}`); if (bot.currentWindow) bot.closeWindow(bot.currentWindow); await bot.resync().catch(() => {}) } // the server did not answer: counted below, then again
      if (!table) bot.closeWindow(bot.inventory)
      await sleep(S('items').craftSettleMs)
      if (ctx.countItem(name) > before) { todo--; continue }
      if (--tries < 0) throw new Error(`crafted only part: have ${ctx.countItem(name)} ${name}`)
      ctx.log('task', `a craft of ${name} made nothing, again`)
    }
  }
  // digs the ore that is missing and melts it, in a furnace it finds or makes. In: 'iron_ingot', how many are missing
  async function getIngots (args, name, count, token) {
    const ore = S('items').craft.smelt[name]; const raw = ctx.itemOf(ore)
    const short = count - ctx.countItem(raw)
    if (short > 0) await nested(args, token, ore, () => ({ block: ore, count: short, looked: true, near: args.near }), job => tasks.mine(job, token))
    await nested(args, token, `melt ${ore}`, () => ({ parts: [{ item: raw, count: Math.min(count, ctx.countItem(raw)) }] }), job => actions.smelt(job, token))
  }
  // puts the table it carries on free ground next to it → its position
  const placeTable = token => putDown('crafting_table', token)
  async function putDown (item, token) {
    const bot = B(); const feet = bot.entity.position.floored()
    const free = p => { const b = bot.blockAt(p); return !!b && b.boundingBox === 'empty' && !ctx.isWater(b) && !/lava|fire/.test(b.name) }
    const spots = []
    for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) for (const dy of [0, 1, -1]) if (dx || dz) spots.push(feet.offset(dx, dy, dz))
    spots.sort((a, b) => a.distanceTo(feet) - b.distanceTo(feet))
    // no dry spot (a small shore, a tree in a pond): into the water, against the ground it stands on
    const solid = p => (bot.blockAt(p) || {}).boundingBox === 'block'
    const wet = p => ctx.isWater(bot.blockAt(p)) && [[0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]].some(o => solid(p.offset(...o)))
    for (const p of [...spots.filter(p => free(p) && solid(p.offset(0, -1, 0))), ...spots.filter(wet)]) {
      if (memory.zoneAt(p, 0)) continue
      try { await tasks.place({ item, x: p.x, y: p.y, z: p.z }, token); return p } catch (e) { check(token); ctx.log('items', `no ${item} at ${key(p)}: ${e.message}`) }
    }
    throw new Error(`no free spot for the ${item}`)
  }
  // takes its own table along again
  const takeTable = (p, token) => takeAlong('crafting_table', p, token)
  async function takeAlong (item, p, token) {
    const b = B().blockAt(p)
    if (!b || b.name !== item) return
    if (b.harvestTools && !B().inventory.items().some(i => b.harvestTools[i.type])) return ctx.log('items', `left the ${item} at ${key(p)}: no tool for it`)
    try {
      await ctx.digSure(b, token)
      await sleep(S('mining').dropSettleMs)
      await tasks.collect({ item, radius: 5 }, token)
    } catch (e) { check(token); ctx.log('items', `left the ${item} at ${key(p)}: ${e.message}`) }
  }
  // ---------------------------------------------------------------- handing over, checked
  // Other players' inventories are not visible, but the server announces every pickup (who, which item).
  const onGround = st => [...st.ids].map(id => B().entities[id]).filter(Boolean)
  // how many of the dropped items the player does not have: still on the ground, or back with the bot
  function missing (st, item) {
    const ground = onGround(st).reduce((n, e) => n + ((e.getDroppedItem() || {}).count || 1), 0)
    return ground + Math.max(0, ctx.countItem(item) - st.base)
  }
  // drop `count`, then wait until the player has them all or `waitMs` is over; sets st.left
  async function handOver (st, playerEntity, item, count, waitMs, token) {
    const bot = B()
    const before = new Set(Object.keys(bot.entities))
    let taker = null
    const track = () => {
      for (const e of Object.values(bot.entities)) {
        if (before.has(String(e.id)) || e.name !== 'item' || e.position.distanceTo(bot.entity.position) > S('items').handover.trackRadius) continue
        const d = e.getDroppedItem()
        if (d && d.name === item) st.ids.add(e.id)
      }
    }
    const onCollect = (who, what) => { track(); if (who && what && st.ids.has(what.id)) taker = who }
    ctx.invItem(item)
    const have = ctx.countItem(item)
    const n = Math.min(count || Infinity, have)
    if (!st.tries) st.total = n
    st.ids.clear(); st.base = have - n; st.left = n; st.tries++
    st.at = ctx.pos()
    memory.removeDrop(st.drop)
    st.drop = memory.addDrop({ item, count: n, player: playerEntity.username, pos: st.at.split(',').map(Number), at: new Date().toISOString() })
    bot.on('playerCollect', onCollect)
    try {
      await tossItems(item, n, playerEntity)
      // right beside the player (a narrow hole): it steps back, else it picks up its own throw before they do
      if (ctx.dist(playerEntity) < 2) {
        const p = playerEntity.position
        await bot.pathfinder.goto(new goals.GoalInvert(new goals.GoalNear(p.x, p.y, p.z, 2))).catch(() => {})
      }
      const start = Date.now(); const floats = () => onGround(st).some(e => ctx.isWater(bot.blockAt(e.position))) // it sinks, then comes up again beside a boat
      while (Date.now() - start < waitMs || (Date.now() - start < S('items').handover.floatMs && floats())) {
        await sleep(100)
        check(token)
        track()
        const ground = onGround(st)[0]
        if (ground) { const p = ground.position.floored(); st.at = `${p.x},${p.y},${p.z}` }
        st.left = missing(st, item)
        if (!st.left && taker && taker.id === playerEntity.id) return
      }
    } finally {
      track()
      const ground = onGround(st) // the memory keeps what is still lying there
      memory.removeDrop(st.drop)
      if (ground.length) st.drop = memory.addDrop({ ...st.drop, count: ground.reduce((n, e) => n + ((e.getDroppedItem() || {}).count || 1), 0), pos: st.at.split(',').map(Number) })
      bot.removeListener('playerCollect', onCollect)
    }
    if (!st.left && !(taker && taker.id === playerEntity.id)) {
      throw new Error(`${item} is gone from ${st.at}, but not to that player${taker ? ` (${ctx.label(taker)} took it)` : ''}`)
    }
  }
  async function takeBack (st, token) {
    for (const e of onGround(st)) {
      check(token)
      if (ctx.isWater(B().blockAt(e.position)) && !ctx.swimAllowed()) continue // not into the water after it
      await B().pathfinder.goto(new goals.GoalNear(e.position.x, e.position.y, e.position.z, 0)).catch(() => {})
      await sleep(300)
    }
  }

  // in: { player, item, count } → out: "gave N item" once the player picked them up. Not picked up: take the
  // items back and drop them again (tuning.js items.handover), then tell the player where they are.
  // Progress is kept in args.state: a reflex restarts the task with the same args, and nothing is given twice.
  async function giveOne (args, token) {
    const { player, item, count } = args
    const h = S('items').handover
    const st = args.state || (args.state = { total: 0, left: 0, tries: 0, ids: new Set(), base: 0, at: '' })
    if (st.tries) st.left = missing(st, item) // resumed after a reflex
    while (!st.tries || (st.left > 0 && st.tries < h.waitsMs.length)) {
      let e
      try {
        if (st.tries) {
          await takeBack(st, token)
          st.left = missing(st, item)
          if (!st.left) break
          if (ctx.countItem(item) <= st.base) { // out of its reach: the player may still get it
            for (const end = Date.now() + h.waitsMs[st.tries]; Date.now() < end && onGround(st).length; await sleep(200)) check(token)
            st.tries++; st.left = missing(st, item); continue
          }
        }
        e = await reachPlayer(player, S('movement').giveRange, token, st.reach = st.reach || {}, true)
      } catch (err) { // cannot get there again: tell the player where the items lie
        if (token.cancelled || !onGround(st).length) throw err
        break
      }
      check(token)
      await handOver(st, e, item, st.tries ? st.left : count, h.waitsMs[st.tries], token)
    }
    if (!st.left) return `gave ${st.total} ${item}`
    ctx.say(ctx.template('notReceived', { coordinates: st.at }))
    throw ctx.fail(`gave ${st.total - st.left} ${item}; ${player} did not pick up ${st.left}, left at ${st.at}`, { told: true })
  }

  Object.assign(actions, { putDown, takeAlong, lacksFor: item => Object.entries(planAll(item, 1).lacks) }) // used by foodCommands and blockCommands
  return {
    tasks: {
      // in: { player, item (a pattern like '*_log' may be several kinds), count } or { player, parts: [{ item, count }] }
      async give (args, token) {
        const { player, item, count } = args
        if (!args.parts) {
          let left = count || Infinity; const want = ctx.fits(item)
          args.parts = Object.entries(ctx.carried()).filter(([n]) => want(n)).sort((a, b) => b[1] - a[1]).map(([n, have]) => { const k = Math.min(left, have); left -= k; return { item: n, count: k } }).filter(p => p.count > 0)
          if (!args.parts.length) throw new Error(`no ${item} in inventory`)
        }
        const said = []
        for (const p of args.parts) { p.args = p.args || { player, item: p.item, count: p.count }; said.push(await giveOne(p.args, token)) } // kept: a reflex does not give twice
        return said.join(', ')
      },
      // pick up dropped items lying around
      // with player=: they get all of it
      async collect (args, token) {
        const { item, player, radius = S('items').collectRadius } = args
        const bot = B(); const wanted = ctx.fits(item || '*')
        if (!args.had) { // what it picked up by itself right before the order belongs to what lay around
          args.had = ctx.carried(); const since = Date.now() - S('items').justNowSec * 1000
          if (player) for (const i of Object.keys(args.had)) args.had[i] = Math.max(0, args.had[i] - ctx.tally.handed(bot.username, n => n === i, since))
        }
        const from = args.from = args.from || bot.entity.position.clone() // around where it started, it does not wander off
        let n = 0
        const skipped = new Set()
        for (let i = 0; i < S('items').collectMax; i++) {
          check(token)
          const drop = bot.nearestEntity(e => e.name === 'item' && !skipped.has(e) && e.position.distanceTo(from) <= radius &&
            (!item || (e.getDroppedItem && e.getDroppedItem() && wanted(e.getDroppedItem().name))))
          if (!drop) break
          if (await fetchDrop(drop, token, 300, 700)) n++; else skipped.add(drop)
        }
        const text = `collected ${n} drops${skipped.size ? `, ${skipped.size} out of reach` : ''}`
        if (!player) return text
        args.parts = args.parts || ctx.gained(args.had, item || '*')
        if (!args.parts.length) throw ctx.fail(`${text}: nothing to pick up`, { reply: { msg: 'notFound', item: item || 'anything' } })
        return `${text}, ${await tasks.give({ player, parts: args.parts }, token)}`
      },
      // Makes the parts too (planks, sticks, a table) and gets the logs for them, without a word in the chat. Anything else
      // missing: an error for the agent, who gets it; the player hears it only for a valuable item (craft.confirm), which
      // also needs their yes first. Goes on where it was after a reflex: args.want = how many it has in the end.
      async craft (args, token) {
        const { item, count = 1 } = args
        const s = S('items').craft
        if (!B().registry.itemsByName[item]) throw new Error(`unknown item ${item}`)
        const valuable = s.confirm.test(item) && !args.tool // a tool it needs for its work: made without a word
        if (valuable) await ctx.requireConfirm(token)
        if (args.want === undefined) args.want = ctx.countItem(item) + count
        const missing = () => args.want - ctx.countItem(item)
        for (let round = 0; missing() > 0; round++) {
          check(token)
          const plan = planAll(item, missing())
          const lacks = Object.entries(plan.lacks)
          const digs = ([k, n]) => { const step = !isLog(k) && !valuable && ctx.commands.obtain(k, n, '', { registry: B().registry, artificial: S('protection').artificial, drops: S('mining').drops }); return step && step.cmd === 'bring' ? step.args : null }
          const other = lacks.filter(l => !isLog(l[0]) && !digs(l) && (valuable || !s.smelt[l[0]]))
          lacks.sort((a, b) => isLog(b[0]) - isLog(a[0])) // the wood first: it grows only up there
          if (other.length || (lacks.length && round >= s.gatherRounds)) {
            const text = (other.length ? other : lacks).map(([k, n]) => `${n} ${k}`).join(', ')
            if (valuable) throw ctx.fail(`missing ${text}`, { reply: { msg: 'need', item: text } })
            throw new Error(`missing ${text} (the player was not told): get it, then craft again`)
          }
          if (lacks.length) { // logs: of its own kind for an oak door, else the nearest
            const [name] = lacks[0]; const dig = digs(lacks[0])
            if (s.smelt[name]) { await getIngots(args, name, lacks[0][1], token); continue }
            if (dig) { await nested(args, token, dig.block, () => ({ block: dig.block, count: dig.count, looked: true, near: args.near }), job => tasks.mine(job, token)); continue }
            const own = item.startsWith(name.replace(/_log$/, '_'))
            await nested(args, token, 'wood', () => ({ block: own ? name : 'wood', count: lacks.filter(([k]) => isLog(k)).reduce((n, [, c]) => n + c, 0), looked: true, near: args.near }), job => tasks.mine(job, token))
            continue
          }
          const keep = [...plan.byHand, ...plan.atTable].flatMap(s => s.recipe.delta.filter(d => d.count < 0).map(d => B().registry.items[d.id].name))
          for (const step of plan.byHand) await craftStep(step, null, args, keep, token)
          if (!plan.atTable.length) continue
          let table = tableNear()
          if (!table) { args.table = await placeTable(token); table = B().blockAt(args.table) }
          try { await smartGoto(new goals.GoalNear(table.position.x, table.position.y, table.position.z, 2), token) } catch (e) {
            check(token); if (args.table || badTables.size > 200) throw e
            ctx.log('items', `no way to the crafting table at ${key(table.position)}, not that one`); badTables.set(key(table.position), Date.now()); round--; continue // the next one, or its own
          }
          for (const step of plan.atTable) await craftStep(step, table, args, keep, token)
        }
        if (args.table) await takeTable(args.table, token)
        return `crafted ${item}; have ${ctx.countItem(item)}`
      },
      // Iron armor, iron tools and a shield for itself: digs all the iron that is missing at one time, melts it, makes one after the other.
      // What it has of iron or better is not made again. before: part of a large order, which goes on also without it.
      async arm (args, token) {
        const { kit, kitWood } = S('equipment'); const bot = B()
        const missing = () => ctx.unarmed(); const iron = () => missing().reduce((n, i) => n + kit[i], 0)
        try {
          if (iron() > ctx.countItem('iron_ingot')) {
            const logs = Math.ceil(kitWood - ctx.countItem('*_log') - ctx.countItem('*_planks') / 4)
            if (logs > 0 && !args.wood) await nested(args, token, 'wood for the kit', () => ({ block: 'wood', count: logs, looked: true }), job => tasks.mine(job, token))
            args.wood = true
            await getIngots(args, 'iron_ingot', iron() - ctx.countItem('iron_ingot'), token)
          }
          for (const item of missing()) {
            check(token)
            if (!ctx.countItem(item)) await nested(args, token, `kit ${item}`, () => ({ item, count: 1, tool: true }), job => tasks.craft(job, token))
            await ctx.wearBest(true)
          }
        } catch (e) {
          check(token); if (!args.before) throw e
          ctx.log('items', `goes on without ${missing().join(', ')}: ${e.message}`)
        }
        await ctx.wearBest(true)
        return `armed${missing().length ? `, but for ${missing().join(', ')}` : ''}`
      },
      // a chest named (place=, x y z, near player=) → that one. place=base → the player's base (asked if not known). No
      // chest named → the nearest one with room. A full chest is left for the next one, and remembered as full for a while.
      async deposit ({ item = 'all', count, ...where }, token) {
        const bot = B(); const it = S('items')
        const items = () => bot.inventory.items().filter(i => item === 'all' ? !it.keepOnDeposit.test(i.name) && !(it.keepFoodOnDeposit && bot.registry.foodsByName[i.name]) : i.name === item)
        if (!items().length) throw new Error(`no ${item} to deposit`)
        let base = null; let chests
        const owner = where.player || ctx.orderPlayer()
        if (isBase(where.place)) {
          base = await baseOf(owner, token)
          await goToBase(base, token)
          chests = containersNear()
        } else if (where.place || where.x !== undefined || where.player) {
          chests = [chestAt(where)]
        } else {
          chests = containersNear()
          if (!chests.length && owner && memory.bases[owner]) { base = memory.bases[owner]; await goToBase(base, token); chests = containersNear() } // none here: the player's base
        }
        if (!chests.length) throw ctx.fail(`no chest or barrel within ${it.freeChestSearch} blocks`, { reply: { msg: 'notFound', item: 'chest' } })
        const fullUntil = k => base && base.full && base.full[k] > Date.now() - it.fullForgetMin * 60000
        chests.sort((a, b) => fullUntil(key(a.position)) - fullUntil(key(b.position))) // known full ones last
        const total = count || Infinity
        let n = 0; let tried = 0
        for (const chest of chests) {
          if (n >= total || !items().length) break
          check(token)
          try { await smartGoto(new goals.GoalNear(chest.position.x, chest.position.y, chest.position.z, 2), token) } catch (e) {
            if (token.cancelled) throw e
            ctx.log('items', `could not get to the chest at ${key(chest.position)}: ${e.message}`); continue
          }
          tried++
          const c = await bot.openContainer(chest)
          memory.addStation('chest', chest.position)
          let full = false
          try {
            for (const i of items()) {
              const k = Math.min(total - n, i.count); if (k <= 0) break
              if (!roomFor(c, i)) { full = true; break } // checked first: a failed deposit leaves the stack on the cursor
              try { await c.deposit(i.type, null, k); n += k; ctx.tally.onStore(i.name, k) } catch (e) { if (!/full/i.test(e.message)) throw e; full = true; break }
            }
          } finally { c.close() }
          // what a failed deposit left on the cursor comes back to the inventory once the chest is closed
          for (let w = 0; full && w < 10 && !items().length; w++) await sleep(100)
          if (full) {
            ctx.log('items', `chest at ${key(chest.position)} is full, trying the next one`)
            if (base) { base.full = base.full || {}; base.full[key(chest.position)] = Date.now(); memory.save() }
          } else if (base && base.full) delete base.full[key(chest.position)]
        }
        if (!n) throw ctx.fail(tried ? `all ${tried} chests are full` : 'could not get to any chest', { reply: { msg: 'cant' } })
        const left = items().length && count === undefined ? '; no room for the rest' : count !== undefined && n < count ? `; no room for ${count - n}` : ''
        return `deposited ${n} ${item}${left}`
      },
      // a chest named → that one; else every chest around, the ones it knows too, until it has them all
      async withdraw (args, token) {
        const { item, count = 1, result, ...where } = args
        const bot = B(); const it = S('items')
        if (!bot.registry.itemsByName[item]) throw new Error(`unknown item ${item}`)
        const named = where.place || where.x !== undefined || where.player
        if (isBase(where.place)) await goToBase(await baseOf(where.player || ctx.orderPlayer(), token), token)
        const known = (memory.stations.chest || []).map(p => new ctx.Vec3(...p)).filter(p => p.distanceTo(bot.entity.position) < it.knownChestRange)
        const spots = named && !isBase(where.place) ? [chestAt(where).position] : [...new Map([...containersNear().map(b => b.position), ...known].map(p => [key(p), p])).values()]
        let n = 0; let opened = 0
        for (const p of spots) {
          check(token)
          try { await smartGoto(new goals.GoalNear(p.x, p.y, p.z, 2), token) } catch (e) { check(token); ctx.log('items', `could not get to the chest at ${key(p)}: ${e.message}`); continue }
          const chest = bot.blockAt(p)
          if (!chest || !it.containers.test(chest.name)) { memory.forgetStation('chest', p); continue }
          const c = await bot.openContainer(chest); opened++
          memory.addStation('chest', p)
          try {
            const id = bot.registry.itemsByName[item].id
            const have = c.containerItems().filter(i => i.type === id).reduce((s, i) => s + i.count, 0)
            const k = Math.min(count - n, have)
            if (k > 0) { await c.withdraw(id, null, k); n += k }
          } finally { c.close() }
          if (n >= count) break
        }
        if (!n) throw ctx.fail(`no ${item} in ${opened} chests`, { reply: { msg: 'notFound', item: opened || !spots.length ? item : 'a chest' } })
        if (n < count) args.result = { got: n, total: count }
        await sleep(200)
        return `took ${n} of ${count} ${item}`
      }
    },
    instant: {
      inventory: () => ctx.invText(),
      drops: () => memory.dropped.map(d => `${d.count} ${d.item} at ${d.pos.join(',')}${d.player ? ` for ${d.player}` : ''}, ${Math.round((Date.now() - new Date(d.at)) / 60000)} min ago`).join('\n') || 'no drops',
      drop: async ({ item, count }) => {
        const note = (name, n) => memory.addDrop({ item: name, count: n, pos: ctx.pos().split(',').map(Number), at: new Date().toISOString() })
        if (item === 'all') { for (const i of B().inventory.items()) { ctx.markOwn(new Set(Object.values(B().entities).map(e => e.id))).catch(() => {}); await B().tossStack(i); note(i.name, i.count) } return 'dropped all' }
        const n = await tossItems(item, count)
        note(item, n)
        return `dropped ${n} ${item}`
      }
    }
  }
}

// ================================================================ equipment and idle: one line each
function smallCommands (ctx, { B }) {
  return {
    instant: {
      equip: async ({ item, dest = 'hand' }) => { await B().equip(ctx.invItem(item), dest); return `equipped ${item}` }, // the best armor is worn by itself (reflexes.js)
      idle: ({ on = true }) => `idle ${ctx.setIdle(on === true || on === 'on') ? 'on' : 'off'}`,
      nearby: ({ radius }) => ctx.nearbyText(radius)
    }
  }
}

// ================================================================ sleeping. Numbers: tuning.js sleep
function sleepCommands (ctx, actions, tasks) {
  const { goals, sleep, check, log } = ctx
  const { B, S, smartGoto, key } = actions
  const no = (why, msg, item) => ctx.fail(why, { reply: { msg, item } })
  const prop = (b, name) => String((b.getProperties() || {})[name])
  const canSleep = () => { const t = B().time.timeOfDay; const [from, to] = S('sleep').night; return (t >= from && t <= to) || (B().isRaining && B().thunderState > 0) }
  const other = b => { const [x, z] = ctx.DIRS[prop(b, 'facing')] || [0, 0]; const d = prop(b, 'part') === 'head' ? -1 : 1; return b.position.offset(x * d, 0, z * d) } // the other half
  // every bed it can see, once, nearest first → [{ p, taken }]
  function beds () {
    const bot = B(); const ids = Object.values(bot.registry.blocksByName).filter(b => /_bed$/.test(b.name)).map(b => b.id)
    return bot.findBlocks({ matching: ids, maxDistance: S('sleep').radius, count: 200 }).map(p => bot.blockAt(p)).filter(b => b && prop(b, 'part') !== 'head')
      .map(b => ({ p: b.position, taken: prop(b, 'occupied') === 'true' })).sort((a, b) => a.p.distanceTo(bot.entity.position) - b.p.distanceTo(bot.entity.position))
  }
  // Right beside it, in the same room: a bed can be clicked through a wall, but that is no way into a house
  function beside (p) {
    const bot = B(); const free = q => { const b = bot.blockAt(q); return !!b && b.boundingBox === 'empty' }; const half = other(bot.blockAt(p)); const out = []
    for (const h of [p, half]) for (const [x, z] of Object.values(ctx.DIRS)) { const q = h.offset(x, 0, z); if (free(q) && free(q.offset(0, 1, 0)) && !free(q.offset(0, -1, 0))) out.push(q) }
    return out.sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position)).slice(0, S('sleep').spots)
  }
  // the game lets nobody sleep with a monster this close
  const monsters = p => { const [side, high] = S('sleep').monsters; return Object.values(B().entities).filter(e => e.position && ctx.isHostile(e) && Math.abs(e.position.x - p.x) <= side && Math.abs(e.position.z - p.z) <= side && Math.abs(e.position.y - p.y) <= high) }
  async function clear (p, token) {
    for (let i = 0; i < S('sleep').fights; i++) {
      const [e] = monsters(p).filter(m => m.name !== 'creeper'); if (!e) break // creepers: it runs away by itself (reflexes.js)
      try { await tasks.attack({ target: e.name, count: 1, only: e.id }, token) } catch (err) { check(token); log('sleep', `${e.name}: ${err.message}`); break }
    }
    return !monsters(p).length
  }
  // out of the bed; by itself it gets up in the morning and when it is hurt (the game does that)
  ctx.getUp = async () => {
    const bot = B(); if (!bot || !bot.isSleeping) return
    bot.wake().catch(() => {}); log('sleep', 'getting up')
    for (let t = 0; t < 2000 && bot.isSleeping; t += 50) await sleep(50)
  }
  ctx.sleepsThrough = /^(sleep|say|equip|note|notes|remember|forget|places|protect|idle|inventory)$/ // what it can do lying down

  return {
    tasks: {
      // out: it lies in the nearest empty bed. It stays there: the order is done, the next one gets it up
      async sleep (args, token) {
        const bot = B(); if (bot.isSleeping) return 'already in bed'
        if (bot.game.dimension && !/overworld/.test(bot.game.dimension)) throw no('beds explode in this dimension', 'bedExplodes')
        if (!canSleep()) throw no('it is day', 'sleepDay')
        args.skip = args.skip || []; let why = null
        while (true) {
          check(token)
          const all = beds(); if (!all.length) throw no('no bed in sight', 'notFound', 'a bed')
          const bed = all.find(b => !b.taken && !args.skip.includes(key(b.p)))
          if (!bed) throw why || no('all beds are taken', 'bedsTaken')
          try {
            const spots = beside(bed.p); if (!spots.length) throw new Error('no room beside it')
            for (const [i, q] of spots.entries()) {
              try { await smartGoto(new goals.GoalBlock(q.x, q.y, q.z), token); break } catch (e) { check(token); if (i === spots.length - 1) throw e }
            }
          } catch (e) { check(token); log('sleep', `bed at ${key(bed.p)}: ${e.message}`); args.skip.push(key(bed.p)); why = no('no way to the bed', 'noWayToBed'); continue }
          if (prop(bot.blockAt(bed.p), 'occupied') === 'true') continue // somebody was faster
          if (!await clear(bed.p, token)) throw no('monsters near the bed', 'bedMonsters')
          if (!canSleep()) throw no('it is day', 'sleepDay')
          try { await bot.sleep(bot.blockAt(bed.p)) } catch (e) { check(token); log('sleep', `bed at ${key(bed.p)}: ${e.message}`); args.skip.push(key(bed.p)); why = no('could not lie down', 'noWayToBed'); continue }
          ctx.sleptAt = Date.now(); return `in the bed at ${key(bed.p)}`
        }
      }
    }
  }
}

// ================================================================ memory
function memoryCommands (ctx, actions) {
  const { memory } = ctx
  const { B, v, key } = actions

  return {
    instant: {
      forgetworld: async ({ name }) => { // cannot be undone: the player is asked
        const folder = name === undefined ? ctx.worldName : ctx.worlds.find(name) // unknown name: fails before asking
        await ctx.requireConfirm()
        if (folder !== ctx.worldName) ctx.worlds.remove(folder)
        else { memory.clear(); ctx.api.clearLog(); ctx.clearProtectCache() } // in use: emptied
        return `deleted saved data for ${folder}`
      },
      places: () => [...Object.entries(memory.places).map(([n, p]) => `${n}: ${p.x},${p.y},${p.z}${p.owner ? ' (' + p.owner + ')' : ''}${p.note ? ' - ' + p.note : ''}`),
        ...Object.entries(memory.bases || {}).map(([pl, b]) => `base of ${pl}: ${b.pos.map(c => c ?? '?').join(',')}${Object.keys(b.objects || {}).length ? ' - ' + Object.entries(b.objects).map(([k, l]) => `${l.length} ${k}`).join(', ') : ''}`)].join('\n') || 'no places',
      // remember name=.. [x y z | player=..] [owner note]; with x2 y2 z2 it also becomes a protected zone
      remember: ({ name, x, y, z, player, owner, note, x2, y2, z2 }) => {
        const p = x !== undefined ? v(x, y, z) : player ? ctx.playerEntity(player).position.floored() : B().entity.position.floored()
        memory.places[name] = { x: p.x, y: p.y, z: p.z, owner, note }
        if (x2 !== undefined) memory.addZone({ name, owner, min: [Math.min(p.x, x2), Math.min(p.y, y2), Math.min(p.z, z2)], max: [Math.max(p.x, x2), Math.max(p.y, y2), Math.max(p.z, z2)] })
        if (owner && /\b(base|home|house)\b/i.test(name)) memory.bases[owner] = { pos: [p.x, p.y, p.z], at: new Date().toISOString(), objects: {}, full: {} }
        memory.save()
        ctx.understood()
        return `remembered ${name} at ${key(p)}${x2 !== undefined ? ' (protected zone)' : ''}`
      },
      forget: ({ name }) => { delete memory.places[name]; memory.zones = memory.zones.filter(z => z.name !== name); memory.save(); ctx.understood(); return `forgot ${name}` },
      note: ({ text }) => { memory.notes.push(`${new Date().toISOString().slice(0, 16)} ${text}`); memory.notes = memory.notes.slice(-100); memory.save(); ctx.understood(); return 'noted' },
      notes: () => memory.notes.slice(-20).join('\n') || 'no notes'
    }
  }
}

// ================================================================ mining
function miningCommands (ctx, actions, tasks) {
  const { goals, sleep, memory, check, log } = ctx
  const { B, v, key, S, smartGoto, explore, reachPlayer, walkOrGiveUp, dryFirst, fetchDrop, stairs } = actions
  ctx.trapped = stairs.trapped; ctx.digAshore = stairs.digAshore // for idle and the water in reflexes.js

  // ---------------------------------------------------------------- digging (protected)
  // `wood` and `log` mean any kind: see tuning.js mining.groups
  const blockIds = name => {
    const g = S('mining').groups[name]
    return g ? Object.values(B().registry.blocksByName).filter(b => g.test(b.name)).map(b => b.id) : [ctx.blockId(name)]
  }
  const toolFor = b => { // some ores only list the items that can harvest them
    const m = /mineable\/(axe|pickaxe|shovel|hoe)/.exec(b.material || '')
    if (m) return m[1]
    const old = S('mining').oldMaterials[b.material] // before 1.17
    if (old && !b.harvestTools) return old
    const item = B().registry.items[Object.keys(b.harvestTools || {})[0]]
    return item && item.name.split('_').pop()
  }
  const lacksTool = name => { const b = B().registry.blocksByName[name]; return !!b && !!toolFor(b) && !!b.harvestTools && !B().inventory.items().some(i => b.harvestTools[i.type]) }
  // a new pickaxe right where it is, deep down: it has the stone and the wood for it, table and all
  const canMakeTool = () => { const n = re => B().inventory.items().filter(i => re.test(i.name)).reduce((sum, i) => sum + i.count, 0); return n(/^(cobblestone|cobbled_deepslate|blackstone)$/) >= 3 && 4 * n(/_log$/) + n(/_planks$/) >= (n(/^crafting_table$/) ? 2 : 6) }
  // What drops something by hand is dug by hand when the tool is missing. The rest (stone, ores): makes the simplest tool that will do,
  // with all it takes for it (wood, stone, iron from the furnace), without asking anybody. → true: it made one. args: those of the task
  async function needTool (name, token, args) {
    const b = B().registry.blocksArray.find(x => x.id === blockIds(name)[0])
    const items = B().inventory.items()
    const [only] = Object.entries(S('mining').onlyWith).find(([, blocks]) => blocks.test(b.name)) || []
    let make = only
    if (only) { if (items.some(i => i.name === only)) return false } else {
      const tool = toolFor(b)
      if (!tool || !b.harvestTools || items.some(i => b.harvestTools[i.type])) return false
      const names = Object.keys(b.harvestTools).map(id => (B().registry.items[id] || {}).name)
      const fit = S('mining').makeTools.map(kind => `${kind}_${tool}`).filter(n => names.includes(n))
      const stones = ['cobblestone', 'cobbled_deepslate', 'blackstone'].some(n => ctx.countItem(n) >= 3)
      make = stones && fit.includes(`stone_${tool}`) ? `stone_${tool}` : fit[0] // it has the stone: that one lasts longer
      if (!make) throw ctx.fail(`${name} needs a ${tool} it cannot make`, { noTool: true, reply: { msg: 'cant' } })
    }
    log('mine', `${name} needs a ${only || toolFor(b)}: making a ${make}`)
    try { await nested(args, token, `tool ${make}`, () => ({ item: make, count: 1, tool: true }), job => tasks.craft(job, token)); return true } catch (e) {
      check(token); if (e.noTool) throw e
      throw ctx.fail(`${name} needs a ${make}: ${e.message}`, { noTool: true, reply: e.reply || { msg: 'cant' } })
    }
  }
  // thinkMs: plan the way no longer than this (default: movement.thinkTimeoutMs)
  async function digAt (block, token, force = false, thinkMs = 0) {
    const bot = B()
    if (!force) { const why = ctx.isProtected(block.position); if (why) throw new Error(`protected: ${why}`) }
    const usual = bot.pathfinder.thinkTimeout
    if (thinkMs) bot.pathfinder.thinkTimeout = Math.min(usual, thinkMs)
    const near = () => smartGoto(digGoal(goals, block.position, bot.world, n => ctx.swimAllowed() || wet(block.position) || !ctx.isWater(bot.blockAt(v(n.x, n.y, n.z)))), token)
    try { await near(); if (await dryFirst(token)) await near() } finally { if (thinkMs) bot.pathfinder.thinkTimeout = S('movement').thinkTimeoutMs }
    check(token)
    while (ctx.isEating()) await sleep(200)
    await ctx.digSure(block, token)
  }
  const wet = p => [[0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]].some(([x, y, z]) => { const n = B().blockAt(p.offset(x, y, z)); return ctx.isWater(n) })
  const leftLying = new WeakMap() // drops it could not get → where: not tried again there, only once they fell down (leaves vanish)
  const givenUp = e => leftLying.has(e) && leftLying.get(e).distanceTo(e.position) < 1
  const itemsNow = () => Object.values(B().entities).filter(e => e.name === 'item' && e.position && !givenUp(e) && !ctx.isOwn(e))
  const grab = async (d, token, firstWaitMs) => { if (!await fetchDrop(d, token, firstWaitMs, S('mining').pickupWaitMs)) for (const e of itemsNow().filter(e => e === d || e.position.distanceTo(d.position) < 1.5)) leftLying.set(e, e.position.clone()) } // the ones beside it are no easier
  // right away, around one block
  async function pickUpDrops (around, token, radius = S('mining').pickupRadius) {
    await sleep(S('mining').dropSettleMs)
    for (const d of itemsNow().filter(e => e.position.distanceTo(around) < radius)) await grab(d, token, S('mining').pickupWaitMs) // a fresh drop can be picked up after half a second
  }
  // `mine` digs a group (mining.group) and then collects it. spots: key → { pos, at } of the dug blocks whose drops may still lie around;
  // kept in the args of the command, so a reflex in between does not lose them.
  const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)
  // what: only items of this kind (a pattern), else it tidies up everything that lies around there
  const belongs = (e, pos, radius, what) => {
    if (flat(e.position, pos) >= radius || e.position.y >= pos.y + 2) return false // may have fallen far down (trees)
    const d = what && e.getDroppedItem && e.getDroppedItem(); return !d || !d.name || ctx.fits(what)(d.name)
  }
  // forget the spots with nothing left: picked up while walking by
  function forgetCollected (spots, radius, what) {
    const s = S('mining'); const items = itemsNow(); const me = B().entity.position
    for (const [k, { pos, at }] of spots) {
      if (Date.now() - at < s.dropSettleMs || flat(me, pos) > s.dropViewRadius) continue // not there yet, or too far away to know
      if (!items.some(e => belongs(e, pos, radius, what))) spots.delete(k)
    }
  }
  async function collectDrops (spots, token, radius, what) {
    if (!spots.size) return
    const s = S('mining')
    const visited = new Set()
    while (true) {
      check(token)
      forgetCollected(spots, radius, what)
      if (!spots.size) break
      const me = B().entity.position
      const nearest = (list, posOf) => list.sort((a, b) => posOf(a).distanceTo(me) - posOf(b).distanceTo(me))[0]
      const all = [...spots.values()]
      const d = nearest(itemsNow().filter(e => all.some(({ pos }) => belongs(e, pos, radius, what))), e => e.position)
      if (d) { await grab(d, token, s.oldPickupWaitMs); continue }
      if (all.some(({ at }) => Date.now() - at < s.dropSettleMs)) { await sleep(50); continue } // the last one has to land
      const [k, { pos }] = nearest([...spots], ([, spot]) => spot.pos) // out of view: go and look
      if (visited.has(k)) { spots.delete(k); continue }
      visited.add(k)
      await walkOrGiveUp(new goals.GoalNearXZ(pos.x, pos.z, 4), () => pos, token)
      await sleep(s.dropSettleMs) // the server sends what lies there
    }
    await sleep(150) // the inventory follows a moment later
  }
  // One tree at a time: what is left of the tree it is on, nearest to the last log first. Logs it could not reach get another
  // try once more of the tree is gone. Kept in the args, so a reflex in between does not lose the tree.
  function restOfTree (args, ids) {
    const t = args.tree
    if (!t) return []
    const left = () => t.logs.filter(p => !args.skip.has(key(p)) && ids.includes((B().blockAt(p) || {}).type) && !ctx.isProtected(p))
      .sort((a, b) => a.distanceTo(args.last || a) - b.distanceTo(args.last || b) || a.y - b.y)
    const now = left()
    if (now.length || !t.missed.length || args.done <= t.retriedAt) return now
    for (const p of t.missed) args.skip.delete(key(p))
    t.missed = []; t.retriedAt = args.done
    return left()
  }
  // in: the log it wants → out: the one to start with: the lowest of a new tree
  const startTree = (args, b, ids) => {
    if (args.tree && args.tree.logs.some(p => p.equals(b.position))) return b
    args.tree = { logs: ctx.treeOf(b.position), missed: [], fails: 0, retriedAt: args.done }
    const [low] = restOfTree(args, ids).sort((x, y) => x.y - y.y)
    return low ? B().blockAt(low) : b
  }
  // ---- giant trees. Step k: it stands at height k in column k % 4 (they go around), on the log left there four steps before, and has
  // three free: k, k + 1 and k + 2. → the trunk this log belongs to, or null: { low, high, cols (in a circle), name, logs }
  const RING = [[0, 0], [1, 0], [1, 1], [0, 1]]
  function giantAt (p, name) {
    const g = S('mining').giant; const is = (x, y, z) => (B().blockAt(v(x, y, z)) || {}).name === name
    for (const [dx, dz] of RING) {
      const cols = RING.map(([x, z]) => [p.x - dx + x, p.z - dz + z]); const any = y => cols.some(([x, z]) => is(x, y, z))
      let low = p.y; let high = p.y
      while (p.y - low < g.highest && any(low - 1)) low--
      while (high - low < g.highest && any(high + 1)) high++
      if (high - low + 1 < g.from) continue
      const logs = []; const per = cols.map(() => 0)
      for (let y = low; y <= high; y++) cols.forEach(([x, z], i) => { if (is(x, y, z)) { logs.push(v(x, y, z)); per[i]++ } })
      if (Math.min(...per) >= (high - low + 1) / 5) return { low, high, cols, name, logs } // all four columns, also when the stairs are cut already
    }
    return null
  }
  // up inside the trunk and down again → true: something was cut; false: not a giant tree, or this one does not work that way
  async function giantTree (args, b, dugOne, token) {
    const bot = B(); const total = args.count || 1; args.giants = args.giants || new Set()
    const t = giantAt(b.position, b.name); if (!t) return false
    const id = `${t.cols[0]}`; if (args.giants.has(id) || t.logs.some(p => ctx.isProtected(p))) return false
    const solid = p => { const q = bot.blockAt(p); return !!q && q.boundingBox === 'block' }
    const wood = p => solid(p) && !/_leaves$/.test(bot.blockAt(p).name) // leaves can be cut
    const me = stairs.feet(); const before = args.done
    // where to start and which way around: from the ground beside it, and every stair has something to stand on
    let best = null
    for (const turn of [1, 3]) for (let first = 0; first < 4; first++) for (let low = t.low; low <= t.low + 2; low++) {
      const at = k => { const [x, z] = t.cols[(first + k * turn) % 4]; return v(x, low + k, z) }
      const top = t.high - low; if (!solid(at(0).offset(0, -1, 0))) continue
      let whole = true; for (let k = 1; k <= top - 1 && whole; k++) whole = solid(at(k).offset(0, -1, 0))
      if (!whole) continue
      const c = at(0); const inside = me.equals(c) || [...Array(top).keys()].find(k => at(k).equals(me))
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const from = c.offset(dx, 0, dz); if (args.giants.has(key(from)) || t.cols.some(([x, z]) => x === from.x && z === from.z)) continue
        if (inside === undefined || inside === false) { if (!solid(from.offset(0, -1, 0)) || wood(from) || wood(from.offset(0, 1, 0))) continue }
        const far = inside === true || inside >= 0 ? 0 : from.distanceTo(me); if (!best || far < best.far) best = { far, at, from, top, k: inside === true ? 0 : inside }
      }
    }
    if (!best) { args.giants.add(id); log('mine', `giant tree at ${key(t.logs[0])}: no place to start the stairs`); return false }
    const { at, from, top } = best; const all = t.logs.length - (total - args.done) <= S('mining').giant.spare
    const cut = async p => { const q = bot.blockAt(p); if (!q || q.boundingBox === 'empty') return; await stairs.digBlock(p, token); if (q.name === t.name) dugOne(q) }
    let k = best.k
    try {
      if (!(k >= 0)) { await smartGoto(new goals.GoalBlock(from.x, from.y, from.z), token); k = -1; log('mine', `giant tree at ${key(t.logs[0])}, ${t.high - t.low + 1} high: up inside the trunk${all ? ', all of it' : ''}`) }
      const move = async (a, c) => { if (!await actions.step(a, c, token)) throw new Error(`did not get from ${key(a)} to ${key(c)}`) }
      while (k < top - 1 && (all || args.done < total)) {
        for (const up of [1, 2, 0]) await cut(at(k + 1).offset(0, up, 0)) // the face it sees first
        await move(k < 0 ? from : at(k), at(k + 1)); k++
      }
      if (all) for (const [x, z] of t.cols) for (let y = at(k).y + 3; y >= at(k).y; y--) await cut(v(x, y, z)) // the top
      for (; k > 0; k--) { await move(at(k), at(k - 1)); if (all) await cut(at(k).offset(0, -1, 0)) } // down, and the stair it stood on
      if (all && k === 0) for (const y of [1, 0]) for (const [x, z] of t.cols) await cut(v(x, t.low + y, z)) // the stump
      if (k === 0) await move(at(0), from)
    } catch (e) { check(token); args.giants.add(k < 0 ? key(from) : id); log('mine', `giant tree: ${e.message}`); return k < 0 || args.done > before } // not to this side: from another one
    return args.done > before
  }
  function missedLog (args, b, why) {
    const t = args.tree
    log('mine', `cannot get ${b.name} at ${key(b.position)}: ${why}`)
    t.missed.push(b.position)
    if (++t.fails < S('mining').treeTries) return
    for (const p of t.logs) args.skip.add(key(p)) // the rest is out of reach too
    t.missed = []
  }
  // movement profile for one task; ignored (and not reset) once the task is no longer the current one
  function withMoves (opts, token, fn) { ctx.setMoves(opts, token); return fn().finally(() => ctx.setMoves({}, token)) }

  // Step blocks: what the pathfinder placed to get up a tree is taken down again, from the top. The bot may stand on them
  function watchSteps (args) {
    const bot = B(); args.steps = args.steps || []
    const add = p => { if (!stairs.underground() && args.steps.length < S('mining').stepBlocks.max && !args.steps.some(q => q.equals(p))) args.steps.push(p.clone()) }
    const onPlaced = (old, b) => { if (b) add(b.position) }
    // the library does not announce every block it places: also what appears right beside the bot and is what it holds
    const onUpdate = (old, b) => {
      if (!old || !b || old.boundingBox !== 'empty' || !S('mining').stepBlocks.kinds.test(b.name) || !bot.heldItem || bot.heldItem.name !== b.name) return
      if (b.position.distanceTo(bot.entity.position) < 5 && !memory.playerBlocks.has(key(b.position))) add(b.position)
    }
    bot.on('blockPlaced', onPlaced); bot.on('blockUpdate', onUpdate)
    return () => { bot.removeListener('blockPlaced', onPlaced); bot.removeListener('blockUpdate', onUpdate) }
  }
  async function takeSteps (args, token) {
    if (!args.steps || !args.steps.length || stairs.underground()) return
    const bot = B(); const s = S('mining').stepBlocks
    const there = () => args.steps.filter(p => { const b = bot.blockAt(p); return b && s.kinds.test(b.name) && p.distanceTo(bot.entity.position) < s.range }).sort((a, b) => b.y - a.y)
    let list = there(); const n = list.length; const spots = new Map()
    ctx.setMoves({ dig: true }, token) // no new ones
    const asked = new Set() // side blocks it wanted to leave already
    let hard = [] // out of reach at first: once more at the end, then it may climb and think longer
    const deep = p => { for (let y = 1; y <= 4; y++) { const b = bot.blockAt(p.offset(0, -y, 0)); if (!b || b.boundingBox !== 'empty') return false } return true } // it would fall more than three
    for (let tries = 0, second = false; tries < 2 * n + 5; tries++) {
      check(token)
      if (!list.length) {
        if (second || !hard.length) break
        second = true; args.steps.push(...hard); hard = []; list = there(); ctx.setMoves({ dig: true, scaffold: true }, token); continue
      }
      for (let t = 0; t < 1000 && bot.entity.onGround === false && !bot.entity.isInWater; t += 50) await sleep(50) // in a jump it does not know what it stands on
      // on one it built out to the side, high up: back onto the pillar first, that is its only way down
      const on = args.steps.find(q => q.equals(bot.entity.position.floored().offset(0, -1, 0)))
      const pillar = on && deep(on) && !asked.has(key(on)) && list.find(q => q !== on && !deep(q) && q.y >= on.y - 3 && Math.hypot(q.x - on.x, q.z - on.z) < 4)
      if (pillar) { asked.add(key(on)); try { await walkOrGiveUp(new goals.GoalBlock(pillar.x, pillar.y + 1, pillar.z), () => pillar, token) } catch (e) { check(token) } }
      const me = bot.entity.position.floored(); const under = p => p.x === me.x && p.z === me.z && p.y === me.y - 1
      const p = list.find(q => !(under(q) && deep(q))) || list[0]
      try {
        if (under(p) && deep(p)) throw new Error('nothing below it to stand on')
        if (under(p)) await ctx.digSure(bot.blockAt(p), token) // its own pillar: down with it
        else await digAt(bot.blockAt(p), token, true, second ? undefined : S('mining').treeThinkMs)
        spots.set(key(p), { pos: p, at: Date.now() })
      } catch (e) { check(token); if (second) log('mine', `left a step block at ${key(p)}: ${e.message}`); else hard.push(p); args.steps = args.steps.filter(q => !q.equals(p)) }
      list = there()
    }
    args.steps = []; const taken = spots.size // collecting empties it
    await collectDrops(spots, token, S('mining').pickupRadius)
    if (n) log('mine', `took ${taken} of ${n} step blocks down again`)
  }
  // planks: logs → planks (1 log = 4) → player. `planks` alone = whatever wood is near
  async function bringPlanks (args, token) {
    const { player, block, count = 1 } = args
    const kind = block.replace(/_?planks$/, '')
    const item = kind ? block : '*_planks'; const log = kind ? `${kind}${/^(crimson|warped)$/.test(kind) ? '_stem' : '_log'}` : 'wood'
    const logs = kind ? log : '*_log'
    if (!args.giveArgs) {
      const missing = () => Math.max(0, count - ctx.countItem(item))
      if (!args.mineArgs) args.mineArgs = { block: log, max: args.max, count: Math.max(0, Math.ceil(missing() / 4) - ctx.countItem(logs)) }
      if (args.mineArgs.count > 0) await tasks.mine(args.mineArgs, token)
      for (const [name, have] of Object.entries(ctx.carried()).filter(([n]) => ctx.fits(logs)(n))) {
        const n = Math.min(have, Math.ceil(missing() / 4))
        if (n > 0) await tasks.craft({ item: name.replace(/_(log|stem)$/, '_planks'), count: n * 4 }, token)
      }
      check(token)
      if (!ctx.countItem(item)) throw new Error(`no ${item} to bring`)
      args.giveArgs = { player, item, count: Math.min(count, ctx.countItem(item)) }
      args.result = { got: args.giveArgs.count, total: count, more: !args.mineArgs.protectedAt && args.mineArgs.done >= args.mineArgs.count }
    }
    return `${await tasks.give(args.giveArgs, token)} of ${count} asked`
  }
  // ---------------------------------------------------------------- mining underground
  // Lies open on the surface and leaves no pit: dug from beside it. Everything else for a pickaxe or shovel: staircase.
  function onSurface (b) {
    const p = b.position; const above = p.offset(0, 1, 0)
    if (!stairs.isOpen(bot().blockAt(above)) || !stairs.skyAbove(above)) return false
    // a side that is open, or that it can step out to
    return [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([x, z]) => stairs.isOpen(bot().blockAt(p.offset(x, 0, z))) ||
      (stairs.isFloor(bot().blockAt(p.offset(x, 0, z))) && stairs.isOpen(bot().blockAt(p.offset(x, 1, z))) && stairs.isOpen(bot().blockAt(p.offset(x, 2, z)))))
  }
  const bot = () => B()
  const needsStairs = b => /pickaxe|shovel/.test(toolFor(b) || '') && !onSurface(b)
  // from cell q the block t is right beside it (at the feet or head) or above its head; never below
  const beside = (q, t) => (Math.abs(q.x - t.x) + Math.abs(q.z - t.z) === 1 && (t.y === q.y || t.y === q.y + 1)) || (q.x === t.x && q.z === t.z && t.y === q.y + 2)
  // Digs one of the blocks from inside a staircase or tunnel. look(n): the n nearest ones. → true, or false when none can be
  // reached safely. enough: () → true when the way there already gave all it needs
  async function mineUnder (look, args, token, enough) {
    const s = S('movement').stairs
    if (!args.maxFeet) { // first block: from the surface at least `depth` down; already in a cave or mine: right there
      const here = stairs.feet()
      const r = stairs.underground() ? stairs.route() : null
      if (!r) stairs.forget()
      const entry = r ? r.entry[1] : here.y
      args.maxFeet = r || stairs.atSurface(here) ? { y: entry - s.depth, entry } : { y: Infinity, entry }
      stairs.begin(here)
    }
    const deep = args.maxFeet
    // The balance: what lies bare (cliff, cave, tunnel wall) is taken right where it is, and ore is worth the straight way.
    // Only buried dirt, stone and the like wait until it is `depth` down.
    const bare = p => SIDES.some(([x, y, z]) => stairs.isOpen(bot().blockAt(p.offset(x, y, z))))
    const limit = p => ORE.test(bot().blockAt(p).name) || bare(p) ? Infinity : deep.y
    for (const many of [S('mining').candidates, S('mining').candidatesMax]) {
      const here = stairs.feet(); const keep = stairs.keepSet()
      const sift = own => look(many).filter(p => (own ? ORE.test(bot().blockAt(p).name) : !keep.has(key(p))) && !ctx.protectedCached(p) && !stairs.floods(p)).map(p => ({ p, limit: limit(p) })).filter(t => t.p.y <= t.limit + 2)
      let list = sift(false); if (!list.length) list = sift(true) // ore it came over is a step of its way back: taken when there is no other, that way goes around it then
      const next = list.find(t => here.y <= t.limit && beside(here, t.p)); const near = next && next.p
      if (near) {
        try { await stairs.digBlock(near, token); return true } catch (e) { check(token); args.skip.add(key(near)); return true }
      }
      if (!list.length) continue
      // a way to whichever of them is cheapest to reach
      const cells = new Set()
      for (const t of list) for (const [x, y, z] of BESIDE) { const q = t.p.offset(x, y, z); if (q.y <= t.limit) cells.add(key(q)) }
      const some = list.slice(0, 30)
      const guess = q => { let d = Infinity; for (const { p, limit } of some) d = Math.min(d, Math.max(Math.abs(q.y - p.y) - 1, Math.abs(q.x - p.x) + Math.abs(q.z - p.z) - 1, q.y - limit)); return d > 6 ? 8 * d - 36 : 2 * Math.max(0, d) } // far away: straight there; close by: the cheapest one
      if (await stairs.go(q => cells.has(key(q)), guess, token, { enough: () => enough() || lacksTool(args.block) })) return true
    }
    // the ground is too shallow or wet for the full depth: one less, but still a staircase
    if (deep.y < deep.entry - 1) { deep.y++; return mineUnder(look, args, token, enough) }
    return false
  }
  // so many logs along for the next pickaxes: wood grows only up there
  async function takeWood (logs, args, token) {
    const wood = B().inventory.items().filter(i => /_log$|_planks$/.test(i.name)).reduce((n, i) => n + i.count * (/_log$/.test(i.name) ? 1 : 0.25), 0)
    const missing = Math.ceil(logs - wood); if (missing <= 0 || stairs.underground()) return
    log('mine', `taking ${missing} wood along for new pickaxes`)
    try { await nested(args, token, 'spare wood', () => ({ block: 'wood', count: missing, near: true, plain: true }), job => tasks.mine(job, token)) } catch (e) { check(token) }
    ctx.setMoves({ dig: true, scaffold: true }, token)
  }
  // Many blocks still to dig: is it done sooner with a better tool, the time to make it counted in? Then makes that one first
  async function betterTool (args, left, token) {
    const s = S('mining').better; const bot = B(); const kinds = blockIds(args.block); const near = bot.findBlocks({ matching: kinds, maxDistance: 48, count: 1 })[0]; const b = near && bot.registry.blocks[bot.blockAt(near).type]; const tool = b && toolFor(b)
    if (left < s.from || args.plain || !tool || !['axe', 'pickaxe', 'shovel'].includes(tool)) return
    const items = bot.inventory.items(); const block = bot.blockAt(near); if (!block.digTime) return
    const time = name => (name ? block.digTime(bot.registry.itemsByName[name].id, false, false, false) : block.digTime(null, false, false, false)) / 1000 + 0.25
    const kindOf = name => name.split('_')[0]
    const cost = (name, has) => { const kind = kindOf(name); const missing = has ? [] : actions.lacksFor(name); return left * time(name) + Math.max(0, Math.ceil(left / s.uses[kind]) - 1) * s.makeSec.have + (has ? 0 : missing.length ? stairs.underground() ? Infinity : s.makeSec[kind] || Infinity : s.makeSec.have) }
    const own = items.filter(i => i.name.endsWith(`_${tool}`) && s.uses[kindOf(i.name)]).map(i => i.name)
    const now = Math.min(own.length || (b.harvestTools && !own.length) ? Infinity : left * time(null), ...own.map(n => cost(n, true)))
    const options = S('mining').makeTools.map(k => `${k}_${tool}`).filter(n => !own.includes(n) && bot.registry.itemsByName[n]).map(n => [cost(n, false), n]).filter(([sec]) => sec < now * s.gain).sort((x, y) => x[0] - y[0])
    for (const best of options) {
      log('mine', `${left} ${args.block} to go: making a ${best[1]} first (about ${Math.round(best[0])} instead of ${Math.round(now)} s)`)
      let made = true // near: it does not go far for something it can do without
      try { await nested(args, token, `tool ${best[1]}`, () => ({ item: best[1], count: 1, tool: true, near: true }), job => tasks.craft(job, token)) } catch (e) { check(token); made = false; log('mine', `no ${best[1]}: ${e.message}`) }
      ctx.setMoves({ dig: true, scaffold: true }, token)
      if (made) return
    }
  }
  // Nothing to be seen anywhere: digs down to where most of this ore lies, then a tunnel, until some shows. The way is remembered like that
  // of every staircase. → true: look again; false: not for this block, or it has dug enough
  async function prospect (args, shows, token) {
    const s = S('mining').prospect; const bot = B(); const kind = String(args.block).replace(/^deepslate_/, '')
    if (!/overworld/.test(bot.game.dimension)) return false
    const height = (bot.registry.version['>=']('1.18') ? s.height : s.old)[kind]
    if (height === undefined) return false
    const st = args.tunnel = args.tunnel || { left: s.blocks, turns: 0 }
    if (!st.wood) { st.wood = true; await takeWood(s.wood, args, token) } // a stone pickaxe is worn out on the way down
    if (!stairs.underground()) { stairs.forget(); stairs.begin(); st.from = null }
    const flat4 = [[1, 0], [-1, 0], [0, 1], [0, -1]]
    if (!st.said) { st.said = true; log('mine', `no ${kind} to be seen: digging for it at height ${height}`) }
    const enough = () => lacksTool(kind) || shows()
    while (st.left > 0 && st.turns < s.tries) {
      check(token)
      if (enough()) return true // the pickaxe broke: the command makes a new one
      const here = stairs.feet()
      if (!st.from && here.y > height) { // down, in parts
        const y = Math.max(height, here.y - s.leg)
        if (await stairs.go(q => q.y <= y, q => 9 * Math.max(0, q.y - y), token, { enough })) continue
        st.turns++; const dry = stairs.dryPlace(st.tried = [...(st.tried || []), here]) // water: from another place
        log('mine', `no safe way down at ${key(here)}${dry ? `, trying at ${key(dry)}` : ''}`)
        if (!dry) break
        await stairs.climbOut(token); stairs.forget(); st.tried.push(dry)
        try { await smartGoto(new goals.GoalNear(dry.x, dry.y, dry.z, 1), token) } catch (e) { check(token) }
        ctx.setMoves({ dig: true, scaffold: true }, token); stairs.begin(); continue
      }
      if (!st.from) { // the tunnel begins: on in the direction it came down, never back under its own stairs
        const [x, , z] = stairs.route().entry; const off = [here.x - x, here.z - z]
        st.dirs = flat4.slice().sort((a, b) => b[0] * off[0] + b[1] * off[1] - a[0] * off[0] - a[1] * off[1]); st.turn = 0; st.from = here; st.reached = 0
      }
      // measured from where the tunnel began, else it would walk to and fro in what is dug already
      const [dx, dz] = st.dirs[st.turn % 4]; const far = st.reached + s.leg
      const along = q => (q.x - st.from.x) * dx + (q.z - st.from.z) * dz; const aside = q => Math.abs((q.x - st.from.x) * dz) + Math.abs((q.z - st.from.z) * dx)
      if (await stairs.go(q => along(q) >= far && Math.abs(q.y - st.from.y) <= 4, q => 7 * Math.max(0, far - along(q)) + 2 * Math.max(0, aside(q) - 4) + 2 * Math.max(0, Math.abs(q.y - st.from.y) - 2), token, { enough })) {
        if (along(stairs.feet()) >= far) { st.reached = far; st.left -= s.leg }
      } else { st.turns++; st.turn++; st.left -= s.leg; st.from = here; st.reached = 0; log('mine', `no safe way on at ${key(here)}, turning`) }
    }
    return shows()
  }
  const ORE = /_ore$|^ancient_debris$/
  const isBare = p => SIDES.some(([x, y, z]) => { const b = B().blockAt(p.offset(x, y, z)); return !!b && b.boundingBox === 'empty' })
  const SIDES = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]
  const BESIDE = [[0, -2, 0], ...[[1, 0], [-1, 0], [0, 1], [0, -1]].flatMap(([x, z]) => [[x, 0, z], [x, -1, z]])]
  const allowed = new WeakSet() // args of the dig commands a player said yes to
  const answers = new WeakMap() // args of a mine command → may it take protected blocks? (the player's answer)

  return {
    tasks: {
      // rule 2: part of a player build → the player is asked first; only their yes (never an argument) allows it
      async dig (args, token) {
        const b = B().blockAt(v(args.x, args.y, args.z))
        if (!b || b.boundingBox === 'empty') throw new Error('no block there')
        const why = ctx.isProtected(b.position)
        if (why && !allowed.has(args)) {
          if (!ctx.hasOrder()) throw new Error(`protected: ${why}`)
          if (!await ctx.ask('protected', token)) throw ctx.fail(`protected: ${why}; the player did not allow it`, { ends: true })
          allowed.add(args)
        }
        await withMoves({ dig: true }, token, () => digAt(b, token, allowed.has(args)))
        await pickUpDrops(b.position, token)
        return `dug ${b.name}`
      },
      // mine natural blocks only; at or near player builds only after the player's yes; never crafts tools on its own.
      // Tuning per block: tuning.js, overridden by the task whose `blocks` matches (wood, for logs).
      async mine (args, token) {
        return withMoves({ dig: true, scaffold: true }, token, async () => {
          const bot = B()
          let id = blockIds(args.block)
          const forget = watchSteps(args)
          const s = ctx.tuning.forBlock(args.block === 'wood' ? 'oak_log' : args.block)
          const radius = args.max || s.searchRadius
          // really in the inventory, not just dug; or taken by the player it is for (args.to), who stands by
          const took = () => args.to && args.item ? ctx.tally.handed(args.to.player, ctx.fits(args.item), args.to.since) : 0
          const got = () => args.before !== undefined ? ctx.countItem(args.item) - args.before + took() : 0
          const report = text => { // what is said at the end counts what it really has
            const n = got() > 0 ? got() : args.done
            args.result = { got: Math.min(n, args.count || 1), total: args.count || 1 }
            return n < args.done ? `${text}; picked up ${n}` : text
          }
          if (args.done === undefined) args.done = 0
          const total = args.count || 1
          if (!args.skip) args.skip = new Set()
          if (!args.spots) { args.spots = new Map(); args.wallSeen = ctx.wallBlocks || 0; args.ranSeen = ctx.ranAway || 0 }
          const collect = async () => {
            if (stairs.underground()) ctx.setMoves({}, token) // walk to them, dig nothing: the steps have to stay
            args.sinceCollect = 0
            // what lies by a creeper, or behind one, stays there until it has gone; at the end it digs that many more elsewhere
            const risky = [...args.spots].filter(([, { pos }]) => ctx.creeperFrom(pos, B().entity.position) < ctx.opt('combat').avoid.work[1])
            for (const [k] of risky) args.spots.delete(k)
            if (risky.length) args.leftLying = true
            try { await collectDrops(args.spots, token, s.pickupRadius, args.item) } finally { for (const [k, spot] of risky) args.spots.set(k, spot); ctx.setMoves({ dig: true, scaffold: true }, token) }
          }
          const full = () => (args.sinceCollect || 0) >= (ctx.creeperFrom(B().entity.position) < ctx.opt('combat').avoid.pickUp ? 1 : s.group) // a group is dug: pick it up before the next one
          const dugOne = b => {
            args.done++; args.sinceCollect = (args.sinceCollect || 0) + 1
            args.last = b.position
            args.spots.set(key(b.position), { pos: b.position, at: Date.now() })
          }
          const oneKind = b => { if (S('mining').oneKind.includes(args.block)) { args.group = args.block; args.block = b.name; id = blockIds(b.name) } } // stay with the first kind it got
          // back to the surface; it stays down only when a player stops it
          const goUp = async () => { if (stairs.underground()) await stairs.climbOut(token) }
          try {
            if (args.done < total && await needTool(args.block, token, args)) ctx.setMoves({ dig: true, scaffold: true }, token)
            // Dug enough, but drops got lost: dig that many more. Not when nothing arrives at all (creative mode, a block without
            // a drop), and not in a player build: that yes was for the amount asked.
            const digMore = async () => {
              await collect()
              const used = args.leftLying || (ctx.wallBlocks || 0) > (args.wallSeen || 0); args.leftLying = false; args.wallSeen = ctx.wallBlocks || 0 // left lying by a creeper, or put into a wall against it
              if (answers.get(args) || (!used && !(got() > (args.gotBefore || 0))) || got() >= total) return false
              if (args.last) await pickUpDrops(args.last, token, 16)
              const missing = total - got()
              if (missing <= 0) return false
              log('mine', `${missing} ${args.item} got lost, digging more`)
              args.gotBefore = got(); args.done = total - Math.min(missing, total)
              return args.done < total
            }
            while (args.done < total || await digMore()) {
              check(token)
              if (total - args.done >= s.better.from && args.done >= (args.betterAt || 0)) {
                args.betterAt = args.done + s.better.every
                if (args.done) await collect()
                await betterTool(args, total - args.done, token)
                if (!args.spare && toolFor(bot.registry.blocksArray.find(x => x.id === [].concat(id)[0])) === 'pickaxe') { args.spare = true; await takeWood(Math.min(8, Math.ceil((total - args.done) / s.better.uses.stone / 2) + 1), args, token) }
              }
              // wood deep below it with rock above: the supports of a mine, no tree
              const buried = p => s.buried && p.y < bot.entity.position.y - s.buried && !stairs.skyAbove(p.offset(0, 1, 0))
              const hides = s.prospect.onlySeen && ORE.test(args.block)
              const see = (count, far = radius) => bot.findBlocks({ matching: id, maxDistance: hides ? Math.min(far, s.prospect.onlySeen) : far, count: hides ? 5000 : count }).filter(p => !args.skip.has(key(p)) && !ctx.underPlayer(p) && (!hides || isBare(p))).slice(0, count)
              const look = count => { const all = see(count); const good = all.filter(p => !buried(p)); return good.length || !all.length || count >= s.candidatesMax ? good : see(s.candidatesMax).filter(p => !buried(p)) }
              // wetOk: also blocks under or next to water (only after the player said yes to swimming)
              const free = (list, wetOk = ctx.swimAllowed()) => list.map(p => bot.blockAt(p)).find(bl => bl && !ctx.isProtected(bl.position) && (wetOk || !wet(bl.position)))
              let found = look(s.candidates + args.skip.size)
              if (found.length) memory.addResource(args.block, found.slice(0, 10))
              const { work, waitSec, elsewhere } = ctx.opt('combat').avoid
              let shy = false // the tree it has begun counts too: nobody goes back to that one
              if ([...found, ...((args.tree && args.tree.logs) || [])].some(p => ctx.creeperFrom(p, bot.entity.position) < work[0])) { // what stands by a creeper comes last
                const all = look(s.candidatesMax); const me = bot.entity.position; const now = Math.min(work[0], ctx.creeperFrom(me) - 1)
                const away = all.filter(p => ctx.creeperFrom(p) >= work[0] && ctx.creeperFrom(p, me) >= now) // nor on the way there
                if (!away.length && !args.near && (ctx.ranAway || 0) - args.ranSeen >= elsewhere) { args.ranSeen = ctx.ranAway; args.tree = null; if (await explore(args, args.block, token)) continue }
                const others = away.length ? away : work.map(far => all.filter(p => ctx.creeperFrom(p) >= far)).find(list => list.length)
                if (!others && (args.waited = (args.waited || 0) + 1) <= waitSec) { await sleep(1000); continue }
                if (others) { args.tree = null; shy = true; found = others.slice(0, s.candidates) }
              }
              // finish the tree / vein it is on before walking to the next one
              if (s.nextNearLast && args.last && !shy) found = found.slice().sort((a, b) => a.distanceTo(args.last) - b.distanceTo(args.last))
              const [log1] = s.nextNearLast ? restOfTree(args, [].concat(id)) : []
              let b = log1 ? bot.blockAt(log1) : free(found)
              if (!b && found.length >= s.candidates) b = free(look(s.candidatesMax))
              // sand and gravel fall into every tunnel: what lies open on the surface first
              if (b && /sand$|gravel$/.test(b.name) && !onSurface(b)) b = found.map(p => bot.blockAt(p)).find(o => o && onSurface(o) && !ctx.isProtected(o.position)) || b
              const wetOnly = !b && !ctx.swimAllowed() && free(look(s.candidatesMax), true) // reachable only through water
              if (!b && found.length && !wetOnly) {
                args.protectedAt = args.protectedAt || found[0]
                if (answers.get(args)) b = bot.blockAt(found[0])
              }
              // the first look finds it only in the water: the player decides now, before any work. Later on it is never asked
              // again: blocks in the water are then left alone
              if (!args.looked) { args.looked = true; if (wetOnly && ctx.hasOrder()) { await ctx.requireSwim(token); continue } }
              if (!b) { await collect(); if (!args.tunnel) await goUp() } // before it walks away or gives up
              if (!b && args.group) { args.block = args.group; args.group = null; id = blockIds(args.block); continue } // no more of that kind: any other
              // cutting may have opened the way to blocks it could not reach before
              if (!b && args.skip.size && args.done > (args.retriedAt || 0)) { args.retriedAt = args.done; args.skip.clear(); continue }
              if (!b && !args.near && !args.tunnel && await explore(args, args.block, token)) continue
              if (!b && !args.near && ORE.test(args.block) && await prospect(args, () => see(20, s.prospect.near).some(p => !ctx.isProtected(p) && !wet(p)), token)) {
                if (lacksTool(args.block)) { if (!canMakeTool()) await goUp(); await needTool(args.block, token, args); ctx.setMoves({ dig: true, scaffold: true }, token) } // wood only grows up there
                continue
              }
              if (!b && args.tunnel) await goUp()
              if (!b && wetOnly && !ctx.hasOrder()) b = wetOnly
              // rule 2: only protected ones exist → the player decides, once per command
              if (!b && args.protectedAt && ctx.hasOrder() && !answers.has(args)) {
                answers.set(args, await ctx.ask('protected', token))
                if (answers.get(args)) {
                  if (!found.length) await smartGoto(new goals.GoalNear(args.protectedAt.x, args.protectedAt.y, args.protectedAt.z, 6), token)
                  continue
                }
              }
              if (!b && !args.done && args.protectedAt) {
                const text = `the only ${args.block} is protected (${key(args.protectedAt)}: ${ctx.isProtected(args.protectedAt) || 'near a build'})`
                throw ctx.hasOrder() ? ctx.fail(`${text}; the player did not allow it`, { ends: true }) : new Error(text)
              }
              if (!b && !args.done) throw ctx.fail(`no unprotected ${args.block} within ${radius}, also further away`, { reply: { msg: 'notFound', item: args.block } })
              if (!b) return report(`mined ${args.done}/${total} ${args.block}; no more unprotected ${args.block} within ${radius}`)
              if (lacksTool(b.name)) { // the tool broke: up again with what it has, then a new one
                await collect(); if (!canMakeTool()) await goUp(); await needTool(b.name, token, args)
                ctx.setMoves({ dig: true, scaffold: true }, token); args.maxFeet = null; continue
              }
              if (args.before === undefined) { args.item = args.item || (/^(wood|leaves)$/.test(args.block) ? ctx.itemOf(args.block) : ctx.itemOf(b.name)); args.before = ctx.countItem(args.item) }
              await ctx.makeRoom(args.item, args, token, { toward: b.position })
              if (answers.get(args) !== true && needsStairs(b)) {
                const beside = Object.values(bot.players).map(p => p.entity).find(e => e && e !== bot.entity && e.position.distanceTo(bot.entity.position) < s.besidePlayer)
                if (beside && !args.aside && !stairs.underground() && look(s.candidatesMax).some(p => flat(p, beside.position) > s.besidePlayer + 3)) { // once: they may come along
                  args.aside = true; const to = stairs.dryPlace([beside.position])
                  if (to && to.distanceTo(bot.entity.position) < 24) { try { await smartGoto(new goals.GoalNear(to.x, to.y, to.z, 1), token) } catch (e) { check(token) } continue }
                }
                const wanted = new Set([].concat(id))
                const r = await stairs.watching(d => { if (wanted.has(d.type)) dugOne(d) }, () => mineUnder(look, args, token, () => args.done >= total || full())) // dirt on the way to dirt counts too
                if (!r && args.tunnel && stairs.underground()) { await collect(); for (const p of found) args.skip.add(key(p)); continue } // in the floor of its own tunnel, or by water: digs on
                if (!r) {
                  log('mine', `no safe staircase to ${args.block} here`)
                  await collect(); await goUp(); args.maxFeet = null
                  args.tried = args.tried || []; args.tried.push(stairs.feet())
                  const dry = args.tried.length <= S('movement').stairs.places && stairs.dryPlace(args.tried)
                  if (dry) {
                    log('mine', `trying from dry ground at ${key(dry)}`)
                    args.tried.push(dry)
                    try { await smartGoto(new goals.GoalNear(dry.x, dry.y, dry.z, 1), token) } catch (e) { check(token) }
                    continue
                  }
                  for (const p of found) args.skip.add(key(p))
                  if (!args.near && await explore(args, args.block, token)) continue
                  if (!args.done) throw ctx.fail(`no safe way to ${args.block}`, { reply: { msg: 'notFound', item: args.block } })
                  return report(`mined ${args.done}/${total} ${args.block}; no safe way to more`)
                }
                forgetCollected(args.spots, s.pickupRadius, args.item)
                const [first] = args.spots.values()
                if (full() || (first && Date.now() - first.at > s.dropMaxAgeSec * 1000)) await collect()
                continue
              }
              if (s.nextNearLast && await giantTree(args, b, dugOne, token)) { if (args.done) oneKind(b); await collect(); continue }
              // off to another tree: first what lies here, else it comes all the way back for it. What lies by a creeper stays
              if (s.nextNearLast && args.last && args.spots.size && flat(b.position, args.last) > S('mining').collectBefore && !(args.tree && args.tree.logs.some(p => p.equals(b.position)))) {
                const lay = args.spots.size; await collect(); if (args.spots.size < lay) continue
              }
              if (s.nextNearLast) b = startTree(args, b, [].concat(id))
              const near = s.nextNearLast && bot.entity.position.distanceTo(b.position) < 10 // at the tree: no way within a second means out of reach
              try { await digAt(b, token, answers.get(args) === true, near ? S('mining').treeThinkMs : 0) } catch (e) {
                if (token.cancelled || e instanceof ReferenceError || e instanceof TypeError) throw e // the last two: a bug in this code
                args.skip.add(key(b.position))
                if (s.nextNearLast) missedLog(args, b, e.message); else log('mine', `cannot get ${b.name} at ${key(b.position)}: ${e.message}`)
                args.fails = (args.fails || 0) + 1
                if (args.fails > s.maxUnreachable) throw new Error(`${s.maxUnreachable} ${args.block} unreachable; mined ${args.done}/${total}`)
                continue
              }
              args.fails = 0; if (args.tree) args.tree.fails = 0
              dugOne(b)
              oneKind(b)
              forgetCollected(args.spots, s.pickupRadius, args.item)
              const [oldest] = args.spots.values() // drops vanish after 5 minutes
              if (full() || (oldest && Date.now() - oldest.at > s.dropMaxAgeSec * 1000)) await collect()
            }
            await takeSteps(args, token)
            await goUp()
            return report(`mined ${args.done}/${total} ${args.block}`)
          } catch (e) { // tool broken, nothing reachable: still take what it dug
            if (!token.cancelled) { await collect(); await takeSteps(args, token); await goUp() }
            throw e
          } finally { forget() }
        })
      },
      // "bring me N <block>": mine what is missing, then hand everything over. One task, so it survives
      // reflex pauses and never stalls between the mining and the giving. item= is the dropped item when it
      // differs from the block; by default it comes from tuning.js mining.drops (stone -> cobblestone).
      async bring (args, token) {
        const { player, block, count = 1 } = args
        if (!player || !block) throw new Error('need player= and block=')
        if (/(^|_)planks$/.test(block)) return bringPlanks(args, token)
        const to = args.to = args.to || { player, since: Date.now() }
        if (!args.mineArgs) args.mineArgs = { block, item: args.item, max: args.max, to, count: Math.max(0, count - ctx.countItem(args.item || ctx.itemOf(block))) }
        let note = ''; let refused = null
        if (!args.giveArgs && args.mineArgs.count > 0) {
          try { await tasks.mine(args.mineArgs, token) } catch (e) {
            if (token.cancelled || (e.noTool && !ctx.countItem(args.item || ctx.itemOf(block)))) throw e // no tool for the rest: hands over what it has
            if (e.ends || (e.reply && e.reply.msg === 'bagFullNo')) refused = e
            note = `; mining stopped early: ${e.message}`
          }
        }
        check(token)
        const item = args.item || ctx.itemOf(block)
        const took = () => ctx.tally.handed(player, ctx.fits(item), to.since) // picked up by the player themselves, beside the bot
        if (!args.giveArgs) { // kept in args: a give paused by a reflex goes on where it was
          // Climbing out of the hole may cost some of the dirt or stone it just dug: get out first, then replace that
          // (2 more, for climbing out again). Not from a player build: that yes was for the amount asked.
          // Also when a drop fell where it cannot get it; nothing arrived at all: once more for one or two blocks, else no more digging.
          // Not when the world has no more (note).
          for (args.topped = args.topped || 0; args.topped < (ctx.countItem(item) || took() || !args.mineArgs.count ? 3 : count <= 2 ? 1 : 0) && (args.mineArgs.done || !args.mineArgs.count) && !note && !args.mineArgs.protectedAt; args.topped++) {
            await reachPlayer(player, S('movement').giveRange, token, args.reach = args.reach || {}, true)
            const short = count - took() - ctx.countItem(item)
            if (short <= 0) break
            log('mine', `${short} ${item} short (used for climbing, or lost), getting more`)
            try { await tasks.mine({ block: args.mineArgs.block, group: args.mineArgs.group, item, max: args.max, to: { player, since: Date.now() }, count: short + 2, looked: true }, token) } catch (e) { check(token); break }
          }
          const theirs = took()
          if (theirs >= count) { args.result = { got: count, total: count }; return `${player} picked up ${theirs} ${item} themselves` }
          const have = Math.min(count - theirs, ctx.countItem(item))
          if (!have && !theirs) throw refused || ctx.fail(`no ${item} to bring${note}`, { reply: { msg: 'notFound', item: block } })
          args.result = { got: have + theirs, total: count, more: !note && !args.mineArgs.protectedAt && args.mineArgs.done >= args.mineArgs.count } // more: enough was dug, some got lost: worth another try
          if (!have) return `${player} picked up ${theirs} of ${count} ${item} themselves${note}`
          args.giveArgs = { player, item, count: have }
        }
        const r = await tasks.give(args.giveArgs, token)
        return `${r} of ${count} asked${note}`
      }
    },
    instant: {
      // nearest blocks of a type; falls back to remembered positions when none are loaded nearby
      findblock: ({ block, max = ctx.tuning.forBlock(block === 'wood' ? 'oak_log' : block).searchRadius, count = 1 }) => {
        const bot = B()
        const list = bot.findBlocks({ matching: blockIds(block), maxDistance: max, count: Math.max(count, 10) })
        if (list.length) { memory.addResource(block, list); return list.slice(0, count).map(key).join(' ') }
        const known = memory.resources[block]
        return known && known.length ? `none loaded; remembered: ${known.slice(-count).map(p => p.join(',')).join(' ')}` : `no ${block} within ${max}`
      },
      block: ({ x, y, z }) => {
        const b = B().blockAt(v(x, y, z))
        return b ? `${b.name} ${JSON.stringify(b.getProperties())}${ctx.isProtected(b.position, 0) ? ' [protected]' : ''}` : 'not loaded'
      },
      // which tool a block wants, and whether the bot carries one
      tool: ({ block }) => {
        const bot = B()
        const b = bot.registry.blocksByName[block]
        if (!b) throw new Error(`unknown block ${block}`)
        const t = toolFor(b)
        if (!t) return `${block}: no tool needed`
        const have = bot.inventory.items().filter(i => i.name.endsWith('_' + t)).map(i => i.name)
        return `${block}: ${t}${b.harvestTools ? ' (required, no drop by hand)' : ''}; have: ${have.join(',') || 'none'}`
      }
    }
  }
}

// ================================================================ protection (the rule itself: protection.js)
function protectionCommands (ctx, actions) {
  const { memory } = ctx
  const { v } = actions

  return {
    instant: {
      // is it OK to dig here? (protected = player build or close to one)
      check: ({ x, y, z }) => ctx.isProtected(v(x, y, z)) || 'free',
      zones: () => memory.zones.map(z => `${z.name}: ${z.min.join(',')} -> ${z.max.join(',')}${z.owner ? ' (' + z.owner + ')' : ''}`).join('\n') || 'no zones',
      protect: ({ name, x, y, z, x2, y2, z2, owner }) => {
        memory.addZone({ name, owner, min: [Math.min(x, x2), Math.min(y, y2), Math.min(z, z2)], max: [Math.max(x, x2), Math.max(y, y2), Math.max(z, z2)] })
        ctx.understood()
        return `protected ${name}`
      }
    }
  }
}

// ================================================================ loading: puts the command blocks together
const BLOCKS = [buildingCommands, combatCommands, itemCommands, foodCommands, sleepCommands, smallCommands, memoryCommands, miningCommands, protectionCommands]
// in: ctx, the movement module (movement.js) → { tasks, instant } of all blocks
function loadSkills (ctx, movement) {
  const all = { tasks: {}, instant: {} }
  const hand = hands(ctx, { ...movement, goals: ctx.goals })
  Object.assign(ctx, { gained: hand.gained, takeCloseBy: hand.takeCloseBy, markOwn: hand.markOwn, makeRoom: hand.makeRoom, isOwn: hand.isOwn })
  const actions = { ...movement, fetchDrop: hand.fetchDrop }
  ctx.trapped = movement.stairs.trapped
  for (const c of [movement.commands, hand, ...BLOCKS.map(block => block(ctx, actions, all.tasks))]) {
    for (const kind of Object.keys(all)) {
      for (const [name, fn] of Object.entries(c[kind] || {})) {
        if (all.tasks[name] || all.instant[name]) throw new Error(`command ${name} is defined twice`)
        all[kind][name] = fn
      }
    }
  }
  return all
}

module.exports = { loadSkills, worldQueries, carefulDigging }
