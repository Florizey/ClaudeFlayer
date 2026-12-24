'use strict'
// Actions several tasks share: walking (with doors) and finding the target of a command.
// Used by optimization/<task>/commands.js.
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

  return { B, v, key, S, smartGoto, resolveTarget }
}
