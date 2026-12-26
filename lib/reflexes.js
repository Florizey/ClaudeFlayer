'use strict'
// Reflexes: the only actions the bot starts by itself. Fight hostile mobs that hit it, defend players it can
// see, run to a player at low health, escape lava/fire, swim up for air, eat, wear the best armor.
// A reflex pauses the running task (ctx.beginReflex) and resumes it when it ends (ctx.endReflex).
// Settings: settings.js in optimization/combat, food and equipment.
module.exports = function (ctx) {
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
    if (r && (r.name === 'escape' || (r.name === 'defend' && r.guarding))) return
    let mob = null
    for (const e of Object.values(B().entities)) {
      if (!e.position || !isHostile(e)) continue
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
    if (r && ['escape', 'retreat'].includes(r.name)) return
    if (r && r.guarding) return // defending a player: keep fighting whatever it costs
    // Players hitting the bot are ignored. Only hostile mobs trigger a reaction.
    const c = C()
    let mob = null
    for (const e of Object.values(bot.entities)) {
      if (e === bot.entity || !e.position || !isHostile(e)) continue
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

  // ---- lava, fire, air
  const hazardAt = p => { const b = B().blockAt(p); return !!b && /lava|fire/.test(b.name) }
  const inHazard = () => B().entity.isInLava || hazardAt(B().entity.position)
  function findSafeSpot (radius) {
    const bot = B()
    const spots = bot.findBlocks({ matching: b => b.boundingBox === 'block' && !/magma|cactus|lava|fire/.test(b.name), useExtraInfo: true, maxDistance: radius, count: 200 })
    return spots
      .filter(p => [1, 2].every(dy => { const b = bot.blockAt(p.offset(0, dy, 0)); return b && b.boundingBox === 'empty' && !/lava|fire/.test(b.name) }))
      .sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position))[0]
  }
  async function escapeHazard () {
    const bot = B()
    const id = ctx.beginReflex('escape', 'in lava/fire, getting out')
    const spot = findSafeSpot(8)
    const started = Date.now()
    while (active(id)) {
      const elapsed = Date.now() - started
      if (!inHazard() && elapsed > 400) { bot.clearControlStates(); return ctx.endReflex('safe') }
      if (elapsed > 10000) { bot.clearControlStates(); return ctx.endReflex('no way out found') }
      if (spot) await bot.lookAt(spot.offset(0.5, 1.6, 0.5), true)
      for (const k of ['forward', 'jump', 'sprint']) bot.setControlState(k, true)
      await sleep(150)
    }
  }

  // ---- food
  let eating = false
  let lastFoodAsk = 0
  async function fetchFood (drop) {
    const id = ctx.beginReflex('fetch food', 'hungry, picking up food')
    B().pathfinder.setGoal(new goals.GoalNear(drop.position.x, drop.position.y, drop.position.z, 0))
    for (const end = Date.now() + F().fetchTimeoutMs; active(id) && Date.now() < end && B().entities[drop.id];) await sleep(100)
    if (active(id)) ctx.endReflex(B().entities[drop.id] ? 'could not reach it' : 'got it')
  }
  async function maybeEat () {
    const bot = B()
    const f = F()
    const r = ctx.reflex()
    if (eating || (r && r.name !== 'surface')) return
    if (!(bot.food <= f.eatWhenFoodBelow || (bot.health < f.eatWhenHealthBelow && bot.food < 20))) return
    const foods = bot.registry.foodsByName
    const never = new Set(f.neverEat)
    const food = bot.inventory.items().filter(i => foods[i.name] && !never.has(i.name)).sort((a, b) => foods[b.name].foodPoints - foods[a.name].foodPoints)[0]
    if (!food) {
      if (bot.food < f.askFoodBelow && !r) { // food a player dropped for it; never what it is handing to a player itself
        const mine = new Set(ctx.memory.dropped.map(d => d.item))
        const drop = bot.nearestEntity(e => {
          const it = e.name === 'item' && dist(e) <= f.fetchRadius && e.getDroppedItem && e.getDroppedItem()
          return !!it && !!foods[it.name] && !never.has(it.name) && !mine.has(it.name)
        })
        if (drop) return fetchFood(drop)
      }
      // really hungry and nothing to eat: ask the players (no Claude needed), at most every askFoodEverySec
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

  // every 250 ms: lava/fire first, then air, then food
  async function dangerTick () {
    const bot = B()
    if (!ctx.spawned() || !bot.entity) return
    const r = ctx.reflex()
    if (inHazard()) { if (!r || r.name !== 'escape') bg(escapeHazard()); return }
    const air = bot.oxygenLevel
    if (bot.entity.isInWater && air !== undefined && air < 8 && !r) { ctx.beginReflex('surface', `low air (${air})`); bot.setControlState('jump', true) }
    const now = ctx.reflex()
    if (now && now.name === 'surface' && (air >= 18 || !bot.entity.isInWater)) ctx.endReflex('breathing')
    await maybeEat()
  }

  // ---- armor and weapons
  const ARMOR_SLOTS = { head: [5, /_helmet$|turtle_helmet/], torso: [6, /_chestplate$/], legs: [7, /_leggings$/], feet: [8, /_boots$/] } // Mineflayer slot numbers
  let armorTimer = null
  function scheduleArmor () {
    if (!E().autoArmor) return
    clearTimeout(armorTimer)
    armorTimer = setTimeout(() => bg(equipBestArmor()), E().swapDelayMs)
  }
  async function equipBestArmor () {
    const bot = B()
    if (!ctx.spawned() || ctx.reflex() || ctx.task()) return
    const tiers = E().armorTiers
    const tier = n => { const i = tiers.findIndex(t => n.startsWith(t)); return i < 0 ? 99 : i }
    for (const [dest, [slot, re]] of Object.entries(ARMOR_SLOTS)) {
      const worn = bot.inventory.slots[slot]
      const best = bot.inventory.items().filter(i => re.test(i.name)).sort((a, b) => tier(a.name) - tier(b.name))[0]
      if (best && (!worn || tier(best.name) < tier(worn.name))) { await bot.equip(best, dest); log('armor', `wearing ${best.name}`) }
    }
  }
  // One swing at a mob. A sword hit also sweeps everything next to the target, players too (rule 3): with a player that
  // close, hit with an axe or the bare hand instead; otherwise the best weapon.
  async function hit (e) {
    const bot = B(); const held = bot.heldItem && bot.heldItem.name
    const playerNear = Object.values(bot.players).some(p => p.entity && p.username !== bot.username && p.entity.position.distanceTo(e.position) <= C().sweepGuard)
    if (playerNear) {
      if (/_sword$/.test(held || '')) {
        const axe = bot.inventory.items().find(i => /_axe$/.test(i.name))
        await (axe ? bot.equip(axe, 'hand') : bot.unequip('hand')).catch(() => {})
      }
    } else if (!held || !E().weapons.test(held)) await equipWeapon()
    await bot.lookAt(e.position.offset(0, e.height * 0.8, 0), true)
    bot.attack(e)
  }
  async function equipWeapon () {
    const e = E()
    const score = i => { const t = e.weaponTiers.findIndex(m => i.name.startsWith(m)); return (t < 0 ? 9 : t) * 2 + (i.name.endsWith('_sword') ? 0 : 1) }
    const w = B().inventory.items().filter(i => e.weapons.test(i.name)).sort((a, b) => score(a) - score(b))[0]
    if (w) await B().equip(w, 'hand').catch(() => {})
  }

  return { onHurt, dangerTick, scheduleArmor, equipWeapon, hit, isEating: () => eating }
}
