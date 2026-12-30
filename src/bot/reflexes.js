'use strict'
// What the bot does by itself, without an order: fighting back, running from creepers, escaping lava and water, eating, armor, following when idle.
// Numbers: src/config/tuning.js combat, food, equipment, idle; movement.js dangers. Boats: movement.js.

// ================================================================ reflexes: fight back, defend players, retreat, run from creepers, escape lava and fire, get air, get out of water, eat, wear armor.
// A reflex pauses the running task (ctx.beginReflex) and resumes it when it ends (ctx.endReflex)
function createReflexes (ctx) {
  const { goals, sleep, log } = ctx
  const B = () => ctx.bot
  const C = () => ctx.opt('combat')
  const F = () => ctx.opt('food')
  const E = () => ctx.opt('equipment')
  const active = id => { const r = ctx.reflex(); return !!r && r.id === id }
  const { dist, label, isHostile, nearestPlayer } = ctx
  const bg = p => { if (p && p.catch) p.catch(e => log('error', e.message)) }

  // ---- fighting
  // Can the bot clearly see this entity? (in range and no solid block between its eyes and the target)
  function canSee (e, range) {
    const bot = B()
    if (!e || !e.position || dist(e) > range) return false
    const eye = bot.entity.position.offset(0, bot.entity.eyeHeight || 1.62, 0)
    const target = e.position.offset(0, (e.height || 1) * 0.6, 0)
    const d = eye.distanceTo(target)
    const hit = bot.world.raycast(eye, target.minus(eye).normalize(), d, b => b.boundingBox === 'block')
    return !hit || hit.position.offset(0.5, 0.5, 0.5).distanceTo(eye) >= d - 0.7
  }
  // A player got hurt: if a hostile mob is next to them and the bot can clearly see it, fight it. No retreat.
  function onPlayerHurt (player) {
    const c = C()
    if (!c.helpPlayers || player.username === B().username) return
    const r = ctx.reflex()
    if (r && (['escape', 'run away'].includes(r.name) || (r.name === 'defend' && r.guarding))) return
    let mob = null
    for (const e of Object.values(B().entities)) {
      if (!e.position || !isHostile(e) || c.avoid.mobs.test(e.name)) continue
      const d = e.position.distanceTo(player.position)
      if (d < (c.ranged.test(e.name) ? c.rangedThreatRange : c.playerThreatRange) && (!mob || d < mob.position.distanceTo(player.position))) mob = e
    }
    if (!mob || !canSee(mob, c.helpRange)) return
    bg(defend(mob, player.username))
  }
  function onHurt (entity) {
    const bot = B()
    if (!ctx.spawned() || !bot.entity) return
    if (entity.type === 'player' && entity.id !== bot.entity.id) return onPlayerHurt(entity)
    if (entity.id !== bot.entity.id) return
    const r = ctx.reflex()
    if (r && ['escape', 'retreat', 'run away'].includes(r.name)) return
    if (r && r.guarding) return // defending a player: keep fighting whatever it costs
    // Players hitting the bot are ignored. Only hostile mobs trigger a reaction.
    const c = C()
    let mob = null
    for (const e of Object.values(bot.entities)) {
      if (e === bot.entity || !e.position || !isHostile(e) || c.avoid.mobs.test(e.name)) continue
      const d = dist(e)
      if (d < (c.ranged.test(e.name) ? c.rangedThreatRange : c.meleeThreatRange) && (!mob || d < dist(mob))) mob = e
    }
    if (!mob || c.onMobAttack !== 'fight') return
    if (bot.health <= c.retreatHealthBelow && retreatToPlayer(mob)) return
    bg(defend(mob))
  }
  // guarding = name of the player being defended: then it never retreats.
  async function defend (target, guarding = null) {
    const bot = B()
    const r = ctx.reflex()
    if (r && r.name === 'defend' && r.target === target.id) return
    const id = ctx.beginReflex('defend', guarding ? `defending ${guarding} from ${label(target)}` : `fighting ${label(target)}`)
    Object.assign(ctx.reflex(), { target: target.id, guarding })
    const c = C()
    const limits = guarding ? c.guard : c.fight
    await equipWeapon()
    bot.pathfinder.setGoal(new goals.GoalFollow(target, c.chaseDistance), true)
    const started = Date.now()
    while (active(id)) {
      const e = bot.entities[target.id]
      if (!e || !e.isValid) return ctx.endReflex(`${label(target)} gone`)
      if (dist(e) > limits.maxDistance || Date.now() - started > limits.timeoutMs) return ctx.endReflex('target out of range')
      if (!guarding && bot.health <= c.retreatHealthBelow && retreatToPlayer(e)) return
      if (dist(e) < c.hitRange) await hit(e)
      await sleep(c.swingMs)
    }
  }
  // Low health: run to the nearest player instead of running away. Returns false if nobody is in range.
  function retreatToPlayer (mob) {
    const bot = B()
    const c = C()
    const p = nearestPlayer(c.retreatPlayerRange)
    if (!p) return false
    const id = ctx.beginReflex('retreat', `low health (${Math.round(bot.health)}), going to ${p.username}`)
    bot.pathfinder.setGoal(new goals.GoalFollow(p, 2), true)
    const started = Date.now()
    bg((async () => {
      while (active(id)) {
        const pl = bot.entities[p.id]
        if (!pl) return ctx.endReflex(`${p.username} out of sight`)
        if (dist(pl) < 3.5 || Date.now() - started > c.retreatTimeoutMs) return ctx.endReflex(`with ${p.username}`)
        await sleep(400)
      }
    })())
    return true
  }

  // ---- creepers: seen closer than `near`, it runs, whatever it is doing, until none of them follows any more
  const feared = range => Object.values(B().entities).filter(e => e.position && C().avoid.mobs.test(e.name) && dist(e) < range)
  // a way to anywhere far enough from all of them, and not to a player: it would lead them there
  function awayFrom (mobs, a) {
    const players = Object.values(B().entities).filter(e => e.type === 'player' && e.username !== B().username && e.position)
    let from = mobs.map(e => e.position.clone())
    const short = (p, list, range) => Math.max(0, ...list.map(q => range - Math.hypot(q.x - p.x, q.y - p.y, q.z - p.z)))
    const heuristic = p => short(p, from, a.runTo) + short(p, players.map(e => e.position), a.players)
    return {
      heuristic, isEnd: p => heuristic(p) === 0, isValid: () => true,
      hasChanged: () => { // they came after it: plan again from here
        if (!mobs.some((e, i) => e.position.distanceTo(from[i]) > a.replan)) return false
        from = mobs.map(e => e.position.clone()); return true
      }
    }
  }
  // could it walk up to the bot from where it is, a few steps around a corner?
  function reaches (mob) {
    const open = p => { const b = B().blockAt(p); return !!b && b.boundingBox === 'empty' }
    const start = B().entity.position.offset(0, 0.4, 0).floored(); const seen = new Set([String(start)]); const list = [start]
    for (let i = 0; i < list.length && list.length < 250; i++) {
      if (list[i].offset(0.5, 0, 0.5).distanceTo(mob.position) < 1.3) return true
      for (const [x, z] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (const y of [0, 1, -1]) { const p = list[i].offset(x, y, z); if (!seen.has(String(p)) && start.distanceTo(p) <= C().avoid.hears + 1 && open(p) && open(p.offset(0, 1, 0)) && !open(p.offset(0, -1, 0))) { seen.add(String(p)); list.push(p); break } }
    }
    return false
  }
  function creeperNear () {
    const a = C().avoid; const r = ctx.reflex()
    if (r && ['escape', 'surface', 'get out', 'run away'].includes(r.name)) return false // lava and drowning come first
    const mob = feared(a.near).find(e => canSee(e, a.near) || (dist(e) < a.hears && reaches(e)))
    if (mob) bg(runAway(mob))
    return !!mob
  }
  // is there nowhere to run to? Looks at the places it could walk to without passing one of them
  function shutIn (mobs) {
    const bot = B(); const open = p => { const b = bot.blockAt(p); return !!b && b.boundingBox === 'empty' && !/lava|fire/.test(b.name) }
    const start = bot.entity.position.offset(0, 0.4, 0).floored(); const seen = new Set([String(start)]); const list = [start]
    for (let i = 0; i < list.length && list.length < C().avoid.wall.shutIn; i++) {
      for (const [x, z] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (const y of [0, 1, -1, -2, -3]) {
        const p = list[i].offset(x, y, z); if (!open(p) || !open(p.offset(0, 1, 0)) || (open(p.offset(0, -1, 0)) && !ctx.isWater(bot.blockAt(p)))) continue
        if (y > 0 && !open(list[i].offset(0, 2, 0))) break
        if (!seen.has(String(p)) && !mobs.some(e => e.position.distanceTo(p) < 3)) { seen.add(String(p)); list.push(p) }
        break
      }
    }
    return list.length < C().avoid.wall.shutIn
  }
  // two blocks between it and them → where it put them; [] when that is not possible
  // can something come from this side? Not from a niche it has dug itself
  function comesFrom (side, me) {
    const open = p => { const b = B().blockAt(p); return !!b && b.boundingBox === 'empty' }
    const seen = new Set([String(me), String(me.offset(0, 1, 0))]); const list = []
    for (const p of [side, side.offset(0, 1, 0)]) if (open(p)) { seen.add(String(p)); list.push(p) }
    for (let i = 0; i < list.length && list.length <= 6; i++) for (const [x, y, z] of [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0], [0, -1, 0]]) { const p = list[i].offset(x, y, z); if (!seen.has(String(p)) && open(p)) { seen.add(String(p)); list.push(p) } }
    return list.length > 6
  }
  async function wallOff (mobs, id) {
    const bot = B(); const put = []
    // stand still in the middle of the place first: where its body is, no block can be put
    const mid = bot.entity.position.offset(0, 0.4, 0).floored().offset(0.5, 0, 0.5)
    const centre = async () => { // and not only passing it: it may come running
      for (let t = 0; t < 900 && active(id); t += 50) {
        const { position: at, velocity: v } = bot.entity; const off = Math.hypot(mid.x - at.x, mid.z - at.z)
        if (off < 0.15 && Math.hypot(v.x, v.z) < 0.02) break
        if (off >= 0.15) await bot.lookAt(mid.offset(0, 1.5, 0), true).catch(() => {})
        bot.setControlState('sneak', true); bot.setControlState('forward', off >= 0.15); await sleep(50)
      }
      bot.clearControlStates()
    }
    await centre()
    const me = bot.entity.position.offset(0, 0.4, 0).floored()
    const empty = p => { const b = bot.blockAt(p); return !!b && b.boundingBox === 'empty' }
    const sides = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([x, z]) => me.offset(x, 0, z)).filter(p => comesFrom(p, me))
    const nearest = p => Math.min(...mobs.map(e => e.position.distanceTo(p))); sides.sort((a, b) => nearest(a) - nearest(b)) // their side first
    if (sides.length > 2 || mobs.some(e => e.position.distanceTo(bot.entity.position) < 2)) return put
    // not enough blocks: knocks some out of the wall beside it, while there is time
    const blocks = () => bot.inventory.items().filter(i => C().avoid.wall.blocks.test(i.name)).reduce((n, i) => n + i.count, 0)
    const need = sides.reduce((n, p) => n + [p, p.offset(0, 1, 0)].filter(empty).length, 0)
    for (const [x, y, z] of [[1, 1, 0], [-1, 1, 0], [0, 1, 1], [0, 1, -1], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]]) {
      const b = bot.blockAt(me.offset(x, y, z)); const had = blocks()
      if (had >= need || !active(id) || mobs.some(e => dist(e) < C().avoid.wall.digFrom)) break
      if (!b || !C().avoid.wall.blocks.test(b.name) || ctx.isProtected(b.position) || (b.harvestTools && !bot.inventory.items().some(i => b.harvestTools[i.type]))) continue
      await ctx.digSure(b, { cancelled: false }).catch(() => {})
      for (let t = 0; t < 900 && blocks() === had; t += 50) await sleep(50)
    }
    for (const side of sides) for (const p of [side, side.offset(0, 1, 0)]) {
      if (!empty(p) || !active(id)) continue
      const item = bot.inventory.items().find(i => C().avoid.wall.blocks.test(i.name)); if (!item) return put
      const [dx, dy, dz] = [[0, -1, 0], [side.x - me.x, 0, side.z - me.z], [0, 1, 0], [side.z - me.z, 0, side.x - me.x], [me.z - side.z, 0, me.x - side.x]].find(([x, y, z]) => !empty(p.offset(x, y, z))) || []
      if (dx === undefined) continue
      for (let go = 1; go <= 2 && empty(p) && active(id); go++) try { if (go > 1) await centre(); await bot.equip(item, 'hand'); await bot.placeBlock(bot.blockAt(p.offset(dx, dy, dz)), new ctx.Vec3(-dx, -dy, -dz)); put.push(p); ctx.markWall(p); ctx.wallBlocks = (ctx.wallBlocks || 0) + 1 } catch (e) { log('reflex', `could not wall itself off: ${e.message}`) }
    }
    return put
  }
  async function runAway (mob) {
    const bot = B(); const a = C().avoid
    const id = ctx.beginReflex('run away', `running away from a ${label(mob)} (${dist(mob).toFixed(0)} blocks)`)
    ctx.ranAway = (ctx.ranAway || 0) + 1
    const usual = ctx.opt('movement').thinkTimeoutMs
    bot.pathfinder.thinkTimeout = Math.min(usual, a.thinkMs)
    let known = ''; let threat = Date.now(); let before = new Map(); let why = null
    let last = null; let slow = 0; let byHand = false; let wall = []
    if (!bot.entity.isInWater && shutIn(feared(a.safe))) {
      wall = await wallOff(feared(a.safe), id)
      if (wall.length) {
        log('reflex', `no way out: ${wall.length} blocks between it and the ${label(mob)}`)
        for (const end = Date.now() + a.wall.waitMs; active(id) && Date.now() < end && feared(a.near).length; await sleep(300));
        why = 'waited behind the blocks'
      }
    }
    while (active(id) && !why) {
      const mobs = feared(a.safe); const now = Date.now()
      const ids = mobs.map(e => e.id).sort().join()
      // getting nowhere with one of them behind it: a new way; in the water the pathfinder is too slow: swim straight away from it
      const me = bot.entity.position; const wet = bot.entity.isInWater
      slow = last && mobs.length && last.distanceTo(me) < 1 ? slow + 1 : 0; last = me.clone()
      if (byHand && !wet) { byHand = false; bot.clearControlStates(); known = '' }
      if (mobs.length && wet && (byHand || slow >= 2)) {
        if (!byHand) { byHand = true; try { bot.pathfinder.setGoal(null) } catch {} }
        const from = mobs.sort((x, y) => dist(x) - dist(y))[0].position
        await bot.lookAt(me.offset((me.x - from.x) * 5, 1.6, (me.z - from.z) * 5), true).catch(() => {})
        for (const k of ['forward', 'jump', 'sprint']) bot.setControlState(k, true)
      } else if (mobs.length && (ids !== known || slow >= 4)) { known = ids; slow = 0; ctx.setMoves({ swim: wet }); bot.pathfinder.setGoal(awayFrom(mobs, a), true) }
      // following: near and in sight, or coming closer
      for (const e of mobs) {
        const old = before.get(e.id); const to = bot.entity.position.minus(e.position)
        const closer = old ? e.position.minus(old).dot(to) / (to.norm() || 1) : 0
        if ((dist(e) < a.near && canSee(e, a.near)) || closer > 0.4) threat = now
      }
      before = new Map(mobs.map(e => [e.id, e.position.clone()]))
      if (!mobs.length) why = bot.entities[mob.id] ? 'far enough away' : `${label(mob)} gone`
      else if (now - threat > a.calmMs) why = `the ${label(mob)} stopped following`
      else if (bot.entity.isInWater && bot.oxygenLevel !== undefined && bot.oxygenLevel < 8) why = 'low air'
      else await sleep(500)
    }
    bot.pathfinder.thinkTimeout = usual
    if (byHand) bot.clearControlStates()
    if (!feared(a.near).length) for (const p of wall) if (active(id)) await ctx.digSure(bot.blockAt(p), { cancelled: false }).catch(() => {}) // open again
    if (active(id)) ctx.endReflex(why)
  }

  // ---- lava, fire, air
  const hazardAt = p => { const b = B().blockAt(p); return !!b && /lava|fire/.test(b.name) }
  const inHazard = () => B().entity.isInLava || hazardAt(B().entity.position)
  function findSafeSpot (radius) {
    const bot = B()
    const spots = bot.findBlocks({ matching: b => b.boundingBox === 'block' && !/magma|cactus|lava|fire/.test(b.name), useExtraInfo: true, maxDistance: radius, count: 1000 }) // in a cave most of them lie inside the rock
    return spots
      .filter(p => [1, 2].every(dy => { const b = bot.blockAt(p.offset(0, dy, 0)); return b && b.boundingBox === 'empty' && !/lava|fire/.test(b.name) }))
      .map(p => ({ p, far: p.distanceTo(bot.entity.position) + C().lavaCost * lavaTo(p) })).sort((a, b) => a.far - b.far).map(s => s.p)[0]
  }
  // how much lava is on the straight way to stand on block p, and right beside it
  function lavaTo (p) {
    const me = B().entity.position; const to = p.offset(0.5, 1, 0.5); const n = Math.ceil(me.distanceTo(to) * 2); const cells = new Set()
    for (let i = 1; i <= n; i++) { const q = me.plus(to.minus(me).scaled(i / n)).floored(); for (const y of [0, -1]) cells.add(String(q.offset(0, y, 0))) }
    for (const [x, z] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (const y of [0, 1]) cells.add(String(p.offset(x, y, z)))
    return [...cells].filter(c => { const b = B().blockAt(new ctx.Vec3(...c.slice(1, -1).split(',').map(Number))); return !!b && /lava/.test(b.name) }).length
  }
  // out of it: with firm ground under its feet. Bobbing up above the lava is not out
  const outOfHazard = () => !inHazard() && B().entity.onGround && !hazardAt(B().entity.position.offset(0, -0.5, 0))
  async function escapeHazard () {
    const bot = B()
    const id = ctx.beginReflex('escape', 'in lava/fire, getting out')
    const spot = findSafeSpot(8)
    const started = Date.now()
    while (active(id)) {
      const elapsed = Date.now() - started
      if (outOfHazard() && elapsed > 400) { bot.clearControlStates(); return ctx.endReflex('safe') }
      if (elapsed > 10000) { bot.clearControlStates(); return ctx.endReflex('no way out found') }
      if (spot) await bot.lookAt(spot.offset(0.5, 1.6, 0.5), true)
      for (const k of ['forward', 'jump', 'sprint']) bot.setControlState(k, true)
      await sleep(150)
    }
  }

  // Sand or gravel fell on it: its head is in a block and it suffocates. Digs until it can breathe
  const headIn = () => { const b = B().blockAt(B().entity.position.offset(0, 1.62, 0)); return b && b.boundingBox === 'block' && b.transparent !== true && !/_leaves$|glass|_slab$|_stairs$/.test(b.name) ? b : null }
  let buriedAt = 0
  function buried () {
    const b = !B().entity.isInWater && headIn(); if (!b) { buriedAt = 0; return false } // in the water: under a ledge, see above
    buriedAt = buriedAt || Date.now()
    if (Date.now() - buriedAt < ctx.opt('movement').dangers.buriedMs || ctx.isProtected(b.position)) return false
    buriedAt = 0; bg(digOut()); return true
  }
  async function digOut () {
    const bot = B(); const id = ctx.beginReflex('dig out', `its head is in ${headIn().name}, digging it free`)
    bot.clearControlStates()
    for (let i = 0; i < 20 && active(id); i++) { // what lies above falls down after it
      const b = headIn(); if (!b || ctx.isProtected(b.position)) break
      await ctx.digSure(b, { cancelled: false }).catch(() => {}); await sleep(150)
    }
    if (active(id)) ctx.endReflex(headIn() ? 'could not get free' : 'free')
  }

  // ---- water and holes during a task: mark the spot as a danger zone, get out, go on (paths then avoid it)
  const M = () => ctx.opt('movement')
  let lastDry = null // where it last stood on dry ground
  let plannedWater = [] // water steps of the current route: walking into those is on purpose
  let crossing = null // { args, wet }: the task whose way leads through water; wet: it is in there
  const isWater = b => ctx.isWater(b)
  function onPath (r) {
    const bot = B()
    plannedWater = (r && r.path ? r.path : []).filter(n => isWater(bot.blockAt(n)) || isWater(bot.blockAt(n.offset ? n.offset(0, -1, 0) : n))).map(n => [n.x, n.y, n.z])
    // The swim question belongs to the start of an order (policies.js, the first look of mine, attack/hunt), never to the
    // walking: a way that has to cross water is simply taken. The whole crossing is on purpose, also when it plans again
    // halfway; it ends on dry ground. Falling in without such a plan is still handled by the get-out reflex.
    const t = ctx.task()
    if (t && !bot.entity.isInWater) crossing = plannedWater.length ? { args: t.args, wet: false } : null
  }
  const onPurpose = p => plannedWater.some(n => Math.abs(n[0] - p.x) <= 1.5 && Math.abs(n[2] - p.z) <= 1.5 && Math.abs(n[1] - p.y) <= 2)
  // nearest water block within 5 with air right above it (a place to breathe), or null
  function openWater (bot) {
    const me = bot.entity.position.floored()
    let best = null; let bestD = Infinity
    for (let dx = -5; dx <= 5; dx++) for (let dz = -5; dz <= 5; dz++) for (let dy = -1; dy <= 3; dy++) {
      const p = me.offset(dx, dy, dz); const w = bot.blockAt(p); const up = bot.blockAt(p.offset(0, 1, 0))
      if (!isWater(w) || !ctx.isAir(up)) continue
      const dist = Math.hypot(dx, dy, dz); if (dist > 0 && dist < bestD) { best = p; bestD = dist }
    }
    return best
  }
  // under water with something solid above: the cells (feet) to swim through until its head is in the air, or null
  const wetOrAir = p => { const b = B().blockAt(p); return !!b && b.boundingBox === 'empty' && !/lava/.test(b.name) }
  const underCeiling = () => {
    const bot = B(); let p = bot.entity.position.floored().offset(0, 1, 0)
    if (!bot.entity.isInWater || !isWater(bot.blockAt(p))) return false
    for (let i = 0; i < 40 && isWater(bot.blockAt(p)); i++) p = p.offset(0, 1, 0)
    return !ctx.isAir(bot.blockAt(p))
  }
  function wayToAir () {
    const start = B().entity.position.floored(); const from = new Map([[`${start}`, null]]); const todo = [start]
    for (let n = 0; n < todo.length && n < M().dangers.airCells; n++) {
      const p = todo[n]
      if (ctx.isAir(B().blockAt(p.offset(0, 1, 0)))) { const way = []; for (let q = p; q; q = from.get(`${q}`)) way.push(q); return way.reverse() }
      for (const [x, y, z] of [[0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0]]) {
        const q = p.offset(x, y, z)
        if (from.has(`${q}`) || !wetOrAir(q) || !wetOrAir(q.offset(0, 1, 0))) continue
        from.set(`${q}`, p); todo.push(q)
      }
    }
    return null
  }
  let noAirAt = 0
  async function swimToAir (way) {
    const bot = B(); const id = ctx.beginReflex('surface', `under water with a ceiling above (air ${bot.oxygenLevel}): swimming ${way.length - 1} blocks to the air`)
    ctx.reflex().byHand = true
    const end = Date.now() + 3000 + way.length * 900
    for (let i = 1; active(id) && i < way.length && Date.now() < end;) {
      const me = bot.entity.position; const q = way[i].offset(0.5, 0.1, 0.5)
      if (Math.hypot(q.x - me.x, q.z - me.z) < 0.35 && Math.abs(q.y - me.y) < 0.7) { i++; continue }
      await bot.lookAt(new ctx.Vec3(q.x, q.y + 1.6, q.z), true).catch(() => {})
      bot.setControlState('forward', Math.hypot(q.x - me.x, q.z - me.z) > 0.2)
      bot.setControlState('jump', q.y > me.y + 0.1); bot.setControlState('sneak', q.y < me.y - 0.6)
      await sleep(50)
    }
    if (!active(id)) return
    bot.clearControlStates(); bot.setControlState('jump', true) // stay up and breathe
    for (const until = Date.now() + 5000; active(id) && Date.now() < until && bot.entity.isInWater && bot.oxygenLevel < 19 && ctx.isAir(bot.blockAt(bot.entity.position.offset(0, 1.6, 0)));) await sleep(100)
    if (active(id)) { bot.clearControlStates(); ctx.endReflex(bot.oxygenLevel > 12 ? 'breathing' : 'could not reach the air') }
  }
  function markDanger (kind, p, why) {
    const d = M().dangers
    const pos = [Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)]
    const pond = kind === 'water' && pondAround(pos)
    if (pond) {
      ctx.memory.addDanger({ kind, pos: pond.pos, r: pond.r, minutes: d.minutes, cost: d.waterCost, wet: true })
      return log('danger', `${why}: avoiding the water around ${pond.pos.join(' ')} (radius ${pond.r}) for ${d.minutes} min`)
    }
    ctx.memory.addDanger({ kind, pos, r: d.radius, minutes: d.minutes, cost: d.cost })
    log('danger', `${why}: avoiding ${pos.join(' ')} for ${d.minutes} min`)
  }
  // the water it fell into, as a whole (a pond, a river bend): the connected water columns near that height, up to
  // pondMax blocks away. out: { pos, r } around all of it, or null when there is no body of water to speak of
  function pondAround ([x, y, z]) {
    const bot = B(); const d = M().dangers
    const wetCol = (cx, cz) => [-1, 0, 1].some(dy => isWater(bot.blockAt(new ctx.Vec3(cx, y + dy, cz))))
    const seen = new Set([`${x},${z}`]); const queue = [[x, z]]; const cells = []
    while (queue.length && cells.length < d.pondCells) {
      const [cx, cz] = queue.shift()
      if (!wetCol(cx, cz)) continue
      cells.push([cx, cz])
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const k = `${cx + dx},${cz + dz}`
        if (!seen.has(k) && Math.hypot(cx + dx - x, cz + dz - z) <= d.pondMax) { seen.add(k); queue.push([cx + dx, cz + dz]) }
      }
    }
    if (cells.length < 4) return null
    const mx = cells.reduce((s, c) => s + c[0], 0) / cells.length; const mz = cells.reduce((s, c) => s + c[1], 0) / cells.length
    const r = Math.min(d.pondMax, Math.ceil(Math.max(...cells.map(c => Math.hypot(c[0] - mx, c[1] - mz)))) + d.radius)
    return { pos: [Math.round(mx), y, Math.round(mz)], r }
  }
  // nearest dry standing spot: solid, not liquid, two free non-water blocks above, outside danger zones
  // toward: a place it wants to get to, a bank on that side comes first; climb: only what it can climb onto from the water it is in: ground
  // as high as the water, a block more is too high
  function findDryLand (radius, { toward = null, climb = false } = {}) {
    const bot = B(); const me = bot.entity.position; let top = Math.floor(me.y); while (climb && isWater(bot.blockAt(new ctx.Vec3(Math.floor(me.x), top + 1, Math.floor(me.z))))) top++
    const far = p => p.distanceTo(me) + (toward ? 0.7 * p.distanceTo(toward) : 0)
    const spots = bot.findBlocks({ matching: b => b.boundingBox === 'block' && !/magma|cactus|lava|fire|ice/.test(b.name) && !isWater(b), maxDistance: radius, count: climb ? 4000 : 400 }) // the nearest are the walls under water
    return spots
      .filter(p => !climb || p.y <= top)
      .filter(p => [1, 2].every(dy => { const b = bot.blockAt(p.offset(0, dy, 0)); return b && b.boundingBox === 'empty' && !isWater(b) && !/lava|fire/.test(b.name) }))
      .filter(p => !ctx.memory.dangerCost(p.offset(0, 1, 0)))
      .sort((a, b) => far(a) - far(b))[0]
  }
  let surfacing = null // { t, y } when the surface reflex began
  async function getOutOfWater (why = 'fell into the water during a task') {
    const bot = B(); const d = M().dangers
    markDanger('water', bot.entity.position, why)
    const id = ctx.beginReflex('get out', `${why}, swimming out`)
    ctx.setMoves({ swim: true })
    const spot = findDryLand(d.landRadius)
    if (spot) bot.pathfinder.setGoal(new goals.GoalBlock(spot.x, spot.y + 1, spot.z))
    const started = Date.now()
    let surfacing = false // the air check of dangerTick does not run during this reflex: breathing is handled here
    // the pathfinder cannot plan climbing out of water at the edge (a pit full of water, a steep bank): when it gets no
    // closer, swim toward the spot by hand (look at it, forward + jump), then let it try again
    let check = { t: Date.now(), d: spot ? bot.entity.position.distanceTo(spot) : 0 }; let byHand = 0
    // before that, once: the staircases know how to swim to the edge and dig steps out
    let steps = null; const mine = { get cancelled () { return !active(id) || !!surfacing } }
    const digOut = () => {
      try { bot.pathfinder.setGoal(null) } catch {}
      bot.clearControlStates(); steps = { on: true }; const r = ctx.reflex(); r.byHand = true // its air is looked after here
      ctx.digAshore(mine).catch(() => {}).then(() => { r.byHand = false; if (steps.breath) steps = null; else steps.on = false; check = { t: 0, d: 0 } }) // broken off only to breathe: digs on afterwards
    }
    while (active(id)) {
      const t = Date.now() - started
      if (!bot.entity.isInWater && bot.entity.onGround && t > 300) break
      if (t > d.getOutMs && !surfacing && !(steps && steps.on && t < d.digOutMs)) break
      const air = bot.oxygenLevel
      if (!surfacing && bot.entity.isInWater && air !== undefined && air < 8) {
        if (steps && steps.on) steps.breath = true
        surfacing = { t: Date.now(), y: bot.entity.position.y, toward: null }; log('reflex', `low air (${air}) while swimming out: surfacing first`)
        try { bot.pathfinder.setGoal(null) } catch {}
        bot.clearControlStates(); bot.setControlState('jump', true)
      } else if (surfacing && (air >= 18 || (!bot.entity.isInWater && bot.entity.onGround))) { // a hop above the water is no breath
        surfacing = false; log('reflex', 'breathing again, swimming on')
        bot.clearControlStates()
        if (spot) bot.pathfinder.setGoal(new goals.GoalBlock(spot.x, spot.y + 1, spot.z))
      }
      if (surfacing) bot.setControlState('jump', true) // whatever was broken off for it may have let go of the key
      // no higher after a while: something above the head (leaves, an overhang). Swim to water open to the sky
      if (surfacing && !surfacing.toward && Date.now() - surfacing.t > d.surfaceStuckMs && bot.entity.position.y < surfacing.y + 1) {
        const open = openWater(bot)
        surfacing.toward = open || 'none'
        if (open) { log('reflex', `cannot rise here: swimming to open water at ${open.x} ${open.y} ${open.z}`); bot.lookAt(open.offset(0.5, 1, 0.5), true).catch(() => {}); bot.setControlState('forward', true) }
      }
      if (steps && steps.on) { await sleep(150); continue }
      if (!spot && !surfacing && !steps && t > d.stuckMs) { digOut(); continue }
      if (!spot && !surfacing) { bot.setControlState('jump', true); bot.setControlState('forward', true) }
      if (spot && !surfacing) {
        const now = Date.now(); const dNow = bot.entity.position.distanceTo(spot)
        if (byHand && now > byHand) { byHand = 0; bot.clearControlStates(); bot.pathfinder.setGoal(new goals.GoalBlock(spot.x, spot.y + 1, spot.z)); check = { t: now, d: dNow } }
        else if (!byHand && now - check.t > d.stuckMs) {
          if (dNow > check.d - 0.5 && !steps) { digOut(); continue }
          if (dNow > check.d - 0.5) {
            byHand = now + d.byHandMs; log('reflex', 'no closer to dry land: swimming there by hand')
            try { bot.pathfinder.setGoal(null) } catch {}
            await bot.lookAt(spot.offset(0.5, 1.6, 0.5), true).catch(() => {})
            bot.setControlState('forward', true); bot.setControlState('jump', true)
          }
          check = { t: now, d: dNow }
        }
      }
      await sleep(150)
    }
    if (!active(id)) return
    try { bot.pathfinder.setGoal(null) } catch {}
    bot.clearControlStates()
    ctx.setMoves({})
    ctx.endReflex(bot.entity.isInWater ? 'could not reach dry land' : 'on dry land')
  }
  let inWaterSince = 0; let idleWaterAt = null
  let acrossByHand = false // movement.js is swimming to the other side: leave it alone while it has air
  function waterAndHoles () {
    const bot = B(); const d = M().dangers
    const p = bot.entity.position
    const t = ctx.task(); const r = ctx.reflex()
    if (bot.entity.onGround && !bot.entity.isInWater) {
      // a fall during a task: mark the edge it fell from (a teleport is not a fall: same column only)
      if (t && lastDry && lastDry.y - p.y >= d.fallBlocks && Math.hypot(lastDry.x - p.x, lastDry.z - p.z) < 4) markDanger('fall', lastDry, `fell ${Math.round(lastDry.y - p.y)} blocks`)
      if (crossing && crossing.wet) crossing = null // across
      inWaterSince = 0
      lastDry = p.clone()
      return false
    }
    // idle (no task, no order to swim) in the water for a while: an order ended there, or it was pushed in. Out, too
    // (a hop above the water while it swims does not count as out)
    if (bot.entity.isInWater && !t && !r && !ctx.swimAllowed()) {
      // following a player across, and getting on: on purpose
      if (!inWaterSince || (bot.pathfinder.isMoving() && onPurpose(p) && p.distanceTo(idleWaterAt) > 1)) { inWaterSince = Date.now(); idleWaterAt = p.clone() }
      if (Date.now() - inWaterSince < d.idleWaterMs) return false
      inWaterSince = 0; bg(getOutOfWater('in the water while idle')); return true
    }
    // a crossing that costs its air is none (dangerTick ends it): then out to dry land, and around this water from now on
    if (bot.entity.isInWater && t && acrossByHand) return false
    if (bot.entity.isInWater && t && crossing && crossing.args === t.args) { crossing.wet = true; return false }
    if (!bot.entity.isInWater || r || !t || d.noReflexTasks.test(t.name) || ctx.swimAllowed() || onPurpose(p)) return false
    bg(getOutOfWater())
    return true
  }

  // ---- food
  let eating = false
  let lastFoodAsk = 0
  const outOfReach = new WeakMap() // food on the ground it could not get → where it lay: not again as long as it lies there
  async function fetchFood (drop) {
    const id = ctx.beginReflex('fetch food', 'hungry, picking up food')
    B().pathfinder.setGoal(new goals.GoalNear(drop.position.x, drop.position.y, drop.position.z, 0))
    for (const end = Date.now() + F().fetchTimeoutMs; active(id) && Date.now() < end && B().entities[drop.id];) await sleep(100)
    if (active(id)) { const lies = B().entities[drop.id]; if (lies) outOfReach.set(drop, drop.position.clone()); ctx.endReflex(lies ? 'could not reach it' : 'got it') }
  }
  async function maybeEat () {
    const bot = B()
    const f = F()
    const r = ctx.reflex()
    if (eating || (r && r.name !== 'surface')) return
    if (!(bot.food <= f.eatWhenFoodBelow || (bot.health < f.eatWhenHealthBelow && bot.food < 20))) return
    const foods = bot.registry.foodsByName
    const never = new Set(f.neverEat)
    const food = bot.inventory.items().filter(i => foods[i.name] && !never.has(i.name) && !ctx.spares(i.name)).sort((a, b) => foods[b.name].foodPoints - foods[a.name].foodPoints)[0]
    if (!food) { // only what is for somebody else: not yet
      if (bot.food < f.askFoodBelow && !r) { // food a player dropped for it; never what it is handing to a player itself
        const mine = new Set(ctx.memory.dropped.map(d => d.item))
        const drop = bot.nearestEntity(e => {
          const it = e.name === 'item' && dist(e) <= f.fetchRadius && !(outOfReach.has(e) && outOfReach.get(e).distanceTo(e.position) < 1) && e.getDroppedItem && e.getDroppedItem()
          return !!it && !!foods[it.name] && !never.has(it.name) && !mine.has(it.name)
        })
        if (drop) return fetchFood(drop)
      }
      // really hungry and nothing to eat: ask the players (no agent needed), at most every askFoodEverySec
      if (bot.food < f.askFoodBelow && Date.now() - lastFoodAsk > f.askFoodEverySec * 1000) {
        lastFoodAsk = Date.now()
        ctx.say(ctx.config.messages.askFood)
        log('hunger', `food ${bot.food}, no food: asked players`)
      }
      return
    }
    lastFoodAsk = 0
    eating = true
    const held = bot.heldItem && bot.heldItem.name
    try { await bot.equip(food, 'hand'); await bot.consume(); log('eat', `ate ${food.name}`) } catch (e) { log('eat', `could not eat: ${e.message}`) } finally {
      eating = false
      const back = held && bot.inventory.items().find(i => i.name === held)
      if (back) bot.equip(back, 'hand').catch(() => {})
    }
  }

  // Nothing moves it (it thinks, digs or waits): it treads water like a player, it does not sink
  let treading = false
  function treadWater () {
    const bot = B(); const moving = bot.pathfinder.isMoving()
    if (treading && (moving || !bot.entity.isInWater)) { treading = false; if (!moving) bot.setControlState('jump', false) }
    if (!bot.entity.isInWater || bot.entity.onGround || moving || ['forward', 'jump', 'sneak'].some(k => bot.getControlState(k))) return
    treading = true; bot.setControlState('jump', true)
  }
  // every 250 ms: lava/fire first, then air, then food
  async function dangerTick () {
    const bot = B()
    if (!ctx.spawned() || !bot.entity) return
    if (bot.vehicle) return maybeEat() // in a boat: water below is fine
    const r = ctx.reflex()
    if (inHazard()) { if (!r || r.name !== 'escape') bg(escapeHazard()); return }
    if ((!r || r.name !== 'dig out') && !bot.isSleeping && buried()) return
    if (r && r.name === 'dig out') return
    treadWater()
    const air = bot.oxygenLevel
    if (air !== undefined && air < M().dangers.airBelow && (!r || ['surface', 'get out'].includes(r.name)) && !(r && r.byHand) && Date.now() - noAirAt > 2000 && underCeiling()) {
      const way = wayToAir()
      if (way) return bg(swimToAir(way))
      noAirAt = Date.now(); log('reflex', 'under water, and no way to the air')
    }
    if (r && r.byHand) return
    if (waterAndHoles()) return
    if (bot.entity.isInWater && air !== undefined && air < 8 && !r) { crossing = null; ctx.beginReflex('surface', `low air (${air})`); bot.setControlState('jump', true); surfacing = { t: Date.now(), y: bot.entity.position.y } }
    const now = ctx.reflex()
    if (now && now.name === 'surface' && (air >= 18 || (!bot.entity.isInWater && bot.entity.onGround))) { // a hop above the water is no breath
      ctx.endReflex('breathing')
      // nobody sent it down there: it would go under again and again until it drowns. Out, and around this water from now on
      const t = ctx.task()
      if (bot.entity.isInWater && t && !ctx.swimAllowed() && !M().dangers.noReflexTasks.test(t.name)) bg(getOutOfWater('ran out of air in the water'))
    }
    // jumping does not take it up (under a ledge, in a pit it dug): swim to dry land before it drowns
    else if (now && now.name === 'surface' && surfacing && Date.now() - surfacing.t > M().dangers.surfaceStuckMs && bot.entity.position.y < surfacing.y + 1) {
      surfacing = null; bot.clearControlStates(); ctx.endReflex('could not surface'); bg(getOutOfWater('could not surface'))
    }
    if (creeperNear()) return
    if (!bot.isSleeping) await maybeEat()
  }

  // ---- armor and weapons
  const ARMOR_SLOTS = { head: [5, /_helmet$|turtle_helmet/], torso: [6, /_chestplate$/], legs: [7, /_leggings$/], feet: [8, /_boots$/] } // Mineflayer slot numbers
  let armorTimer = null
  function scheduleArmor () {
    if (!E().autoArmor) return
    clearTimeout(armorTimer)
    armorTimer = setTimeout(() => bg(equipBestArmor()), E().swapDelayMs)
  }
  // now: also in the middle of an order, for the order that made it
  async function equipBestArmor (now = false) {
    const bot = B()
    if (!ctx.spawned() || (!now && (ctx.reflex() || ctx.task()))) return
    const tiers = E().armorTiers
    const tier = n => { const i = tiers.findIndex(t => n.startsWith(t)); return i < 0 ? 99 : i }
    for (const [dest, [slot, re]] of Object.entries(ARMOR_SLOTS)) {
      const worn = bot.inventory.slots[slot]
      const best = bot.inventory.items().filter(i => re.test(i.name)).sort((a, b) => tier(a.name) - tier(b.name))[0]
      if (best && (!worn || tier(best.name) < tier(worn.name))) { await bot.equip(best, dest); log('armor', `wearing ${best.name}`) }
    }
    const shield = bot.inventory.items().find(i => i.name === 'shield'); const held = bot.inventory.slots[45]
    if (shield && !(held && held.name === 'shield')) { await bot.equip(shield, 'off-hand'); log('armor', 'shield in the off hand') }
  }
  // One swing at a mob. A sword hit also sweeps everything next to the target, players too (rule 3): with a player that
  // close, or a baby animal while hunting, hit with an axe or the bare hand instead; otherwise the best weapon.
  async function hit (e) {
    const bot = B(); const held = bot.heldItem && bot.heldItem.name
    const playerNear = Object.values(bot.players).some(p => p.entity && p.username !== bot.username && p.entity.position.distanceTo(e.position) <= C().sweepGuard)
    const babyNear = !isHostile(e) && Object.values(bot.entities).some(x => x.id !== e.id && x.position && ctx.isBaby(x) && x.position.distanceTo(e.position) <= C().sweepGuard)
    if (playerNear || babyNear) {
      if (/_sword$/.test(held || '')) {
        const axe = bot.inventory.items().find(i => /_axe$/.test(i.name))
        await (axe ? bot.equip(axe, 'hand') : bot.unequip('hand')).catch(() => {})
      }
    } else if (!held || !E().weapons.test(held)) await equipWeapon()
    await bot.lookAt(e.position.offset(0, e.height * 0.8, 0), true)
    ctx.tally.onHit(e)
    bot.attack(e)
  }
  async function equipWeapon () {
    const e = E()
    const score = i => { const t = e.weaponTiers.findIndex(m => i.name.startsWith(m)); return (t < 0 ? 9 : t) * 2 + (i.name.endsWith('_sword') ? 0 : 1) }
    const w = B().inventory.items().filter(i => e.weapons.test(i.name)).sort((a, b) => score(a) - score(b))[0]
    if (w) await B().equip(w, 'hand').catch(() => {})
  }

  return { crossingWater: on => { acrossByHand = on }, onHurt, dangerTick, dryLand: findDryLand, scheduleArmor, wearBest: equipBestArmor, equipWeapon, hit, onPath, isEating: () => eating }
}

