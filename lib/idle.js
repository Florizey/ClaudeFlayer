'use strict'
// Idle behaviour: what the bot does when it has no task (optimization/idle/settings.js).
// A player's stop pauses it until the next order; `idle on=false` turns it off.
module.exports = function (ctx) {
  const { goals, Vec3, log } = ctx
  const B = () => ctx.bot
  let enabled = true
  let paused = false
  let active = false
  let busy = false
  let following = null
  let patrolIndex = 0
  let still = null // following, but not getting anywhere since: { pos, t }
  let lost = null // no player in view: { target, movedAt, said }

  // After an order the bot may be far away: go to where that player was last seen; not there: ask them to come
  // closer (once). The tick keeps looking, and reflexes keep defending the bot meanwhile.
  function seekPlayer (bot) {
    const name = ctx.lastOrderPlayer()
    if (!name || !bot.players[name]) return
    if (!lost) {
      const seen = ctx.memory.players[name]
      lost = { target: seen && (!seen.dim || seen.dim === bot.game.dimension) ? new Vec3(...seen.pos) : null, movedAt: Date.now(), said: false }
      log('idle', `${name} is not in view${lost.target ? `, going to where they were last seen (${seen.pos.join(',')})` : ''}`)
      if (lost.target) { bot.pathfinder.setGoal(new goals.GoalNear(lost.target.x, lost.target.y, lost.target.z, 3)); return }
    }
    if (lost.said) return
    if (bot.pathfinder.isMoving()) lost.movedAt = Date.now()
    const there = !lost.target || bot.entity.position.distanceTo(lost.target) < 5
    if (there || Date.now() - lost.movedAt > 8000) { lost.said = true; ctx.say(ctx.template('lost')) }
  }

  async function tick () {
    const bot = B()
    if (!ctx.spawned() || !enabled || paused || ctx.task() || ctx.reflex() || ctx.isEating()) { if (lost && !lost.said) lost = null; active = false; following = null; return }
    const cfg = ctx.opt('idle')
    if (Date.now() - ctx.lastCommandAt() < (cfg.startAfterSeconds || 30) * 1000) return
    if (!active) { active = true; log('idle', 'idle actions started') }
    if (busy) return
    busy = true
    try {
      let moved = false
      for (const a of cfg.actions || []) {
        if (a.type === 'followNearestPlayer' && !moved) {
          moved = true
          const p = ctx.nearestPlayer(a.range || cfg.followRange || 48)
          if (!p) { following = null; seekPlayer(bot); continue }
          lost = null
          // fallen into a hole or cave: it cannot follow, so it digs a staircase up
          if (following !== p.id || ctx.dist(p) < (a.distance || 3) + 3 || !still || still.pos.distanceTo(bot.entity.position) > 1) still = { pos: bot.entity.position.clone(), t: Date.now() }
          else if (Date.now() - still.t > (cfg.climbAfterSeconds || 8) * 1000) { still = null; following = null; if (ctx.trapped()) { ctx.startTask('climb'); return } }
          if (following !== p.id) { following = p.id; bot.pathfinder.setGoal(new goals.GoalFollow(p, a.distance || 3), true) }
        } else if (a.type === 'lookAtNearestPlayer' && !bot.pathfinder.isMoving()) {
          const p = ctx.nearestPlayer(a.range || 16)
          if (p) await bot.lookAt(p.position.offset(0, p.height, 0))
        } else if (a.type === 'stayNear' && !moved) {
          moved = true
          const p = bot.players[a.player] && bot.players[a.player].entity
          if (p && ctx.dist(p) > (a.distance || 5) && !bot.pathfinder.isMoving()) bot.pathfinder.setGoal(new goals.GoalNear(p.position.x, p.position.y, p.position.z, Math.max(1, (a.distance || 5) - 2)))
        } else if (a.type === 'patrol' && !moved && Array.isArray(a.points) && a.points.length) {
          moved = true
          if (!bot.pathfinder.isMoving()) {
            const [x, y, z] = a.points[patrolIndex % a.points.length]
            if (bot.entity.position.distanceTo(new Vec3(x, y, z)) < 2) patrolIndex++
            const [nx, ny, nz] = a.points[patrolIndex % a.points.length]
            bot.pathfinder.setGoal(new goals.GoalNear(nx, ny, nz, 1))
          }
        } else if (a.type === 'standStill') moved = true
      }
    } finally { busy = false }
  }

  return {
    tick,
    pause: () => { paused = true }, // a player said stop: stay put until the next order
    onOrder: () => { active = false; paused = false; lost = null }, // a new order ends the pause
    setEnabled: on => { enabled = on; paused = false; return enabled },
    reset: () => { patrolIndex = 0; following = null }, // idle settings changed
    status: () => active ? 'running' : !enabled ? 'off' : paused ? 'paused (stopped by player)' : 'waiting'
  }
}
