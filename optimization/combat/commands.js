'use strict'
// Attacking mobs. Fighting back and defending players is automatic (lib/reflexes.js).
// Help and tuning: settings.js. Apply edits with `ctl.js reload`.
module.exports = function (ctx, actions, tasks) {
  const { goals, sleep, check, log } = ctx
  const { B, S, explore } = actions

  async function killOne (args, token) {
    const { target } = args
    const bot = B()
    const c = S('combat')
    if (bot.players[target] || c.neverAttack.test(target)) throw ctx.fail('refused: players are never attacked', { reply: { msg: 'harm' } })
    if (!bot.registry.entitiesByName[target]) throw new Error(`unknown mob ${target}`)
    const skip = args.unreachable = args.unreachable || new Set() // ids of mobs it could not get to
    const find = () => bot.nearestEntity(e => e !== bot.entity && e.type !== 'player' && e.name === target && !skip.has(e.id) && ctx.dist(e) < c.attackSearchRange)
    let e = find()
    while (!e && await explore(args, target, token)) e = find()
    if (!e && skip.size) throw ctx.fail(`could not get to any ${target} (${skip.size} tried)`, { reply: { msg: 'cant' } })
    if (!e) throw ctx.fail(`no ${target} within ${c.attackSearchRange} blocks, searched further ${args.exploreStep} times`, { reply: { msg: 'notFound', item: target } })
    await ctx.equipWeapon()
    bot.pathfinder.setGoal(new goals.GoalFollow(e, c.chaseDistance), true)
    // gave up on when it gets no closer and lands no hit for a while: then the next one (it used to follow it until the order timed out)
    let best = Infinity; let progressAt = Date.now()
    while (true) {
      check(token)
      const id = e.id
      e = bot.entities[id]
      if (!e || !e.isValid) return
      const d = ctx.dist(e)
      if (d < best - 1) { best = d; progressAt = Date.now() }
      if (d < c.hitRange) { await ctx.hit(e); progressAt = Date.now() } // no sword sweep next to a player
      if (Date.now() - progressAt > c.chaseGiveUpSec * 1000) {
        skip.add(id); bot.pathfinder.setGoal(null)
        log('combat', `could not get to the ${target} at ${e.position.floored()} in ${c.chaseGiveUpSec}s, trying another`)
        return killOne(args, token)
      }
      await sleep(c.swingMs)
    }
  }

  return {
    // may take time; cancelled by stop, paused by reflexes
    tasks: {
      // in: { target, count } → out: that many killed. Mobs only, players are never attacked (rule 3).
      async attack (args, token) {
        if (S('combat').aquatic.test(args.target)) await ctx.requireSwim(token)
        while ((args.done = args.done || 0) < (args.count || 1)) { await killOne(args, token); args.done++ }
        return `${args.done} ${args.target} defeated or gone`
      },
      // in: { target, count, player, item } → out: killed, drops collected and handed over (item: default its meat)
      async hunt (args, token) {
        const { target, count = 1, player } = args
        const item = args.item || S('combat').meat[target]
        if (!player) throw new Error('need player=')
        if (!item) throw new Error(`what does ${target} drop? give item=`)
        if (S('combat').aquatic.test(target)) await ctx.requireSwim(token)
        if (args.before === undefined) { args.before = ctx.countItem(item); args.done = 0 }
        let note = ''
        while (!args.giveArgs && args.done < count) {
          try { await killOne(args, token) } catch (e) {
            if (!args.done || !e.reply) throw e
            args.result = { got: args.done, total: count }
            note = `; only ${args.done} of ${count} ${target} found`; break
          }
          args.done++
          await sleep(S('combat').dropDelayMs)
          await tasks.collect({ item }, token)
        }
        if (!args.giveArgs) {
          const got = ctx.countItem(item) - args.before
          if (got <= 0) throw ctx.fail(`${target} dropped no ${item}`, { reply: { msg: 'notFound', item } })
          args.giveArgs = { player, item, count: got }
        }
        return `${await tasks.give(args.giveArgs, token)}${note}`
      }
    },
    // seconds before the caller hears "running" (the result comes as an event)
    quickWait: { attack: 3, hunt: 3 }
  }
}
