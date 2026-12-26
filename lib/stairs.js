'use strict'
// Staircases: every route underground. One step = one block to the side and at most one up or down, so the bot never digs
// under its own feet and can always walk back. Used for going down to mine, for tunnels, for the way back and for
// getting out of caves and holes. Tuning: optimization/mining/settings.js `stairs`.
//   plan     A* over the cells the bot can stand in → the cheapest route; digging costs, walking hardly
//   run      digs and walks a route step by step
//   route    where it went down (memory.route, kept over restarts): climbOut goes back the same way
module.exports = function (ctx, S, digSure) {
  const { Vec3, goals, sleep, log, memory, check } = ctx
  const B = () => ctx.bot
  const C = () => S('mining').stairs
  const key = p => `${p.x},${p.y},${p.z}`
  const at = p => B().blockAt(p)
  const feet = () => { const p = B().entity.position; return new Vec3(Math.floor(p.x), Math.floor(p.y + 0.2), Math.floor(p.z)) } // + 0.2: on paths and farmland
  const DIRS = [[1, 0], [0, 1], [-1, 0], [0, -1]]
  const SIDES = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]
  const LIQUID = /water|lava|bubble_column|kelp|seagrass/
  const BAD = /lava|fire|magma|cactus|sweet_berry|powder_snow|cobweb|wither_rose|portal/
  const FALLS = /sand$|gravel$|concrete_powder$/
  const wet = b => LIQUID.test(b.name) || !!(b.getProperties && b.getProperties().waterlogged === true)

  // ---------------------------------------------------------------- what the blocks around are
  const isOpen = b => !!b && b.boundingBox === 'empty' && !wet(b) && !BAD.test(b.name)
  const isFloor = b => !!b && b.boundingBox === 'block' && !BAD.test(b.name) && !/fence|_wall$|_leaves$|door|chest|shulker/.test(b.name)
  // digging it would let water or lava in
  const floods = p => SIDES.some(([x, y, z]) => { const b = at(p.offset(x, y, z)); return !b || wet(b) || /lava/.test(b.name) })
  function digCost (b) {
    if (!b || b.boundingBox === 'empty') return Infinity // liquids and the like
    if (b.diggable === false || b.hardness === null || b.hardness < 0 || b.hardness > 20) return Infinity
    if (ctx.protectedCached(b.position) || floods(b.position)) return Infinity
    const above = at(b.position.offset(0, 1, 0))
    const byHand = b.harvestTools && !B().inventory.items().some(i => b.harvestTools[i.type]) // stone without a pickaxe: possible, but very slow
    return 2 + Math.min(b.hardness, 6) * (byHand ? 10 : 1.5) + (above && FALLS.test(above.name) ? 4 : 0)
  }
  const skyAbove = p => {
    for (let y = 0; y < 100; y++) { const b = at(p.offset(0, y, 0)); if (!b) return true; if (b.boundingBox !== 'empty' && !/_leaves$|_log$/.test(b.name)) return false }
    return true
  }
  // height a player stands at in this column, from the top
  function surfaceY (x, z, around) {
    for (let y = around + 48; y > around - 48; y--) { const b = at(new Vec3(x, y, z)); if (b && b.boundingBox !== 'empty' && !/_leaves$|_log$/.test(b.name)) return y + 1 }
    return around
  }
  // out in the open, not at the bottom of a pit: the land around is not higher
  function atSurface (p) {
    if (!skyAbove(p)) return false
    const around = [[4, 0], [-4, 0], [0, 4], [0, -4], [3, 3], [-3, 3], [3, -3], [-3, -3]].map(([x, z]) => surfaceY(p.x + x, p.z + z, p.y))
    return around.filter(y => y <= p.y + 1).length >= 3
  }

  // Where to start a staircase when it does not work here (in or next to water): the nearest open ground with no water
  // around it and at least 10 blocks from the places in `tried`. → a cell or null
  function dryPlace (tried = []) {
    const me = feet(); const spots = []
    for (let x = -48; x <= 48; x += 4) for (let z = -48; z <= 48; z += 4) spots.push([x, z, Math.hypot(x, z)])
    for (const [x, z] of spots.sort((a, b) => a[2] - b[2])) {
      const p = new Vec3(me.x + x, surfaceY(me.x + x, me.z + z, me.y), me.z + z)
      if (tried.some(t => t.distanceTo(p) < 10) || Math.abs(p.y - me.y) > 20) continue
      if (!isFloor(at(p.offset(0, -1, 0))) || !isOpen(at(p)) || !isOpen(at(p.offset(0, 1, 0))) || ctx.protectedCached(p.offset(0, -1, 0))) continue
      const dry = [3, 6].every(r => [[r, 0], [-r, 0], [0, r], [0, -r]].every(([dx, dz]) => { const b = at(new Vec3(p.x + dx, surfaceY(p.x + dx, p.z + dz, p.y), p.z + dz)); return b && !wet(b) }))
      if (dry) return p
    }
    return null
  }

  // ---------------------------------------------------------------- planning
  // One step from p in direction d, dy = -1, 0 or 1 → { to, clear: the cells that must be open, floor } (top first: what falls comes down before)
  function step (p, [dx, dz], dy) {
    const to = p.offset(dx, dy, dz)
    const clear = dy < 0 ? [to.offset(0, 2, 0), to.offset(0, 1, 0), to] : dy > 0 ? [p.offset(0, 2, 0), to.offset(0, 1, 0), to] : [to.offset(0, 1, 0), to]
    return { to, clear, floor: to.offset(0, -1, 0) }
  }
  // in: isGoal(cell), guess(cell) = estimated cost to go → out: [{ to, clear, floor }] or null.
  // Too far to think through at once: the way to the most promising cell (partial = true), the rest is planned from there.
  // keep: Set of block keys that must stay (the steps of the way back); dig: false = only walk;
  // prefer: Set of cells to walk on if there is a choice
  async function plan (start, isGoal, guess, token, { keep = new Set(), maxNodes = C().maxNodes, dig = true, prefer = null } = {}) {
    const open = new Map(); const cost = new Map(); const ground = new Map()
    const memo = (m, p, f) => { const k = key(p); let v = m.get(k); if (v === undefined) { v = f(at(p), p); m.set(k, v) } return v }
    const costOf = p => memo(cost, p, b => isOpen(b) ? 0 : dig ? digCost(b) : Infinity)
    const floorAt = p => memo(ground, p, b => isFloor(b))
    // binary heap on f
    const heap = []
    const push = n => { let i = heap.push(n) - 1; while (i > 0) { const j = (i - 1) >> 1; if (heap[j].f <= heap[i].f) break; [heap[i], heap[j]] = [heap[j], heap[i]]; i = j } }
    const pop = () => {
      const top = heap[0]; const last = heap.pop()
      if (heap.length) { heap[0] = last; for (let i = 0; ;) { let c = 2 * i + 1; if (c >= heap.length) break; if (c + 1 < heap.length && heap[c + 1].f < heap[c].f) c++; if (heap[i].f <= heap[c].f) break; [heap[i], heap[c]] = [heap[c], heap[i]]; i = c } }
      return top
    }
    const best = new Map()
    const first = guess(start); let closest = null; let closestGuess = first - 15 // worth going there only if it brings it nearer
    const back = node => { const path = []; for (let q = node; q.move; q = q.parent) path.push(q.move); return path.reverse() }
    push({ p: start, g: 0, f: first, dir: -1, parent: null, move: null })
    let n = 0
    for (; heap.length && n < maxNodes; n++) {
      if (n % 400 === 399) { await new Promise(resolve => setImmediate(resolve)); check(token) } // the bot keeps breathing
      const node = pop()
      const id = `${key(node.p)},${node.dir}`
      if (best.get(id) < node.g) continue
      if (isGoal(node.p)) return back(node)
      const left = guess(node.p)
      if (left < closestGuess) { closestGuess = left; closest = node }
      for (let d = 0; d < 4; d++) {
        for (let dy = -1; dy <= 1; dy++) {
          const m = step(node.p, DIRS[d], dy)
          if (!floorAt(m.floor)) continue
          let c = 1; const digs = []
          for (const q of m.clear) { const x = costOf(q); if (x) { c += x; digs.push(q) } if (c === Infinity) break }
          if (c === Infinity) continue
          // nor onto a block this plan has dug away before
          let gone = false
          for (let a = node, i = 0; a && a.move && i < 14 && !gone; i++, a = a.parent) gone = a.move.digs.some(q => q.equals(m.floor))
          if (gone) continue
          m.digs = digs
          if (prefer && !prefer.has(key(m.to))) c += 0.5
          if (digs.length) {
            // never through the steps it came by, neither the remembered ones nor those of this plan
            if (digs.some(q => keep.has(key(q)))) continue
            let a = node; let hit = false
            for (let i = 0; a && i < 14 && !hit; i++, a = a.parent) hit = digs.some(q => q.x === a.p.x && q.z === a.p.z && q.y === a.p.y - 1)
            if (hit) continue
          }
          if (node.dir >= 0 && node.dir !== d) c += digs.length ? 1.5 : 0.1 // straight staircases
          const g = node.g + c; const k = `${key(m.to)},${d}`
          if (best.has(k) && best.get(k) <= g) continue
          best.set(k, g)
          push({ p: m.to, g, f: g + guess(m.to), dir: d, parent: node, move: m })
        }
      }
    }
    return dig && closest && n >= maxNodes ? Object.assign(back(closest), { partial: true }) : null
  }
  const STEP = 5 // roughly what one dug step costs
  const towards = (t, w = 1) => p => w * STEP * Math.max(Math.abs(p.y - t.y), Math.abs(p.x - t.x) + Math.abs(p.z - t.z)) * 0.6

  // ---------------------------------------------------------------- digging and walking
  async function digBlock (p, token) {
    const bot = B()
    for (let i = 0; i < 16; i++) { // sand and gravel fall down again
      const b = at(p)
      if (!b || isOpen(b)) return
      if (digCost(b) === Infinity) throw new Error(`cannot dig ${b.name} at ${key(p)}`)
      while (ctx.isEating()) await sleep(200)
      const tool = bot.pathfinder.bestHarvestTool(b)
      if (tool) await bot.equip(tool, 'hand')
      // digging in the air takes five times longer: stand first
      for (let t = 0; t < 1000 && bot.entity.onGround === false; t += 50) await sleep(50)
      check(token)
      const above = at(p.offset(0, 1, 0))
      await digSure(b, token)
      if (onDug) onDug(b)
      if (above && FALLS.test(above.name)) await sleep(500)
    }
  }
  let onDug = null // told about every block a route digs
  const arrived = q => { const p = B().entity.position; return Math.abs(p.x - q.x - 0.5) < 0.3 && Math.abs(p.z - q.z - 0.5) < 0.3 && Math.abs(p.y - q.y) < 0.6 && B().entity.onGround !== false }
  // walk to a cell next to it (by hand: the pathfinder is slow and sometimes stops for good, see lib/actions.js)
  async function walkTo (q, token) {
    const bot = B()
    for (let tries = 0; tries < 2; tries++) {
      bot.pathfinder.setGoal(null)
      const t0 = Date.now()
      try {
        while (Date.now() - t0 < C().stepTimeoutMs) {
          check(token)
          if (arrived(q)) return
          await bot.lookAt(new Vec3(q.x + 0.5, q.y + 1.6, q.z + 0.5), true)
          bot.setControlState('forward', true)
          bot.setControlState('jump', q.y > bot.entity.position.y + 0.4)
          await sleep(50)
        }
      } finally { bot.setControlState('forward', false); bot.setControlState('jump', false) }
      const t = setTimeout(() => { if (!token.cancelled) ctx.stopMotion() }, 4000)
      try { await bot.pathfinder.goto(new goals.GoalBlock(q.x, q.y, q.z)) } catch {} finally { clearTimeout(t) }
      check(token)
      if (feet().equals(q)) return
    }
    throw new Error(`could not step to ${key(q)}`)
  }
  async function run (path, token, enough) {
    for (const m of path) {
      check(token)
      for (const q of m.clear) { if (enough && enough()) return; await digBlock(q, token) }
      if (!isFloor(at(m.floor))) throw new Error(`no floor at ${key(m.floor)}`)
      await walkTo(m.to, token)
      remember(m.to)
    }
  }
  // plan and run; something changed on the way (gravel, a cave, pushed away): plan again from where it is
  // opts.enough: () → true: stop here, it has what it came for
  async function go (isGoal, guess, token, opts = {}) {
    for (let i = 0, legs = 0; i < 6 && legs < 30; legs++) {
      check(token)
      const start = feet()
      if (isGoal(start) || (opts.enough && opts.enough())) return true
      const path = await plan(start, isGoal, guess, token, { keep: keepSet(), ...opts })
      if (!path) return false
      try { await run(path, token, opts.enough) } catch (e) { i++; check(token); log('stairs', `${e.message}, planning again`); await sleep(300) }
    }
    return isGoal(feet())
  }

  // ---------------------------------------------------------------- the way back
  const route = () => memory.route && memory.route.dim === B().game.dimension ? memory.route : null
  function begin (entry = feet()) { if (!route()) { memory.route = { dim: B().game.dimension, entry: [entry.x, entry.y, entry.z], cells: [[entry.x, entry.y, entry.z]] }; memory.save() } return route() }
  function remember (p) {
    const r = route()
    if (!r || r.cells.some(c => c[0] === p.x && c[1] === p.y && c[2] === p.z)) return
    r.cells.push([p.x, p.y, p.z]); memory.save()
  }
  const forget = () => { if (memory.route) { memory.route = null; memory.save() } }
  const keepSet = () => new Set(((route() || {}).cells || []).map(([x, y, z]) => `${x},${y - 1},${z}`))
  const underground = () => { const r = route(); return !!r && r.cells.some(c => Math.hypot(c[0] - feet().x, c[1] - feet().y, c[2] - feet().z) < 12) && !(feet().y >= r.entry[1] && atSurface(feet())) }

  // Can it walk (no digging, one block up, up to three down) to the surface from here?
  function trapped () {
    const start = feet(); const seen = new Set([key(start)]); const todo = [start]
    for (let n = 0; todo.length && n < C().trappedCells; n++) {
      const p = todo.shift()
      if (atSurface(p)) return false
      for (const [dx, dz] of DIRS) {
        for (const dy of [1, 0, -1, -2, -3]) {
          const q = p.offset(dx, dy, dz)
          if (seen.has(key(q)) || !isFloor(at(q.offset(0, -1, 0))) || !isOpen(at(q)) || !isOpen(at(q.offset(0, 1, 0)))) continue
          if (dy > 0 && !isOpen(at(p.offset(0, 2, 0)))) continue
          seen.add(key(q)); todo.push(q)
        }
      }
    }
    return true
  }
  // Back up: the way it came down, or, with none (fallen into a cave), a new staircase to the surface. → true when out
  async function climbOut (token) {
    const r = route()
    if (r && r.cells.length < 2) forget()
    else if (r) {
      const entry = new Vec3(...r.entry)
      log('stairs', `going back up the way it came, to ${r.entry.join(',')}`)
      if (underground()) {
        const there = p => p.equals(entry)
        const far = p => Math.max(Math.abs(p.y - entry.y), Math.abs(p.x - entry.x) + Math.abs(p.z - entry.z))
        const prefer = new Set(r.cells.map(c => c.join(',')))
        // on foot over its own steps; only where something fell in or is missing, dig
        if (await go(there, far, token, { dig: false, prefer }) || await go(there, far, token, { prefer })) { forget(); return true }
        check(token)
        log('stairs', 'the way back is blocked')
      }
      forget()
    }
    if (!trapped()) return true
    const from = feet(); const top = surfaceY(from.x, from.z, from.y)
    log('stairs', `no way out at ${key(from)}, digging a staircase up`)
    const ok = await go(atSurface, p => Math.max(0, top - p.y) * STEP * 1.6, token, { maxNodes: C().maxNodes * 2 })
    log('stairs', ok ? `out at ${key(feet())}` : 'found no safe way up')
    return ok
  }

  return {
    feet, key, isOpen, isFloor, floods, digCost, digBlock, skyAbove, atSurface, dryPlace, go, towards, begin, route, forget, keepSet, underground, trapped, climbOut,
    // fn runs with every block the routes dig reported to `report`
    watching: async (report, fn) => { const old = onDug; onDug = report; try { return await fn() } finally { onDug = old } }
  }
}
