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

  // ---------------------------------------------------------------- searching and finding players
  // in: args of a task that found nothing → out: true after moving on (look again), false when all steps are used.
  // Walks away from players, their places, their builds and where it already looked; without any, in a random direction. The step count is
  // kept in args, so a task restarted after a reflex goes on counting.
  async function explore (args, what, token) {
    const bot = B()
    const s = S('movement').explore
    args.exploreStep = args.exploreStep || 0
    if (args.exploreStep >= s.steps) return false
    args.exploreStep++
    log('search', `no ${what} here, looking further (${args.exploreStep}/${s.steps})`)
    const from = bot.entity.position.clone()
    const visited = args.exploreVisited = args.exploreVisited || [] // never back to where it already looked
    const avoid = [
      ...visited,
      ...Object.keys(bot.players).filter(n => n !== bot.username).map(n => bot.players[n].entity ? bot.players[n].entity.position : memory.players[n] && v(...memory.players[n].pos)),
      ...Object.values(memory.places).map(p => v(p.x, p.y, p.z)),
      ...memory.zones.map(z => v((z.min[0] + z.max[0]) / 2, from.y, (z.min[2] + z.max[2]) / 2)),
      ...[...memory.playerBlocks].slice(-200).map(k => v(...k.split(',')))
    ].filter(Boolean)
    visited.push(from)
    let ax = 0; let az = 0 // sum of the pushes away from each of them, the nearest pushes most
    for (const p of avoid) { const dx = from.x - p.x; const dz = from.z - p.z; const d2 = Math.max(1, dx * dx + dz * dz); ax += dx / d2; az += dz / d2 }
    const known = Math.hypot(ax, az) > 1e-6
    for (let i = 1; i <= 3; i++) { // blocked: try again, less strict about the direction each time
      const angle = known ? Math.atan2(az, ax) + (Math.random() - 0.5) * (Math.PI * 2 / 3) * i : Math.random() * Math.PI * 2
      const goal = new goals.GoalNearXZ(Math.floor(from.x + Math.cos(angle) * s.blocks), Math.floor(from.z + Math.sin(angle) * s.blocks), 1)
      const walk = bot.pathfinder.goto(goal).catch(() => {})
      let timer
      await Promise.race([walk, new Promise(resolve => { timer = setTimeout(resolve, s.walkTimeoutMs) })])
      clearTimeout(timer)
      check(token)
      if (bot.entity.position.distanceTo(from) >= s.blocks / 2) break
      ctx.stopMotion()
    }
    await sleep(s.lookMs) // the server sends the new surroundings
    check(token)
    return true
  }
  // in: player → out: their entity, with the bot next to them. Not in view: go where they were last seen; still not
  // there: ask them to come closer (once) and wait until they show up. st remembers this across a reflex.
  async function reachPlayer (player, range, token, st = {}) {
    const bot = B()
    for (let near = 0; ;) {
      check(token)
      const pl = bot.players[player]
      if (!pl) throw Object.assign(new Error(`player ${player} is not on the server`), { final: true })
      if (pl.entity) {
        st.returned = st.said = false
        const p = pl.entity.position.floored()
        await smartGoto(new goals.GoalNear(p.x, p.y, p.z, range), token)
        // they may have walked on meanwhile
        if (pl.entity && (ctx.dist(pl.entity) <= range + 1.5 || ++near >= S('movement').reachTries)) return pl.entity
        continue
      }
      if (!st.returned) {
        const seen = memory.players[player]
        if (seen && (!seen.dim || seen.dim === bot.game.dimension)) {
          log('move', `${player} is not in view, going to where they were last seen (${seen.pos.join(',')})`)
          try { await smartGoto(new goals.GoalNear(...seen.pos, 3), token) } catch (e) { check(token) }
        }
        st.returned = true
        continue
      }
      if (!st.said) { st.said = true; ctx.say(ctx.template('lost')); log('move', `cannot find ${player}, waiting for them`) }
      await sleep(500)
    }
  }

  return { B, v, key, S, smartGoto, resolveTarget, explore, reachPlayer }
}
