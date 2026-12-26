'use strict'
// Digging, mining and bringing blocks (also used for wood).
// Help and tuning: settings.js. Apply edits with `ctl.js reload`.
const { digGoal } = require('../../lib/reach')
module.exports = function (ctx, actions, tasks) {
  const { goals, sleep, memory, check, log } = ctx
  const { B, v, key, S, smartGoto, explore, reachPlayer, walkOrGiveUp, fetchDrop } = actions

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
  async function digAt (block, token, force = false) {
    const bot = B()
    if (!force) { const why = ctx.isProtected(block.position); if (why) throw new Error(`protected: ${why}`) }
    await smartGoto(digGoal(goals, block.position, bot.world), token)
    check(token)
    while (ctx.isEating()) await sleep(200)
    const tool = bot.pathfinder.bestHarvestTool(block)
    if (tool) await bot.equip(tool, 'hand')
    check(token)
    await bot.dig(block, true)
  }
  const wet = p => [[0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]].some(([x, y, z]) => { const n = B().blockAt(p.offset(x, y, z)); return n && /^(water|bubble_column)$/.test(n.name) })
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
          const collect = () => collectDrops(args.spots, token, s.pickupRadius)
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
              let b = free(found)
              if (!b && found.length >= s.candidates) b = free(look(s.candidatesMax))
              const wetOnly = !b && !ctx.swimAllowed() && free(look(s.candidatesMax), true) // reachable only through water
              if (!b && found.length && !wetOnly) {
                args.protectedAt = args.protectedAt || found[0]
                if (answers.get(args)) b = bot.blockAt(found[0])
              }
              if (!b) await collect() // before it walks away or gives up
              // cutting may have opened the way to blocks it could not reach before
              if (!b && args.skip.size && args.done > (args.retriedAt || 0)) { args.retriedAt = args.done; args.skip.clear(); continue }
              if (!b && await explore(args, args.block, token)) continue
              // only in the water, also further away: the player decides (the swim question), once per order
              if (!b && wetOnly) { if (!ctx.hasOrder()) { b = wetOnly } else { await ctx.requireSwim(token); continue } }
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
              try { await digAt(b, token, answers.get(args) === true) } catch (e) {
                if (token.cancelled) throw e
                args.skip.add(key(b.position))
                if (args.skip.size > s.maxUnreachable) throw new Error(`${s.maxUnreachable} ${args.block} unreachable; mined ${args.done}/${total}`)
                continue
              }
              args.done++
              if (S('mining').groups[args.block]) { args.block = b.name; id = blockIds(b.name) } // stay with the first kind it got
              args.last = b.position
              args.spots.set(key(b.position), { pos: b.position, at: Date.now() })
              forgetCollected(args.spots, s.pickupRadius)
              const [oldest] = args.spots.values() // drops vanish after 5 minutes
              if (oldest && Date.now() - oldest.at > s.dropMaxAgeSec * 1000) await collect()
            }
            return report(`mined ${args.done}/${total} ${args.block}`)
          } catch (e) { // tool broken, nothing reachable: still take what it dug
            if (!token.cancelled) await collect()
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
              try { await tasks.mine({ block: args.mineArgs.block, item, max: args.max, count: count - now + 2 }, token) } catch (e) { check(token) }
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
