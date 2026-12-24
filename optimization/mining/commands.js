'use strict'
// Digging, mining and bringing blocks (also used for wood).
// What each command does for Claude: guide.md. Tuning: settings.js. Apply edits with `ctl.js reload`.
module.exports = function (ctx, actions, tasks) {
  const { goals, sleep, memory, check } = ctx
  const { B, v, key, S, smartGoto } = actions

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

  return {
    // may take time; cancelled by stop, paused by reflexes
    tasks: {
      async dig ({ x, y, z, force = false }, token) {
        const b = B().blockAt(v(x, y, z))
        if (!b || b.boundingBox === 'empty') throw new Error('no block there')
        await withMoves({ dig: true }, token, () => digAt(b, token, force))
        await pickUpDrops(b.position, token)
        return `dug ${b.name}`
      },
      // mine natural blocks only; never at or near player builds; never crafts tools on its own.
      // Tuning per block: settings.js, overridden by the task whose `blocks` matches (optimization/wood for logs).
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
      // "bring me N <block>": mine what is missing, then hand everything over. One task, so it survives
      // reflex pauses and never stalls between the mining and the giving. item= is the dropped item when it
      // differs from the block; by default it comes from settings.js drops (stone -> cobblestone).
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
      }
    },
    // answer immediately
    instant: {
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
      }
    },
    // seconds before the caller hears "running" (the result comes as an event)
    quickWait: { mine: 5, bring: 5 }
  }
}
