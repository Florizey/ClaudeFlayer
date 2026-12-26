'use strict'
// Digging, mining and bringing blocks (also used for wood).
// Help and tuning: settings.js. Apply edits with `ctl.js reload`.
const { digGoal } = require('../../lib/reach')
module.exports = function (ctx, actions, tasks) {
  const { goals, sleep, memory, check, log } = ctx
  const { B, v, key, S, smartGoto, explore, reachPlayer, walkOrGiveUp, fetchDrop, stairs, digSure } = actions
  ctx.trapped = stairs.trapped // for lib/idle.js

  // ---------------------------------------------------------------- digging (protected)
  // `wood` and `log` mean any kind: see settings.js groups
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
  // rule 10: in: block, how many → throws "I need a <tool>" when the block drops nothing without it, or the job is heavy
  function needTool (name, count) {
    const b = B().registry.blocksArray.find(x => x.id === blockIds(name)[0])
    const items = B().inventory.items()
    const tool = toolFor(b)
    if (!tool) return
    const have = items.some(i => i.name.endsWith('_' + tool))
    if (b.harvestTools && !items.some(i => b.harvestTools[i.type])) throw ctx.fail(`${name} needs a ${have ? 'better ' : ''}${tool}`, { reply: { msg: 'needTool', item: `${have ? 'better ' : ''}${tool}` } })
    if (count >= S('mining').heavy && !have && tool !== 'hoe') throw ctx.fail(`${count} ${name} without a ${tool}`, { reply: { msg: 'needTool', item: tool } })
  }
  // thinkMs: plan the way no longer than this (default: movement.thinkTimeoutMs)
  async function digAt (block, token, force = false, thinkMs = 0) {
    const bot = B()
    if (!force) { const why = ctx.isProtected(block.position); if (why) throw new Error(`protected: ${why}`) }
    const usual = bot.pathfinder.thinkTimeout
    if (thinkMs) bot.pathfinder.thinkTimeout = Math.min(usual, thinkMs)
    try { await smartGoto(digGoal(goals, block.position, bot.world), token) } finally { if (thinkMs) bot.pathfinder.thinkTimeout = S('movement').thinkTimeoutMs }
    check(token)
    while (ctx.isEating()) await sleep(200)
    await digSure(block, token)
  }
  const wet = p => [[0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]].some(([x, y, z]) => { const n = B().blockAt(p.offset(x, y, z)); return ctx.isWater(n) })
  const leftLying = new WeakSet() // drops it could not get: not tried again
  const itemsNow = () => Object.values(B().entities).filter(e => e.name === 'item' && e.position && !leftLying.has(e))
  const grab = async (d, token, firstWaitMs) => { if (!await fetchDrop(d, token, firstWaitMs, S('mining').pickupWaitMs)) leftLying.add(d) }
  // right away, around one block
  async function pickUpDrops (around, token, radius = S('mining').pickupRadius) {
    await sleep(S('mining').dropSettleMs)
    for (const d of itemsNow().filter(e => e.position.distanceTo(around) < radius)) await grab(d, token, S('mining').pickupWaitMs) // a fresh drop can be picked up after half a second
  }
  // `mine` digs first and collects at the end. spots: key → { pos, at } of the dug blocks whose drops may still lie around;
  // kept in the args of the command, so a reflex in between does not lose them.
  const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)
  const belongs = (e, pos, radius) => flat(e.position, pos) < radius && e.position.y < pos.y + 2 // may have fallen far down (trees)
  // forget the spots with nothing left: picked up while walking by
  function forgetCollected (spots, radius) {
    const s = S('mining'); const items = itemsNow(); const me = B().entity.position
    for (const [k, { pos, at }] of spots) {
      if (Date.now() - at < s.dropSettleMs || flat(me, pos) > s.dropViewRadius) continue // not there yet, or too far away to know
      if (!items.some(e => belongs(e, pos, radius))) spots.delete(k)
    }
  }
  async function collectDrops (spots, token, radius) {
    if (!spots.size) return
    const s = S('mining')
    const visited = new Set()
    await sleep(s.dropSettleMs) // the last one has to land
    while (true) {
      check(token)
      forgetCollected(spots, radius)
      if (!spots.size) break
      const me = B().entity.position
      const nearest = (list, posOf) => list.sort((a, b) => posOf(a).distanceTo(me) - posOf(b).distanceTo(me))[0]
      const all = [...spots.values()]
      const d = nearest(itemsNow().filter(e => all.some(({ pos }) => belongs(e, pos, radius))), e => e.position)
      if (d) { await grab(d, token, s.oldPickupWaitMs); continue }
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
  function missedLog (args, b) {
    const t = args.tree
    log('mine', `cannot get to ${b.name} at ${key(b.position)}`)
    t.missed.push(b.position)
    if (++t.fails < S('mining').treeTries) return
    for (const p of t.logs) args.skip.add(key(p)) // the rest is out of reach too
    t.missed = []
  }
  // movement profile for one task; ignored (and not reset) once the task is no longer the current one
  function withMoves (opts, token, fn) { ctx.setMoves(opts, token); return fn().finally(() => ctx.setMoves({}, token)) }

  // some drops do not exist in every version (raw iron came with 1.17; before, the ore drops itself)
  const dropOf = block => { const d = S('mining').drops[block]; return d && B().registry.itemsByName[d] ? d : block }
  // planks: logs → planks (1 log = 4) → player. `planks` alone = whatever wood is near.
  async function bringPlanks (args, token) {
    const { player, block, count = 1 } = args
    const kind = block.replace(/_?planks$/, '')
    const carried = kind ? block : (B().inventory.items().find(i => /_planks$/.test(i.name)) || {}).name
    if (!args.giveArgs) {
      if (!args.mineArgs) {
        const log = kind ? `${kind}${/^(crimson|warped)$/.test(kind) ? '_stem' : '_log'}` : 'wood'
        const missing = Math.max(0, count - (carried ? ctx.countItem(carried) : 0))
        args.mineArgs = { block: log, max: args.max, count: Math.max(0, Math.ceil(missing / 4) - (kind ? ctx.countItem(log) : 0)) }
        args.planks = missing ? null : carried
      }
      if (args.mineArgs.count > 0) await tasks.mine(args.mineArgs, token)
      const planks = args.planks || args.mineArgs.block.replace(/_(log|stem)$/, '_planks')
      const logs = Math.min(Math.ceil((count - ctx.countItem(planks)) / 4), ctx.countItem(args.mineArgs.block))
      if (logs > 0) await tasks.craft({ item: planks, count: logs * 4 }, token) // count = planks; one log makes 4
      check(token)
      if (!ctx.countItem(planks)) throw new Error(`no ${planks} to bring`)
      args.giveArgs = { player, item: planks, count: Math.min(count, ctx.countItem(planks)) }
      args.result = { got: args.giveArgs.count, total: count }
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
    const s = S('mining').stairs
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
      const list = look(many).filter(p => !keep.has(key(p)) && !ctx.protectedCached(p) && !stairs.floods(p)).map(p => ({ p, limit: limit(p) })).filter(t => t.p.y <= t.limit + 2)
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
      if (await stairs.go(q => cells.has(key(q)), guess, token, { enough })) return true
    }
    // the ground is too shallow or wet for the full depth: one less, but still a staircase
    if (deep.y < deep.entry - 1) { deep.y++; return mineUnder(look, args, token, enough) }
    return false
  }
  const ORE = /_ore$|^ancient_debris$/
  const SIDES = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]
  const BESIDE = [[0, -2, 0], ...[[1, 0], [-1, 0], [0, 1], [0, -1]].flatMap(([x, z]) => [[x, 0, z], [x, -1, z]])]
  const allowed = new WeakSet() // args of the dig commands a player said yes to
  const answers = new WeakMap() // args of a mine command → may it take protected blocks? (the player's answer)

  return {
    // may take time; cancelled by stop, paused by reflexes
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
      async climb (args, token) {
        if (!stairs.underground() && !stairs.trapped()) return 'already in the open'
        if (!await stairs.climbOut(token)) throw new Error('found no safe way up')
        return `up at ${ctx.pos()}`
      },
      async stairs ({ depth = S('mining').stairs.depth }, token) {
        const from = stairs.feet()
        stairs.begin(from)
        if (!await stairs.go(q => q.y <= from.y - depth, q => Math.max(0, q.y - from.y + depth) * 9, token)) throw new Error(`no safe way ${depth} blocks down here`)
        return `down at ${ctx.pos()}`
      },
      // mine natural blocks only; at or near player builds only after the player's yes; never crafts tools on its own.
      // Tuning per block: settings.js, overridden by the task whose `blocks` matches (optimization/wood for logs).
      async mine (args, token) {
        return withMoves({ dig: true, scaffold: true }, token, async () => {
          const bot = B()
          let id = blockIds(args.block)
          const s = ctx.optimization.forBlock(args.block === 'wood' ? 'oak_log' : args.block)
          const radius = args.max || s.searchRadius
          const got = () => args.before !== undefined ? ctx.countItem(args.item) - args.before : 0 // really in the inventory, not just dug
          const report = text => { // what is said at the end counts what it really has
            const n = got() > 0 ? got() : args.done
            args.result = { got: Math.min(n, args.count || 1), total: args.count || 1 }
            return n < args.done ? `${text}; picked up ${n}` : text
          }
          if (args.done === undefined) args.done = 0
          const total = args.count || 1
          if (!args.skip) args.skip = new Set()
          if (!args.spots) args.spots = new Map()
          const collect = async () => {
            if (stairs.underground()) ctx.setMoves({}, token) // walk to them, dig nothing: the steps have to stay
            try { await collectDrops(args.spots, token, s.pickupRadius) } finally { ctx.setMoves({ dig: true, scaffold: true }, token) }
          }
          const dugOne = b => {
            args.done++
            args.last = b.position
            args.spots.set(key(b.position), { pos: b.position, at: Date.now() })
          }
          // back to the surface; it stays down only when a player stops it
          const goUp = async () => { if (stairs.underground()) await stairs.climbOut(token) }
          try {
            if (args.done < total) needTool(args.block, total - args.done)
            // Dug enough, but drops got lost: dig that many more. Not when nothing arrives at all (creative mode, a block without
            // a drop), and not in a player build: that yes was for the amount asked.
            const digMore = async () => {
              await collect()
              if (answers.get(args) || !(got() > (args.gotBefore || 0)) || got() >= total) return false
              if (args.last) await pickUpDrops(args.last, token, 16)
              const missing = total - got()
              if (missing <= 0) return false
              log('mine', `${missing} ${args.item} got lost, digging more`)
              args.gotBefore = got(); args.done = total - Math.min(missing, total)
              return args.done < total
            }
            while (args.done < total || await digMore()) {
              check(token)
              const look = count => bot.findBlocks({ matching: id, maxDistance: radius, count }).filter(p => !args.skip.has(key(p)))
              // wetOk: also blocks under or next to water (only after the player said yes to swimming)
              const free = (list, wetOk = ctx.swimAllowed()) => list.map(p => bot.blockAt(p)).find(bl => bl && !ctx.isProtected(bl.position) && (wetOk || !wet(bl.position)))
              let found = look(s.candidates + args.skip.size)
              if (found.length) memory.addResource(args.block, found.slice(0, 10))
              // finish the tree / vein it is on before walking to the next one
              if (s.nextNearLast && args.last) found = found.slice().sort((a, b) => a.distanceTo(args.last) - b.distanceTo(args.last))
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
              if (!b) { await collect(); await goUp() } // before it walks away or gives up
              // cutting may have opened the way to blocks it could not reach before
              if (!b && args.skip.size && args.done > (args.retriedAt || 0)) { args.retriedAt = args.done; args.skip.clear(); continue }
              if (!b && await explore(args, args.block, token)) continue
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
              needTool(b.name, 1)
              if (args.before === undefined) { args.item = args.item || dropOf(b.name); args.before = ctx.countItem(args.item) }
              if (answers.get(args) !== true && needsStairs(b)) {
                const wanted = new Set([].concat(id))
                const r = await stairs.watching(d => { if (wanted.has(d.type)) dugOne(d) }, () => mineUnder(look, args, token, () => args.done >= total)) // dirt on the way to dirt counts too
                if (!r) {
                  log('mine', `no safe staircase to ${args.block} here`)
                  await collect(); await goUp(); args.maxFeet = null
                  args.tried = args.tried || []; args.tried.push(stairs.feet())
                  const dry = args.tried.length <= S('mining').stairs.places && stairs.dryPlace(args.tried)
                  if (dry) {
                    log('mine', `trying from dry ground at ${key(dry)}`)
                    args.tried.push(dry)
                    try { await smartGoto(new goals.GoalNear(dry.x, dry.y, dry.z, 1), token) } catch (e) { check(token) }
                    continue
                  }
                  for (const p of found) args.skip.add(key(p))
                  if (await explore(args, args.block, token)) continue
                  if (!args.done) throw ctx.fail(`no safe way to ${args.block}`, { reply: { msg: 'notFound', item: args.block } })
                  return report(`mined ${args.done}/${total} ${args.block}; no safe way to more`)
                }
                forgetCollected(args.spots, s.pickupRadius)
                const [first] = args.spots.values()
                if (first && Date.now() - first.at > s.dropMaxAgeSec * 1000) await collect()
                continue
              }
              if (s.nextNearLast) b = startTree(args, b, [].concat(id))
              const near = s.nextNearLast && bot.entity.position.distanceTo(b.position) < 10 // at the tree: no way within a second means out of reach
              try { await digAt(b, token, answers.get(args) === true, near ? S('mining').treeThinkMs : 0) } catch (e) {
                if (token.cancelled) throw e
                args.skip.add(key(b.position))
                if (s.nextNearLast) missedLog(args, b)
                args.fails = (args.fails || 0) + 1
                if (args.fails > s.maxUnreachable) throw new Error(`${s.maxUnreachable} ${args.block} unreachable; mined ${args.done}/${total}`)
                continue
              }
              args.fails = 0; if (args.tree) args.tree.fails = 0
              dugOne(b)
              if (S('mining').groups[args.block]) { args.block = b.name; id = blockIds(b.name) } // stay with the first kind it got
              forgetCollected(args.spots, s.pickupRadius)
              const [oldest] = args.spots.values() // drops vanish after 5 minutes
              if (oldest && Date.now() - oldest.at > s.dropMaxAgeSec * 1000) await collect()
            }
            await goUp()
            return report(`mined ${args.done}/${total} ${args.block}`)
          } catch (e) { // tool broken, nothing reachable: still take what it dug
            if (!token.cancelled) { await collect(); await goUp() }
            throw e
          }
        })
      },
      // "bring me N <block>": mine what is missing, then hand everything over. One task, so it survives
      // reflex pauses and never stalls between the mining and the giving. item= is the dropped item when it
      // differs from the block; by default it comes from settings.js drops (stone -> cobblestone).
      async bring (args, token) {
        const { player, block, count = 1 } = args
        if (!player || !block) throw new Error('need player= and block=')
        if (/(^|_)planks$/.test(block)) return bringPlanks(args, token)
        if (!args.mineArgs) args.mineArgs = { block, item: args.item, max: args.max, count: Math.max(0, count - ctx.countItem(args.item || dropOf(block))) }
        let note = ''; let refused = null
        if (!args.giveArgs && args.mineArgs.count > 0) {
          try { await tasks.mine(args.mineArgs, token) } catch (e) {
            if (token.cancelled || (e.reply && e.reply.msg === 'needTool')) throw e
            if (e.ends) refused = e
            note = `; mining stopped early: ${e.message}`
          }
        }
        check(token)
        const item = args.item || dropOf(args.mineArgs.block)
        if (!args.giveArgs) { // kept in args: a give paused by a reflex goes on where it was
          // Climbing out of the hole may cost some of the dirt or stone it just dug: get out first, then replace that
          // (2 more, for climbing out again). Not from a player build: that yes was for the amount asked.
          const dug = ctx.countItem(item)
          if (dug && args.mineArgs.done && !args.topped) {
            await reachPlayer(player, S('movement').giveRange, token, args.reach = args.reach || {}, true)
            const now = ctx.countItem(item)
            if (now < dug && now < count && !args.mineArgs.protectedAt) {
              args.topped = true
              log('mine', `${dug - now} ${item} used for climbing, replacing it`)
              try { await tasks.mine({ block: args.mineArgs.block, item, max: args.max, count: count - now + 2, looked: true }, token) } catch (e) { check(token) }
            }
          }
          const have = Math.min(count, ctx.countItem(item))
          if (!have) throw refused || ctx.fail(`no ${item} to bring${note}`, { reply: { msg: 'notFound', item: block } })
          args.giveArgs = { player, item, count: have }
          args.result = { got: have, total: count }
        }
        const r = await tasks.give(args.giveArgs, token)
        return `${r} of ${count} asked${note}`
      }
    },
    // answer immediately
    instant: {
      // nearest blocks of a type; falls back to remembered positions when none are loaded nearby
      findblock: ({ block, max = ctx.optimization.forBlock(block === 'wood' ? 'oak_log' : block).searchRadius, count = 1 }) => {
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
      // which tool a block wants, and whether the bot carries one (for "ask for a tool" before heavy jobs)
      tool: ({ block }) => {
        const bot = B()
        const b = bot.registry.blocksByName[block]
        if (!b) throw new Error(`unknown block ${block}`)
        const t = toolFor(b)
        if (!t) return `${block}: no tool needed`
        const have = bot.inventory.items().filter(i => i.name.endsWith('_' + t)).map(i => i.name)
        return `${block}: ${t}${b.harvestTools ? ' (required, no drop by hand)' : ''}; have: ${have.join(',') || 'none'}`
      }
    },
    // seconds before the caller hears "running" (the result comes as an event)
    quickWait: { mine: 5, bring: 5 }
  }
}
