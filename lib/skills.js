'use strict'
// Skills: everything Claude can order the bot to do.
// Hot-reload after editing this file:  node static-configs/ctl.js reload   (the bot stays connected)
// How each job is tuned (distances, limits, drops, defaults) is read from optimization/ on every call.
//
// tasks   = may take time, cancelled by stop/!stop, interrupted by danger reflexes
// instant = answer immediately
module.exports = function (ctx) {
  const { goals, Vec3, sleep, log, memory, check } = ctx
  const B = () => ctx.bot
  const v = (x, y, z) => new Vec3(Number(x), Number(y), Number(z))
  const key = p => `${p.x},${p.y},${p.z}`
  const S = name => ctx.opt(name) // playbook settings, e.g. S('movement').followDistance

  // ---------------------------------------------------------------- doors and gates
  // Mineflayer's pathfinder cannot walk through doors (and would tunnel through walls instead).
  // smartGoto walks normally, and if it ends up short of the goal it goes through the nearest
  // door or gate on the way: step in front, open, walk through, close behind.
  const doorIds = () => Object.values(B().registry.blocksByName)
    .filter(b => (/_door$/.test(b.name) && b.name !== 'iron_door') || /_fence_gate$/.test(b.name)).map(b => b.id)
  function goalTarget (goal) {
    if (goal.pos) return goal.pos
    if (goal.x !== undefined) return new Vec3(goal.x, goal.y !== undefined ? goal.y : B().entity.position.y, goal.z)
    if (goal.entity) return goal.entity.position
    return null
  }
  function findDoorToward (target, used) {
    const bot = B()
    const here = bot.entity.position
    const doors = bot.findBlocks({ matching: doorIds(), maxDistance: S('movement').doorSearchRadius, count: 30 })
      .map(p => bot.blockAt(p))
      .filter(b => b && b.getProperties().half !== 'upper' && !used.has(key(b.position)))
    const score = d => here.distanceTo(d.position) + (target ? target.distanceTo(d.position) : 0)
    return doors.sort((a, b) => score(a) - score(b))[0] || null
  }
  async function passDoor (door, token) {
    const bot = B()
    const facing = door.getProperties().facing
    const axis = facing === 'north' || facing === 'south' ? [0, 1] : [1, 0]
    const c = door.position.offset(0.5, 0, 0.5)
    const side = Math.sign((bot.entity.position.x - c.x) * axis[0] + (bot.entity.position.z - c.z) * axis[1]) || 1
    const front = door.position.offset(axis[0] * side, 0, axis[1] * side)
    const behind = door.position.offset(-axis[0] * side, 0, -axis[1] * side)
    try { await bot.pathfinder.goto(new goals.GoalBlock(front.x, front.y, front.z)) } catch {}
    check(token)
    if (bot.entity.position.floored().distanceTo(front) > 1.5) return false
    const wasOpen = bot.blockAt(door.position).getProperties().open
    if (!wasOpen) { await bot.activateBlock(bot.blockAt(door.position)); await sleep(250) }
    await bot.look(Math.atan2(axis[0] * side, axis[1] * side), 0, true) // face across the doorway
    bot.setControlState('forward', true)
    const t0 = Date.now()
    while (Date.now() - t0 < 2500) {
      const p = bot.entity.position.floored()
      if (p.x === behind.x && p.z === behind.z) break
      await sleep(50)
    }
    bot.setControlState('forward', false)
    await sleep(250)
    const crossed = bot.entity.position.floored().distanceTo(behind) < 1.5
    if (crossed && !wasOpen && S('movement').closeDoorsBehind) {
      try { await bot.activateBlock(bot.blockAt(door.position)) } catch {}
    }
    log('move', `${crossed ? 'went through' : 'could not pass'} ${door.name} at ${key(door.position)}`)
    return crossed
  }
  // Walk to a goal. If short of it: go through a door on the way; if there is none, retry once
  // allowing it to step up on blocks it carries (still never next to builds), e.g. to leave a hole.
  async function smartGoto (goal, token, tries = S('movement').retries) {
    const bot = B()
    const used = new Set()
    const base = ctx.getMoves()
    let scaffolded = false
    let lastErr = null
    try {
      for (let i = 0; i <= tries; i++) {
        check(token)
        lastErr = null
        try { await bot.pathfinder.goto(goal) } catch (e) { lastErr = e }
        check(token)
        if (goal.isEnd(bot.entity.position.floored())) return
        if (i === tries) break
        const door = findDoorToward(goalTarget(goal), used)
        if (door) { used.add(key(door.position)); await passDoor(door, token); continue }
        if (scaffolded || base.scaffold || !S('movement').stepUpWhenStuck) break
        scaffolded = true
        log('move', 'stuck, retrying with step-up blocks allowed')
        ctx.setMoves({ ...base, scaffold: true }, token)
      }
    } finally { if (scaffolded) ctx.setMoves(base, token) }
    throw new Error(lastErr ? lastErr.message : 'could not reach the target')
  }

  // ---------------------------------------------------------------- digging (protected)
  async function digAt (block, token, force = false) {
    const bot = B()
    if (!force) { const why = ctx.isProtected(block.position); if (why) throw new Error(`protected: ${why}`) }
    await smartGoto(new goals.GoalLookAtBlock(block.position, bot.world, { reach: 4 }), token)
    check(token)
    while (ctx.isEating()) await sleep(200)
    const tool = bot.pathfinder.bestHarvestTool(block)
    if (tool) await bot.equip(tool, 'hand')
    check(token)
    await bot.dig(block, true)
  }
  async function pickUpDrops (around, token, radius = 5) {
    const bot = B()
    await sleep(400)
    const drops = Object.values(bot.entities).filter(e => e.name === 'item' && e.position.distanceTo(around) < radius)
    for (const d of drops) {
      check(token)
      await bot.pathfinder.goto(new goals.GoalNear(d.position.x, d.position.y, d.position.z, 1)).catch(() => {})
    }
  }
  // movement profile for one task; ignored (and not reset) once the task is no longer the current one
  function withMoves (opts, token, fn) { ctx.setMoves(opts, token); return fn().finally(() => ctx.setMoves({}, token)) }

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
  async function buildList (list, token) {
    let placed = 0; let already = 0; const failed = []; const placedAt = []
    for (let i = 0; i < list.length; i++) {
      check(token)
      const b = list[i]
      if (!ctx.countItem(b.item)) {
        const need = list.slice(i).filter(x => x.item === b.item).length
        return `placed ${placed}; stopped: out of ${b.item} (need ${need} more)`
      }
      try {
        const r = await placeOne(b.item, b.pos, token)
        if (r === 'placed') { placed++; if (placedAt.length < 8) placedAt.push(key(b.pos)) } else if (r === 'already') already++; else failed.push(`${key(b.pos)}: ${r}`)
      } catch (e) {
        if (token.cancelled) throw e
        failed.push(`${key(b.pos)}: ${e.message}`)
      }
    }
    return `placed ${placed}${placed && placed <= 8 ? ` (${placedAt.join(' ')})` : ''}, already ${already}, failed ${failed.length}${failed.length ? ': ' + failed.slice(0, 6).join('; ') : ''}`
  }
  function groundY (x, z, fromY) {
    for (let y = fromY + 8; y >= fromY - 8; y--) {
      const b = B().blockAt(new Vec3(x, y, z))
      if (b && b.boundingBox === 'block' && !/leaves|log/.test(b.name)) return y
    }
    return null
  }
  const isClear = b => b && b.boundingBox === 'empty' && !/water|lava/.test(b.name)

  // ---------------------------------------------------------------- lookups
  function resolveTarget ({ x, y, z, place, player }) {
    if (place) {
      const p = memory.places[place]
      if (!p) throw new Error(`unknown place "${place}". Known: ${Object.keys(memory.places).join(', ') || 'none'}`)
      return { pos: v(p.x, p.y, p.z), what: place }
    }
    if (player) {
      const pl = B().players[player]
      if (pl && pl.entity) return { pos: pl.entity.position.floored(), what: player }
      const seen = memory.players[player]
      if (seen) return { pos: v(...seen.pos), what: `${player} (last seen ${seen.seen.slice(11, 16)})` }
      throw new Error(`player ${player} unknown`)
    }
    if (x === undefined || z === undefined) throw new Error('need x,y,z or place= or player=')
    return { pos: v(x, y === undefined ? B().entity.position.y : y, z), what: `${x},${y},${z}` }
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
  async function tossItems (item, count) {
    const bot = B()
    ctx.invItem(item)
    let left = Math.min(count || Infinity, ctx.countItem(item))
    const want = left
    while (left > 0) {
      const stack = bot.inventory.items().find(i => i.name === item)
      if (!stack) break
      const n = Math.min(stack.count, left)
      if (n === stack.count) await bot.tossStack(stack); else await bot.toss(stack.type, null, n)
      left -= n
      await sleep(100)
    }
    return want - left
  }

  // ================================================================ tasks
  const tasks = {
    async goto (args, token) {
      const { pos, what } = resolveTarget(args)
      const range = args.range ?? (args.player ? S('movement').comeRange : S('movement').gotoRange)
      const goal = args.y === undefined && !args.place && !args.player ? new goals.GoalNearXZ(pos.x, pos.z, range) : new goals.GoalNear(pos.x, pos.y, pos.z, range)
      await smartGoto(goal, token)
      return `at ${what}: ${ctx.pos()}`
    },
    async walk ({ blocks = 5, dir }, token) {
      const bot = B()
      const d = dir ? ctx.DIRS[dir] : null
      if (dir && !d) throw new Error('dir: north/south/east/west, or omit for forward')
      const p = bot.entity.position
      const dx = d ? d[0] : -Math.sin(bot.entity.yaw); const dz = d ? d[1] : -Math.cos(bot.entity.yaw)
      await smartGoto(new goals.GoalNearXZ(Math.floor(p.x + dx * blocks) + 0.5, Math.floor(p.z + dz * blocks) + 0.5, 1), token)
      return `at ${ctx.pos()}`
    },
    async come ({ player, range = S('movement').comeRange }, token) {
      const { pos } = resolveTarget({ player })
      await smartGoto(new goals.GoalNear(pos.x, pos.y, pos.z, range), token)
      return `at ${player}`
    },
    async follow ({ player, distance = S('movement').followDistance }, token) {
      const bot = B()
      const e = ctx.playerEntity(player)
      bot.pathfinder.setGoal(new goals.GoalFollow(e, distance), true)
      while (true) {
        check(token) // stop / replaced: ends as "cancelled", which does not wake Claude
        if (!bot.players[player] || !bot.players[player].entity) return `lost ${player}`
        await sleep(500)
      }
    },
    async look ({ player, x, y, z }) {
      if (player) { const e = ctx.playerEntity(player); await B().lookAt(e.position.offset(0, e.height, 0)) } else await B().lookAt(v(x, y, z))
      return 'ok'
    },
    // bring items to a player: walk over, face them, drop
    async give ({ player, item, count }, token) {
      const { pos } = resolveTarget({ player })
      await smartGoto(new goals.GoalNear(pos.x, pos.y, pos.z, S('movement').giveRange), token)
      const e = ctx.playerEntity(player)
      await B().lookAt(e.position.offset(0, e.height * 0.5, 0), true)
      const n = await tossItems(item, count)
      return `gave ${n} ${item}`
    },
    // pick up dropped items lying around
    async collect ({ item, radius = S('items').collectRadius }, token) {
      const bot = B()
      let n = 0
      for (let i = 0; i < S('items').collectMax; i++) {
        check(token)
        const drop = bot.nearestEntity(e => e.name === 'item' && e.position.distanceTo(bot.entity.position) <= radius &&
          (!item || (e.getDroppedItem && e.getDroppedItem() && e.getDroppedItem().name === item)))
        if (!drop) break
        await bot.pathfinder.goto(new goals.GoalNear(drop.position.x, drop.position.y, drop.position.z, 1)).catch(() => {})
        await sleep(300); n++
      }
      return `collected ${n} drops. ${ctx.invText()}`
    },
    async dig ({ x, y, z, force = false }, token) {
      const b = B().blockAt(v(x, y, z))
      if (!b || b.boundingBox === 'empty') throw new Error('no block there')
      await withMoves({ dig: true }, token, () => digAt(b, token, force))
      await pickUpDrops(b.position, token)
      return `dug ${b.name}`
    },
    // mine natural blocks only; never at or near player builds; never crafts tools on its own.
    // Tuning per block: optimization/mining.js, overridden by the playbook whose `blocks` matches (wood.js for logs).
    async mine (args, token) {
      return withMoves({ dig: true, scaffold: true }, token, async () => {
        const bot = B()
        const id = ctx.blockId(args.block)
        const s = ctx.optimization.forBlock(args.block)
        const radius = args.max || s.searchRadius
        if (args.done === undefined) args.done = 0
        const total = args.count || 1
        if (!args.skip) args.skip = new Set()
        while (args.done < total) {
          check(token)
          let found = bot.findBlocks({ matching: id, maxDistance: radius, count: s.candidates })
          if (found.length) memory.addResource(args.block, found.slice(0, 10))
          // finish the tree / vein it is on before walking to the next one
          if (s.nextNearLast && args.last) found = found.slice().sort((a, b) => a.distanceTo(args.last) - b.distanceTo(args.last))
          const b = found.map(p => bot.blockAt(p)).find(bl => bl && !args.skip.has(key(bl.position)) && !ctx.isProtected(bl.position))
          if (!b) return `mined ${args.done}/${total} ${args.block}; no more unprotected ${args.block} within ${radius}`
          if (b.harvestTools && !bot.inventory.items().some(i => b.harvestTools[i.type])) throw new Error(`need a tool for ${args.block}`)
          try { await digAt(b, token) } catch (e) {
            if (token.cancelled) throw e
            args.skip.add(key(b.position))
            if (args.skip.size > s.maxUnreachable) throw new Error(`${s.maxUnreachable} ${args.block} unreachable; mined ${args.done}/${total}`)
            continue
          }
          args.done++
          args.last = b.position
          await pickUpDrops(b.position, token, s.pickupRadius)
        }
        return `mined ${args.done}/${total} ${args.block}`
      })
    },
    async place ({ item, x, y, z }, token) {
      ctx.invItem(item)
      const r = await placeOne(item, v(x, y, z), token)
      if (r !== 'placed' && r !== 'already') throw new Error(r)
      return `${item} at ${x},${y},${z}`
    },
    // blocks: [[x,y,z,item?], ...] placed in order. name= registers the build as a protected zone.
    async build ({ blocks, item, name, owner }, token) {
      if (!Array.isArray(blocks)) throw new Error('blocks must be [[x,y,z,item?], ...]')
      const list = blocks.map(b => ({ pos: v(b[0], b[1], b[2]), item: b[3] || item }))
      const out = await buildList(list, token)
      if (name) {
        const xs = list.map(b => b.pos.x); const ys = list.map(b => b.pos.y); const zs = list.map(b => b.pos.z)
        memory.addZone({ name, owner, min: [Math.min(...xs), Math.min(...ys), Math.min(...zs)], max: [Math.max(...xs), Math.max(...ys), Math.max(...zs)] })
      }
      return out
    },
    // simple box house; x,y,z = floor-level corner (lowest x and z). Registered as a protected zone + place.
    async house (args, token) {
      const { x, y, z, size, height, wall, door, doorSide, owner } = { ...S('building').house, ...args }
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
      memory.addZone({ name, owner, min: [x, y, z], max: [x + n, y + height, z + n] })
      memory.places[name] = { x: x + mid, y, z: z + mid, owner, note: `${size}x${size} ${wall} house, door ${doorSide}` }
      memory.save()
      return `${name}: ${out}`
    },
    // mobs only. Players are never attacked (rule 3). Tuning: optimization/combat.js
    async attack ({ target }, token) {
      const bot = B()
      const c = S('combat')
      if (bot.players[target] || c.neverAttack.test(target)) throw new Error('refused: players are never attacked')
      const find = () => bot.nearestEntity(e => e !== bot.entity && e.type !== 'player' && e.name === target && ctx.dist(e) < c.attackSearchRange)
      let e = find()
      if (!e) throw new Error(`no ${target} within ${c.attackSearchRange} blocks`)
      await ctx.equipWeapon()
      bot.pathfinder.setGoal(new goals.GoalFollow(e, c.chaseDistance), true)
      while (true) {
        check(token)
        e = bot.entities[e.id]
        if (!e || !e.isValid) return `${target} defeated or gone`
        if (ctx.dist(e) < c.hitRange) { await bot.lookAt(e.position.offset(0, e.height * 0.8, 0), true); bot.attack(e) }
        await sleep(c.swingMs)
      }
    },
    // "bring me N <block>": mine what is missing, then hand everything over. One task, so it survives
    // reflex pauses and never stalls between the mining and the giving. item= is the dropped item when it
    // differs from the block; by default it comes from optimization/mining.js settings.drops (stone -> cobblestone).
    async bring (args, token) {
      const { player, block, count = 1 } = args
      if (!player || !block) throw new Error('need player= and block=')
      const item = args.item || S('mining').drops[block] || block
      if (!args.mineArgs) args.mineArgs = { block, max: args.max, count: Math.max(0, count - ctx.countItem(item)) }
      let note = ''
      if (args.mineArgs.count > 0) {
        try { await tasks.mine(args.mineArgs, token) } catch (e) {
          if (token.cancelled) throw e
          note = `; mining stopped early: ${e.message}`
        }
      }
      check(token)
      const have = Math.min(count, ctx.countItem(item))
      if (!have) throw new Error(`no ${item} to bring${note}`)
      const r = await tasks.give({ player, item, count: have }, token)
      return `${r} of ${count} asked${note}`
    },
    async craft ({ item, count = 1 }, token) {
      const bot = B()
      const it = bot.registry.itemsByName[item]
      if (!it) throw new Error(`unknown item ${item}`)
      let table = null
      let recipe = bot.recipesFor(it.id, null, 1, null)[0]
      if (!recipe) {
        const radius = S('items').craftingTableSearch
        table = bot.findBlock({ matching: ctx.blockId('crafting_table'), maxDistance: radius })
        if (!table) throw new Error(`missing ingredients, or needs a crafting table (none within ${radius})`)
        recipe = bot.recipesFor(it.id, null, 1, table)[0]
        if (!recipe) throw new Error(`missing ingredients for ${item}`)
        await smartGoto(new goals.GoalNear(table.position.x, table.position.y, table.position.z, 2), token)
      }
      await bot.craft(recipe, count, table)
      return `crafted ${item}; have ${ctx.countItem(item)}`
    },
    async deposit ({ item = 'all', count, ...where }, token) {
      const bot = B()
      const chest = chestAt(where)
      await smartGoto(new goals.GoalNear(chest.position.x, chest.position.y, chest.position.z, 2), token)
      const c = await bot.openContainer(chest)
      try {
        const it = S('items')
        const items = bot.inventory.items().filter(i => item === 'all' ? !it.keepOnDeposit.test(i.name) && !(it.keepFoodOnDeposit && bot.registry.foodsByName[i.name]) : i.name === item)
        if (!items.length) throw new Error(`no ${item} to deposit`)
        let n = 0
        for (const i of items) { const k = count ? Math.min(count - n, i.count) : i.count; if (k <= 0) break; await c.deposit(i.type, null, k); n += k }
        return `deposited ${n} ${item}`
      } finally { c.close() }
    },
    async withdraw ({ item, count = 1, ...where }, token) {
      const bot = B()
      const chest = chestAt(where)
      await smartGoto(new goals.GoalNear(chest.position.x, chest.position.y, chest.position.z, 2), token)
      const c = await bot.openContainer(chest)
      try {
        const it = bot.registry.itemsByName[item]
        if (!it) throw new Error(`unknown item ${item}`)
        const have = c.containerItems().filter(i => i.type === it.id).reduce((s, i) => s + i.count, 0)
        if (!have) throw new Error(`no ${item} in that chest`)
        await c.withdraw(it.id, null, Math.min(count, have))
        return `took ${Math.min(count, have)} ${item}`
      } finally { c.close() }
    },
    async eval ({ code }, token) {
      if (!ctx.config.control.allowEval) throw new Error('eval disabled (config control.allowEval)')
      const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor
      const out = await new AsyncFunction('bot', 'ctx', 'goals', 'Vec3', 'sleep', 'token', code)(B(), ctx, goals, Vec3, sleep, token)
      return out === undefined ? 'ok' : String(typeof out === 'object' ? JSON.stringify(out) : out).slice(0, 2000)
    }
  }

  // ================================================================ instant
  const instant = {
    state: () => ctx.stateText(),
    inventory: () => ctx.invText(),
    nearby: ({ radius }) => ctx.nearbyText(radius),
    // nearest blocks of a type; falls back to remembered positions when none are loaded nearby
    findblock: ({ block, max = 64, count = 1 }) => {
      const bot = B()
      const list = bot.findBlocks({ matching: ctx.blockId(block), maxDistance: max, count: Math.max(count, 10) })
      if (list.length) { memory.addResource(block, list); return list.slice(0, count).map(key).join(' ') }
      const known = memory.resources[block]
      return known && known.length ? `none loaded; remembered: ${known.slice(-count).map(p => p.join(',')).join(' ')}` : `no ${block} within ${max}`
    },
    block: ({ x, y, z }) => {
      const b = B().blockAt(v(x, y, z))
      return b ? `${b.name} ${JSON.stringify(b.getProperties())}${ctx.isProtected(b.position, 0) ? ' [protected]' : ''}` : 'not loaded'
    },
    // which tool a block wants, and whether the bot carries one (for "ask for a tool" before heavy jobs)
    tool: ({ block }) => {
      const bot = B()
      const b = bot.registry.blocksByName[block]
      if (!b) throw new Error(`unknown block ${block}`)
      const m = /mineable\/(axe|pickaxe|shovel|hoe)/.exec(b.material || '')
      if (!m) return `${block}: no tool needed`
      const have = bot.inventory.items().filter(i => i.name.endsWith('_' + m[1])).map(i => i.name)
      return `${block}: ${m[1]}${b.harvestTools ? ' (required, no drop by hand)' : ''}; have: ${have.join(',') || 'none'}`
    },
    // is it OK to dig here? (protected = player build or close to one)
    check: ({ x, y, z }) => ctx.isProtected(v(x, y, z)) || 'free',
    findsite: (args) => {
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
        if (ok) return `site ${cx},${h + 1},${cz}`
      }
      return `no flat ${size}x${size} spot within ${radius}`
    },
    // ---- optimization playbooks: list them, or show one's brief
    playbooks: () => ctx.optimization.names().map(n => `${n}: ${ctx.optimization.get(n).about}`).join('\n'),
    playbook: ({ name }) => { const b = ctx.optimization.get(name); return [`optimization/${name}.js: ${b.about}`, ...(b.brief || [])].join('\n') },
    // ---- memory cache
    places: () => Object.entries(memory.places).map(([n, p]) => `${n}: ${p.x},${p.y},${p.z}${p.owner ? ' (' + p.owner + ')' : ''}${p.note ? ' - ' + p.note : ''}`).join('\n') || 'no places',
    zones: () => memory.zones.map(z => `${z.name}: ${z.min.join(',')} -> ${z.max.join(',')}${z.owner ? ' (' + z.owner + ')' : ''}`).join('\n') || 'no zones',
    // remember name=.. [x y z | player=..] [owner note]; with x2 y2 z2 it also becomes a protected zone
    remember: ({ name, x, y, z, player, owner, note, x2, y2, z2 }) => {
      if (!name) throw new Error('name required')
      const p = x !== undefined ? v(x, y, z) : player ? ctx.playerEntity(player).position.floored() : B().entity.position.floored()
      memory.places[name] = { x: p.x, y: p.y, z: p.z, owner, note }
      if (x2 !== undefined) memory.addZone({ name, owner, min: [Math.min(p.x, x2), Math.min(p.y, y2), Math.min(p.z, z2)], max: [Math.max(p.x, x2), Math.max(p.y, y2), Math.max(p.z, z2)] })
      memory.save()
      return `remembered ${name} at ${key(p)}${x2 !== undefined ? ' (protected zone)' : ''}`
    },
    forget: ({ name }) => { delete memory.places[name]; memory.zones = memory.zones.filter(z => z.name !== name); memory.save(); return `forgot ${name}` },
    protect: ({ name, x, y, z, x2, y2, z2, owner }) => {
      memory.addZone({ name, owner, min: [Math.min(x, x2), Math.min(y, y2), Math.min(z, z2)], max: [Math.max(x, x2), Math.max(y, y2), Math.max(z, z2)] })
      return `protected ${name}`
    },
    note: ({ text }) => { memory.notes.push(`${new Date().toISOString().slice(0, 16)} ${text}`); memory.notes = memory.notes.slice(-100); memory.save(); return 'noted' },
    notes: () => memory.notes.slice(-20).join('\n') || 'no notes',
    // ---- chat: use message keys from metadata/metadata.json (ok, done, understood, harm, unknown, confirm, protected, need, cant)
    say: args => {
      const out = args.msg ? ctx.template(args.msg, args) : args.text
      if (out == null) throw new Error(`unknown message key "${args.msg}". Keys: ${Object.keys(ctx.config.messages).join(', ')}`)
      ctx.say(out)
      const to = args.to || ctx.orderPlayer()
      if (to && ['confirm', 'protected'].includes(args.msg)) ctx.setAwaitConfirm(to)
      // a question to the player: keep the order and let that player answer without being told "busy"
      if (to && ['confirm', 'protected', 'need', 'needTool'].includes(args.msg)) ctx.setAwaitReply(to)
      // the order is over: free the bot for other players at once
      if (['harm', 'unknown', 'cant', 'notFound', 'done'].includes(args.msg)) ctx.endOrder(`said ${args.msg}`)
      return 'sent'
    },
    // current order (whose task the bot is working on); free = the order is finished, accept new ones
    order: () => ctx.orderText(),
    free: () => { ctx.endOrder('freed by Claude'); return 'free' },
    chat: ({ text }) => { ctx.say(text); return 'sent' },
    // a player's stop: stop everything and stay put (no idle following) until the next order
    stop: () => { ctx.stopAll('stop command', true); return 'stopped; idle paused until next order' },
    idle: ({ on = true }) => `idle ${ctx.setIdle(on === true || on === 'on') ? 'on' : 'off'}`,
    equip: async ({ item, dest = 'hand' }) => { await B().equip(ctx.invItem(item), dest); return `equipped ${item}` },
    drop: async ({ item, count }) => {
      if (item === 'all') { for (const i of B().inventory.items()) await B().tossStack(i); return 'dropped all' }
      return `dropped ${await tossItems(item, count)} ${item}`
    },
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

  return { tasks, instant, quickWait: { follow: 1, attack: 3, mine: 5, bring: 5 } }
}
