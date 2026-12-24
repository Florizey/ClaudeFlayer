'use strict'
// Attacking mobs. Fighting back and defending players is automatic (lib/reflexes.js).
// What each command does for Claude: guide.md. Tuning: settings.js. Apply edits with `ctl.js reload`.
module.exports = function (ctx, actions) {
  const { goals, sleep, check } = ctx
  const { B, S } = actions

  return {
    // may take time; cancelled by stop, paused by reflexes
    tasks: {
      // mobs only. Players are never attacked (rule 3). Tuning: settings.js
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
      }
    },
    // seconds before the caller hears "running" (the result comes as an event)
    quickWait: { attack: 3 }
  }
}
