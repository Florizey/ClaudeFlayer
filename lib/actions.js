'use strict'
// Actions several tasks share: walking (with doors) and finding the target of a command.
// Used by optimization/<task>/commands.js.
for (const f of ['./reach', './dig', './stairs']) delete require.cache[require.resolve(f)] // `ctl.js reload` loads this file again, they have to follow
const { throwGoal } = require('./reach')
module.exports = function (ctx) {
  const { goals, Vec3, sleep, log, memory, check } = ctx
  const B = () => ctx.bot
  const v = (x, y, z) => new Vec3(Number(x), Number(y), Number(z))
  const key = p => `${p.x},${p.y},${p.z}`
  const S = name => ctx.opt(name) // playbook settings, e.g. S('movement').followDistance
  const digSure = require('./dig')(ctx, S)
  const stairs = require('./stairs')(ctx, S, digSure)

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
  // The pathfinder can stop for good without saying so, mostly in a hole the bot just dug: its walk never ends.
  // in: goal → out: true when the walk ended (there or not), false when the bot stood still for movement.stallSec.
  async function walkUnlessStalled (goal, token) {
    const bot = B()
    const limit = S('movement').stallSec * 1000
    let walking = true; let failed = null
    const walk = bot.pathfinder.goto(goal).catch(e => { failed = e }).then(() => { walking = false })
    let at = Date.now(); let from = bot.entity.position.clone()
    while (walking) {
      await Promise.race([walk, sleep(100)])
      const busy = (bot.pathfinder.isMining && bot.pathfinder.isMining()) || ctx.isEating() // hard blocks take long
      if (busy || bot.entity.position.distanceTo(from) > 0.8) { at = Date.now(); from = bot.entity.position.clone() }
      if (walking && !token.cancelled && Date.now() - at > limit) { ctx.stopMotion(); await walk; return false }
    }
    if (failed) throw failed
    return true
  }
  // Step onto a block next to it, the same height or one up: from there a new route works.
  async function stepAside (token) {
    const bot = B()
    const here = bot.entity.position.floored()
    const open = p => { const b = bot.blockAt(p); return !!b && b.boundingBox === 'empty' && !/lava|fire/.test(b.name) }
    for (const up of [1, 0]) {
      for (const [dx, dz] of [[0, -1], [1, 0], [0, 1], [-1, 0]]) {
        const p = here.offset(dx, up, dz)
        const floor = bot.blockAt(p.offset(0, -1, 0))
        if (!open(p) || !open(p.offset(0, 1, 0)) || !floor || floor.boundingBox !== 'block' || /magma|cactus/.test(floor.name)) continue
        const t = setTimeout(() => { if (!token.cancelled) ctx.stopMotion() }, 2500)
        try { await bot.pathfinder.goto(new goals.GoalBlock(p.x, p.y, p.z)) } catch {} finally { clearTimeout(t) }
        check(token)
        if (!bot.entity.position.floored().equals(here)) return
      }
    }
  }
  // Walk to a goal. If short of it: go through a door on the way; if there is none, retry once
  // allowing it to step up on blocks it carries (still never next to builds), e.g. to leave a hole.
  async function smartGoto (goal, token, tries = S('movement').retries) {
    const bot = B()
    const used = new Set()
    const base = ctx.getMoves()
    let scaffolded = false
    let lastErr = null
    let stalls = 0; let climbed = false
    // still down where it mined: first back up the way it came, unless the goal is down there too
    const target = goalTarget(goal)
    if (stairs.underground() && !(target && target.y < stairs.route().entry[1] - 1)) await stairs.climbOut(token)
    // in a hole or cave: dig a staircase out instead of piling up blocks
    const getOut = async () => {
      if (climbed || (target && target.y < bot.entity.position.y - 1) || !stairs.trapped()) return false
      climbed = true
      return stairs.climbOut(token)
    }
    try {
      for (let i = 0; i <= tries; i++) {
        check(token)
        lastErr = null
        let ended = true
        try { ended = await walkUnlessStalled(goal, token) } catch (e) { lastErr = e }
        check(token)
        if (!ended && !goal.isEnd(bot.entity.position.floored())) {
          log('move', `stood still at ${key(bot.entity.position.floored())}, stepping aside and trying again`)
          if (await getOut()) { i--; continue }
          if (++stalls > S('movement').stallTries) throw new Error('stuck, could not get away')
          await stepAside(token)
          i--; continue
        }
        if (goal.isEnd(bot.entity.position.floored())) return
        if (await getOut()) { i--; continue }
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

  // ---------------------------------------------------------------- picking up
  // Walk towards something that may be unreachable: gives up after items.dropGiveUpSec without getting any closer.
  // posOf: () → where it is now. clock: pass the same object to keep counting over several walks to one target.
  async function walkOrGiveUp (goal, posOf, token, clock = {}) {
    const bot = B()
    const limit = S('items').dropGiveUpSec * 1000
    let walking = true
    const walk = bot.pathfinder.goto(goal).catch(() => {}).then(() => { walking = false })
    if (clock.at === undefined) Object.assign(clock, { at: Date.now(), best: Infinity })
    while (walking) {
      await Promise.race([walk, sleep(100)])
      const d = bot.entity.position.distanceTo(posOf())
      if (d < clock.best - 0.5) Object.assign(clock, { at: Date.now(), best: d })
      if (walking && !token.cancelled && Date.now() - clock.at > limit) { ctx.stopMotion(); await walk; return false }
    }
    check(token)
    return true
  }
  // in: an item on the ground → out: true once it is picked up (or gone), false: skip it.
  // Close by is mostly enough; if it still lies there after nearMs, step onto it and wait onMs.
  async function fetchDrop (d, token, nearMs, onMs) {
    const clock = {}
    for (const [near, waitMs] of [[1, nearMs], [0, onMs]]) {
      check(token)
      if (!d.isValid) return true
      const p = d.position
      if (!await walkOrGiveUp(new goals.GoalNear(p.x, p.y, p.z, near), () => d.position, token, clock)) break
      for (let t = 0; t < waitMs && d.isValid; t += 100) await sleep(100)
    }
    if (d.isValid) log('items', `could not get the drop at ${key(d.position.floored())}, skipping it`)
    return !d.isValid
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

  // ---------------------------------------------------------------- a player's base
  // place=base / "my base": the base of the player (player=, else whose order it is), from memory.bases, else a saved
  // place of theirs named base/home/house, else the bot asks "Where is your base located?" and saves the answer.
  const isBase = place => typeof place === 'string' && S('movement').base.names.test(place.trim())
  async function baseOf (player, token) {
    if (!player) throw new Error('whose base? give player=')
    if (memory.bases[player]) return memory.bases[player]
    const named = Object.entries(memory.places).find(([n, p]) => p.owner === player && /\b(base|home|house)\b/i.test(n)) ||
      Object.entries(memory.places).find(([n]) => n.toLowerCase() === `${player.toLowerCase()} base`)
    if (named) return saveBase(player, [named[1].x, named[1].y, named[1].z], `saved place "${named[0]}"`)
    if (!ctx.hasOrder()) throw new Error(`the base of ${player} is not known`)
    const text = await ctx.askText('whereBase', token, S('movement').base.answerSec)
    check(token)
    if (text === null) throw new Error('no answer where the base is')
    const pos = whereFrom(text, player)
    if (!pos) throw ctx.fail(`could not tell where the base is from "${text}"`, { reply: { msg: 'cant' } })
    return saveBase(player, pos, `told: ${text}`)
  }
  // "100 64 -200", "100 -200" (no height), "here" (where the player stands), or the name of a saved place
  function whereFrom (text, player) {
    const n = (text.match(/-?\d+(\.\d+)?/g) || []).map(Number)
    if (n.length >= 3) return n.slice(0, 3).map(Math.floor)
    if (n.length === 2) return [Math.floor(n[0]), null, Math.floor(n[1])]
    if (S('movement').base.here.test(text)) { const pl = B().players[player]; if (pl && pl.entity) return pl.entity.position.floored().toArray() }
    const name = Object.keys(memory.places).find(k => text.toLowerCase().includes(k.toLowerCase()))
    if (name) { const p = memory.places[name]; return [p.x, p.y, p.z] }
    return null
  }
  function saveBase (player, pos, how) {
    memory.bases[player] = { pos, at: new Date().toISOString(), objects: {}, full: {} }
    memory.save(); log('memory', `base of ${player}: ${pos.map(c => c ?? '?').join(' ')} (${how})`)
    return memory.bases[player]
  }
  // walk into the base (doors, holes and water are the walking code's business), then note what is there
  async function goToBase (base, token) {
    const s = S('movement').base
    const [x, y, z] = base.pos
    const here = B().entity.position
    if (Math.hypot(here.x - x, here.z - z) > s.arriveRange) {
      await smartGoto(y === null ? new goals.GoalNearXZ(x, z, s.arriveRange) : new goals.GoalNear(x, y, z, s.arriveRange), token)
    }
    if (y === null) { base.pos = [x, B().entity.position.floored().y, z]; memory.save() } // learned the height
    scanBase(base)
  }
  // important objects of the base, saved: chests (also full ones), doors, beds, crafting tables, furnaces
  function scanBase (base) {
    const bot = B(); const s = S('movement').base
    const objects = {}
    for (const [kind, re] of Object.entries(s.objects)) {
      const ids = Object.values(bot.registry.blocksByName).filter(b => re.test(b.name)).map(b => b.id)
      const found = bot.findBlocks({ matching: ids, maxDistance: s.radius, count: s.maxEach })
      if (found.length) objects[kind] = found.map(p => [p.x, p.y, p.z])
    }
    base.objects = objects; base.scanned = new Date().toISOString(); memory.save()
    log('memory', `base: ${Object.entries(objects).map(([k, l]) => `${l.length} ${k}`).join(', ') || 'nothing special'}`)
    return objects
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
  // throwing: stand where items can be thrown to them (lib/reach.js); no such place: just close by.
  async function reachPlayer (player, range, token, st = {}, throwing = false) {
    const bot = B()
    for (let near = 0; ;) {
      check(token)
      const pl = bot.players[player]
      if (!pl) throw Object.assign(new Error(`player ${player} is not on the server`), { final: true })
      if (pl.entity) {
        st.returned = st.said = false
        const p = pl.entity.position.floored()
        if (throwing) {
          const far = S('items').handover.throwDistance
          let ground = p.y // they may be jumping or flying
          for (let i = 0; i < 4 && (bot.blockAt(v(p.x, ground - 1, p.z)) || {}).boundingBox === 'empty'; i++) ground--
          try {
            await smartGoto(throwGoal(goals, pl.entity.position.clone(), ground, far), token)
            if (pl.entity && (Math.abs(ctx.dist(pl.entity) - far) <= 1.2 || ++near >= S('movement').reachTries)) return pl.entity
            continue
          } catch (e) { check(token); log('move', `no good place to throw to ${player}, going close instead`) }
          if (!pl.entity) continue
        }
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

  return { B, v, key, S, smartGoto, resolveTarget, explore, reachPlayer, walkOrGiveUp, fetchDrop, isBase, baseOf, goToBase, scanBase, stairs, digSure }
}
