'use strict'
// Going places, coming to and following players.
// Help and tuning: settings.js. Apply edits with `ctl.js reload`.
module.exports = function (ctx, actions) {
  const { goals, sleep, check } = ctx
  const { B, v, S, smartGoto, resolveTarget, reachPlayer, isBase, baseOf, goToBase } = actions

  // a walk that fails is tried once more before it is reported
  const twice = async (walk, token) => { try { return await walk() } catch (e) { check(token); if (e.final) throw e; await sleep(500); return walk() } }

  return {
    // may take time; cancelled by stop, paused by reflexes
    tasks: {
      async goto (args, token) {
        if (isBase(args.place)) { const base = await baseOf(args.player || ctx.orderPlayer(), token); await goToBase(base, token); return `at the base of ${args.player || ctx.orderPlayer()}: ${ctx.pos()}` }
        if (args.player) { await twice(() => reachPlayer(args.player, args.range ?? S('movement').comeRange, token, args.reach = args.reach || {}), token); return `at ${args.player}: ${ctx.pos()}` }
        const { pos, what } = resolveTarget(args)
        const range = args.range ?? S('movement').gotoRange
        const goal = args.y === undefined && !args.place ? new goals.GoalNearXZ(pos.x, pos.z, range) : new goals.GoalNear(pos.x, pos.y, pos.z, range)
        await twice(() => smartGoto(goal, token), token)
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
      async come (args, token) {
        const { player, range = S('movement').comeRange } = args
        await twice(() => reachPlayer(player, range, token, args.reach = args.reach || {}), token)
        return `at ${player}`
      },
      async follow (args, token) {
        const { player, distance = S('movement').followDistance } = args
        const bot = B()
        const e = bot.players[player] && bot.players[player].entity ? ctx.playerEntity(player) : await reachPlayer(player, distance, token, args.reach = args.reach || {})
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
      }
    },
    // seconds before the caller hears "running" (the result comes as an event)
    quickWait: { follow: 1 }
  }
}
