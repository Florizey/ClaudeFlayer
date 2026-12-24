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

  async function tick () {
    const bot = B()
    if (!ctx.spawned() || !enabled || paused || ctx.task() || ctx.reflex() || ctx.isEating()) { active = false; following = null; return }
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
          const p = ctx.nearestPlayer(a.range || 48)
          if (!p) { following = null; continue }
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
    onOrder: () => { active = false; paused = false }, // a new order ends the pause
    setEnabled: on => { enabled = on; paused = false; return enabled },
    reset: () => { patrolIndex = 0; following = null }, // idle settings changed
    status: () => active ? 'running' : !enabled ? 'off' : paused ? 'paused (stopped by player)' : 'waiting'
  }
}
