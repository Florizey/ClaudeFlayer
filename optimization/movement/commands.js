'use strict'
// Going places, coming to and following players.
// What each command does for Claude: guide.md. Tuning: settings.js. Apply edits with `ctl.js reload`.
module.exports = function (ctx, actions) {
  const { goals, sleep, check } = ctx
  const { B, v, S, smartGoto, resolveTarget } = actions

  return {
    // may take time; cancelled by stop, paused by reflexes
    tasks: {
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
      }
    },
    // seconds before the caller hears "running" (the result comes as an event)
    quickWait: { follow: 1 }
  }
}