// ================================================================ idle: what it does with no order. A player's stop pauses it until the next order, `idle on=false` turns it off
function createIdle (ctx) {
  const { goals, Vec3, log, sleep } = ctx
  const B = () => ctx.bot
  let enabled = true
  let paused = false
  let active = false
  let busy = false
  let following = null; let setOff = 0
  let patrolIndex = 0
  let still = null // following, but not getting anywhere since: { pos, t }
  let lost = null // no player in view: { target, movedAt, said }
  let gone = null // could not be followed, went there with all means: { pos: where they stood, until: not again before, waitMs }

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

  // ---- standing by: eyes on the nearest player, and after a minute in the same place a little dance
  let stood = null // in the same place since: { pos, t }
  let dancing = false; let restUntil = 0; let dances = 0 // since the last order
  const rested = () => { dances = 0; restUntil = 0 }
  const between = ([a, b]) => a + Math.random() * (b - a)
  const free = () => ctx.spawned() && enabled && !paused && active && !ctx.task() && !ctx.reflex() && !ctx.isEating() && !B().vehicle && !B().isSleeping
  function watch () {
    if (ctx.task()) rested()
    if (!free()) { stood = null; return }
    const bot = B(); const cfg = ctx.opt('idle'); const now = Date.now()
    if (!stood || stood.pos.distanceTo(bot.entity.position) > 1) stood = { pos: bot.entity.position.clone(), t: now }
    if (dancing || bot.pathfinder.isMoving()) return
    if (cfg.dance && now - stood.t > cfg.dance.afterSec * 1000 && now > restUntil && bot.entity.onGround && !bot.entity.isInWater) return dance(cfg.dance)
    const p = cfg.face && ctx.nearestPlayer(cfg.face.range)
    if (p) bot.lookAt(p.position.offset(0, p.eyeHeight || p.height * 0.9, 0), true).catch(() => {}) // at once: half a turn would take a second
  }
  // Shift in a rhythm, swaying, now and then once around. Ends at once for an order, a danger, or when it has to walk
  async function dance ({ beatMs, lastSec, restMin }) {
    const bot = B(); const here = bot.entity.position.clone(); let base = bot.entity.yaw; let yaw = base; let last = ''
    dancing = true; log('idle', 'dancing')
    const end = Date.now() + lastSec * 1000; const on = () => Date.now() < end && free() && !bot.pathfinder.isMoving() && bot.entity.position.distanceTo(here) < 1
    const shift = down => bot.setControlState('sneak', down)
    const turn = async (to, ms) => { // softly
      const from = yaw; const t0 = Date.now()
      for (let part = 0; part < 1 && on();) { part = Math.min(1, (Date.now() - t0) / ms); yaw = from + (to - from) * (1 - Math.cos(Math.PI * part)) / 2; bot.look(yaw, 0).catch(() => {}); await sleep(50) }
    }
    const moves = {
      sway: async () => { for (let i = 0; i < 4 && on(); i++) { shift(i % 2 === 0); await turn(base + (i % 2 ? -1 : 1) * between([0.3, 0.6]), beatMs) } },
      bob: async () => { for (let i = 0; i < 4 && on(); i++) { shift(true); await sleep(beatMs / 2); shift(false); await sleep(beatMs / 2) } },
      spin: async () => { const way = Math.random() < 0.5 ? 1 : -1; shift(false); await turn(base + way * 2 * Math.PI, 4 * beatMs); base += way * 2 * Math.PI; shift(true); await sleep(beatMs / 2); shift(false) }
    }
    try {
      while (on()) {
        const names = Object.keys(moves).filter(n => n !== last); last = names[Math.floor(Math.random() * names.length)]
        await moves[last]()
      }
    } finally {
      shift(false); dancing = false
      if (!ctx.task()) { const min = restMin * 2 ** dances++; restUntil = Date.now() + min * 60000; log('idle', `danced, again in ${min} min`) }
    }
  }
  setInterval(watch, 100).unref()

  async function tick () {
    const bot = B()
    if (!ctx.spawned() || !enabled || paused || ctx.task() || ctx.reflex() || ctx.isEating() || bot.vehicle || bot.isSleeping) { if (lost && !lost.said) lost = null; active = false; following = null; return }
    const cfg = ctx.opt('idle')
    if (!busy && Date.now() - ctx.lastCommandAt() > 500) { // not only once the idle actions start
      busy = true
      try { if (await ctx.takeCloseBy({ get cancelled () { return !!ctx.task() || !!ctx.reflex() }, reason: 'something else to do' })) { following = null; return } } catch (e) { if (!/^cancelled/.test(e.message)) throw e } finally { busy = false }
    }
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
          // fallen into a hole or cave: it cannot follow, so it digs a staircase up. Otherwise (a river with steep banks, a wall of earth)
          // it goes to them like for "come", with all it knows. In vain: again only once they moved on, or after a while, longer each time
          if (following !== p.id || ctx.dist(p) < (a.distance || 3) + 3 || !still || still.pos.distanceTo(bot.entity.position) > 1) still = { pos: bot.entity.position.clone(), t: Date.now() }
          else if (Date.now() - still.t > (cfg.reachAfterSeconds || 3) * 1000) {
            const long = Date.now() - still.t > (cfg.climbAfterSeconds || 8) * 1000
            if (ctx.trapped()) { if (long) { still = null; following = null; ctx.startTask('climb'); return } } else {
            const same = gone && gone.pos.distanceTo(p.position) < (a.distance || 3)
            if (p.username && !(same && Date.now() < gone.until)) {
              const waitMs = same ? gone.waitMs * 2 : (cfg.reachAgainSeconds || 30) * 1000; gone = { pos: p.position.clone(), until: Date.now() + waitMs, waitMs }
              log('idle', `cannot follow ${p.username} on foot, going there with all means`); still = null; following = null; ctx.startTask('come', { player: p.username, range: a.distance || 3 }); return
            } }
          }
          // its last way ended too far away (the pathfinder plans again only when they move): set off again
          if (following === p.id && ctx.dist(p) > (a.distance || 3) + 1.5 && Date.now() - still.t > 900 && Date.now() - setOff > 1500) following = null
          if (following !== p.id) { setOff = Date.now(); following = p.id; bot.pathfinder.setGoal(new goals.GoalFollow(p, a.distance || 3), true) }
        } else if (a.type === 'lookAtNearestPlayer' && !bot.pathfinder.isMoving()) {
          const p = ctx.nearestPlayer(a.range || 16)
          if (p) await bot.lookAt(p.position.offset(0, p.height, 0), true)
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
    isPaused: () => paused || !enabled,
    pause: () => { paused = true }, // a player said stop: stay put until the next order
    onOrder: () => { active = false; paused = false; lost = null; rested() }, // a new order ends the pause
    setEnabled: on => { enabled = on; paused = false; return enabled },
    reset: () => { patrolIndex = 0; following = null }, // idle settings changed
    status: () => active ? 'running' : !enabled ? 'off' : paused ? 'paused (stopped by player)' : 'waiting'
  }
}

module.exports = { createReflexes, createIdle }
