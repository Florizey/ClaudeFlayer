'use strict'
// How the bot moves during different orders, and what it does when it is stuck. Settings first, then one block per topic:
//   settings   every number about moving; the code reads them with ctx.opt('movement')
//   goals      where to stand to dig a block, or to throw items to a player
//   profiles   what the pathfinder may do: walk only, or dig and place step blocks; which ways it avoids
//   stairs     every route underground, and the way back up
//   walking    doors, getting unstuck, walking to a goal, finding players, bases, searching
//   boats      sits down in a boat when the player does, gets out when they do
//   commands   goto, come, follow, walk, look, climb, stairs, board, leave
// How it digs is in skills.js; falling into water, lava and fights are in reflexes.js.

// ================================================================ settings
const settings = {
  sprint: true,
  // a player's base: place=base. names: what counts as "base"; answerSec: time to answer "Where is your base located?";
  // here: answers meaning "where I stand"; objects: what is noted there (memory.bases)
  base: {
    names: /^((my|the|our|his|her|their)\s+)?(base|home)$/i,
    answerSec: 60,
    here: /\b(here|my position|where i('?m| am| stand)|at me|near me|this (is it|place))\b/i,
    arriveRange: 6, radius: 24, maxEach: 32,
    objects: { chest: /^(chest|trapped_chest|barrel)$/, door: /_door$/, bed: /_bed$/, crafting_table: /^crafting_table$/, furnace: /^(furnace|blast_furnace|smoker)$/ }
  },
  parkour: true,
  thinkTimeoutMs: 5000, // how long the pathfinder may plan one route
  closeDoorsBehind: true,
  doorSearchRadius: 12, // look for a door this far away when a walk ends short of its goal
  // Doors, gates, ladders and trapdoors: when some are this close (radius) to it or to where it wants to go, it looks for the way with
  // them itself. cells: looks at no more; greed: > 1 finds a way sooner, not always the shortest; doorCost: around a house rather than through it
  buildings: { radius: 16, maxAway: 48, cells: 5000, greed: 1.2, doorCost: 5, stepMs: 2500, tries: 4 },
  swimAcross: 40, // looks this far for the other side of water that is in the way
  stages: 6, stageFrom: 24, // no way found to a goal at least this far: walk there in up to this many parts
  retries: 4, // door / leaves / step-up attempts when a walk ends short of its goal
  roundSec: 15, // walks this long without leaving a circle of 3 blocks: stuck as well
  stallSec: 6, // standing still this long during a walk: it is stuck (longer than thinkTimeoutMs)
  stallTries: 3, // step aside and try again this many times
  // On the way to a player: a walk of at least `from` seconds that is a detour (`detour` times as long as straight there) is
  // compared with digging through, in seconds with the tools it carries. It digs only when that is `gain` times faster.
  shortcut: { from: 7, detour: 1.8, gain: 1.1, walk: 4.6, swim: 2, step: 0.25, dig: 0.15 }, // walk, swim: blocks per second; step, dig: seconds for a cell and on top of each dug block
  stepUpWhenStuck: true, // last resort: allow placing step blocks it carries (never next to builds)
  treeDown: { layers: 8, pillar: 40, fall: 5 }, // on top of a tree: down through its leaves, never a longer fall than this
  followDistance: 7, // "follow me": keeps about this far away, the owner's choice. Standing by without an order: tuning.js idle
  followStep: 3, // following: plans again when the player has gone this far; the library waits for a whole followDistance
  followStillMs: 900, // following, but standing too far away for this long: sets off again
  comeRange: 2, // "come" stops this close to the player
  gotoRange: 1, // goto x y z stops this close (player= uses comeRange)
  reachTries: 4, // go after a player who keeps walking this many times
  // nothing found within the search range: walk this far away from players and builds and look again, `steps` times
  // far: for blocks on the surface (wood, sand ...): straight on until it finds some. Calculated on 2100 places without a tree in sight:
  // straight on finds one the soonest (95 % within 350 blocks), a new direction every time by far the latest; 50 blocks do for half of them
  explore: { steps: 5, blocks: 10, walkTimeoutMs: 12000, lookMs: 700, far: { steps: 100, blocks: 16, lookMs: 300 },
    uphill: { blocks: /emerald_ore$/, from: 90, higher: 12, look: [32, 56, 80], fresh: 40 } }, // found only in mountains: searched far away, toward land this high and so much higher than here, not where it was already
  giveRange: 2, // distance to a player when handing items over
  // ---- water, lava, holes. Lava and fire are never walked through (pathfinder blocksToAvoid).
  // extra cost of each water step, in steps on land: swimming takes about twice as long. So it stays dry when the way round is about as
  // quick, and swims when the way round takes longer
  waterCost: 2,
  swimMs: 7000, // swimming somewhere by hand (a floating item, the bank) takes no longer than this
  waterCostSwim: 1, // ...once the player said yes to the swimming question (swim)
  maxDropDown: 3, // highest drop it walks down on purpose; also no long drops into water
  lavaEdgeCost: 30, // extra cost of a step next to lava (no walking along or jumping over lava when there is another way)
  holeEdgeCost: 10, // extra cost of a step at the edge of a hole...
  holeDepth: 4, // ...this deep or deeper
  // water and fall danger zones: where it fell in during a task, avoided for a while (kept in src/cache/<bot>/<server>/memory.json)
  dangers: {
    radius: 2, // blocks around the spot
    minutes: 30, // how long a zone lasts
    cost: 60, // extra path cost of every step inside a zone (avoided when possible, not forbidden)
    waterCost: 3, // the same for water it fell into: a little further away from it, still across when that is quicker
    fallBlocks: 4, // a fall this deep during a task marks the edge it fell from
    landRadius: 16, // how far it looks for dry land after falling into water
    getOutMs: 20000, digOutMs: 60000, // gives up swimming out after this long; while it digs steps out of the water, after this long
    stuckMs: 2000, byHandMs: 3000, // swimming out: no closer to land after stuckMs → swim there by hand for byHandMs
    pondMax: 24, pondCells: 1200, // fell into water: the whole connected water (this far, this many columns) is avoided, not one spot
    buriedMs: 400, // its head is in a block for so long: digs itself free
    airBelow: 17, airCells: 6000, // under water with a ceiling above and less air than this: swims the way to the nearest air, looking through this many cells
    surfaceStuckMs: 2500, // low air and jumping has not lifted it a block after this long: swims to dry land instead
    idleWaterMs: 4000, // idle in the water this long: it gets out
    noReflexTasks: /^(follow|come)$/ // following or coming to a player: water is the player's choice
  },

  // Everything dug with a pickaxe or shovel that does not lie open on the surface: down a staircase, mine there to the
  // side, back up the same way (the stairs block below). Never straight down.
  stairs: {
    quick: true, // digs on without waiting for the server's answer to every block, and while it walks
    putBack: 4, doubtMs: 15000, // put back so often by the server on one step: digs the blocks there again, and waits for its answers for so long
    lavaCost: 60, // a step right beside lava
    digAfloat: 5, // digging while it swims takes so many times as long: rather swims on to a bank of earth than through stone by hand
    depth: 3, // always at least this many blocks down, whatever it digs
    places: 8, // no safe staircase here (water): go to dry ground nearby and try again, this many times (2 each)
    maxNodes: 40000, // how long to think about one route
    stepTimeoutMs: 2500, // walking one step takes longer than this: plan again
    stepBlocks: /^(dirt|cobblestone|cobbled_deepslate|stone|deepslate|andesite|diorite|granite|tuff|netherrack)$/, // what it builds up with to get out
    digTo: 64, // no way on foot to a goal at most this far: a way with digging and swimming, planned by the staircases
    wide: 16, wideRise: 8, // the bottom of a ravine is not the surface: this far away the land is at most so much higher, on three sides
    trappedCells: 1200 // looks this far for a way out on foot before it digs one
  },

  // boats: the player sits in one → the bot sits down with them, in their boat or the nearest free one; they get out → it does too
  boats: {
    kinds: /(^|_)(boat|raft)$/, seats: 2, // a boat with a chest has one seat
    range: 16, // a player this close counts
    reach: 3.5, tryEveryMs: 1500, walkTimeoutMs: 8000,
    aloneMs: 500 // the player is out of the boat for this long: it gets out too
  }
}

// ================================================================ goals
// Where must the bot stand to dig a block? in: block position → out: a pathfinder goal.
// The library's own GoalLookAtBlock measures from the feet and adds the eye height the wrong way round, so nothing more
// than two blocks above the feet counts as reachable. This one measures from the eyes, like the game does.
const EYES = 1.6
const REACH = 4.4 // the game allows 4.5 in survival

// Follow a player: like the library's goal, but plans again after `step` blocks and never in the middle of digging or placing
function followGoal (goals, bot, entity, distance, step) {
  const goal = new goals.GoalFollow(entity, distance)
  goal.hasChanged = () => {
    const p = entity.position.floored()
    if (Math.hypot(goal.x - p.x, goal.y - p.y, goal.z - p.z) <= step || entity.position.distanceTo(bot.entity.position) <= distance) return false
    if (bot.pathfinder.isMining() || bot.pathfinder.isBuilding()) return false
    goal.x = p.x; goal.y = p.y; goal.z = p.z
    return true
  }
  return goal
}

function digGoal (goals, pos, world, dry = () => true) { // dry: (cell) → not in the water: there it sinks and digs five times slower
  const goal = new goals.GoalLookAtBlock(pos, world, { reach: REACH, entityHeight: EYES })
  const seen = goal.isEnd
  goal.isEnd = node => {
    if (node.x === pos.x && node.z === pos.z && node.y > pos.y) return false // never the block it stands on
    const gap = (eye, low) => Math.max(low - eye, 0, eye - low - 1)
    const d = Math.hypot(gap(node.x + 0.5, pos.x), gap(node.y + EYES, pos.y), gap(node.z + 0.5, pos.z)) // eyes → nearest side of the block, like the game
    if (d > REACH || !dry(node)) return false
    goal.reach = REACH + 2 * EYES // the distance is settled, the library only has to check that the block is in view
    try { return seen.call(goal, node) } finally { goal.reach = REACH }
  }
  return goal
}

// Where to stand to throw items to a player? in: their position, the height of the ground under them, the distance
// → out: a goal on their level (never down in a hole), that far away: a thrown item lands at their feet.
function throwGoal (goals, pos, ground, distance, dry = () => true) { // dry: (cell) → not in the water, where it bobs and aims badly
  const goal = new goals.GoalNear(Math.floor(pos.x), ground, Math.floor(pos.z), distance)
  goal.isEnd = n => Math.abs(Math.hypot(n.x + 0.5 - pos.x, n.z + 0.5 - pos.z) - distance) <= 0.5 && n.y >= ground && n.y <= ground + 1 && dry(n)
  goal.ring = distance
  return goal
}

// Blocks the pathfinder takes for something they are not
function oddBlocks (m, registry) {
  const id = name => (registry.blocksByName[name] || {}).id
  if (m.carpets) m.carpets.delete(id('lily_pad')) // flat like a carpet, but it lies on the water: no way leads down through it
  if (m.fences) m.fences.add(id('pointed_dripstone')) // never on top of one: the server moves each a little aside, the engine does not know where to, and the bot is put back again and again
}
// Running jumps over lava: at most one block of it, a longer one falls short too often. in: the Movements, (x, y, z) → is lava there?
function noLavaJumps (m, lava) {
  const jump = m.getMoveParkourForward; if (!jump) return
  m.getMoveParkourForward = function (node, dir, neighbors) {
    const all = []; jump.call(this, node, dir, all)
    for (const to of all) {
      const far = Math.max(Math.abs(to.x - node.x), Math.abs(to.z - node.z)); let over = false
      for (let d = 1; d < far && !over; d++) for (let y = 0; y <= 4 && !over; y++) over = lava(node.x + dir.x * d, node.y - y, node.z + dir.z * d)
      if (!over || far <= 2) neighbors.push(to)
    }
  }
}

// ================================================================ profiles: what the pathfinder may do and which ways it avoids.
// Default: never breaks or places blocks while walking. Mining: may dig and scaffold, never at or near protected blocks
function profiles (ctx) {
  const B = () => ctx.bot
  function makeMoves ({ dig = false, scaffold = false, swim = false, leaves = false } = {}) {
    const s = ctx.opt('movement'); const bot = B()
    const m = new ctx.Movements(bot)
    m.allowSprinting = s.sprint
    m.allowParkour = s.parkour
    noLavaJumps(m, (x, y, z) => /lava/.test((bot.blockAt(new ctx.Vec3(x, y, z), false) || {}).name || ''))
    m.canOpenDoors = false // the pathfinder's own door logic is unreliable: passDoor does it
    m.canDig = dig || leaves
    const bush = B().registry.blocksByName.sweet_berry_bush; if (bush) m.blocksToAvoid.add(bush.id) // it hurts
    oddBlocks(m, bot.registry)
    if (leaves && !dig) { // a way blocked by leaves that grew there: only those may be broken
      const safe = m.safeToBreak.bind(m)
      m.safeToBreak = b => /_leaves$/.test(b.name) && String((b.getProperties && b.getProperties().persistent) ?? false) !== 'true' && !ctx.protectedCached(b.position) && safe(b)
    }
    if (m.canDig) { // never straight down: neither the block under its feet nor a drop of more than one
      m.getMoveDown = () => {}
      m.maxDropDown = 2 // counted to the floor: one step
      m.infiniteLiquidDropdownDistance = false
    }
    if (!scaffold) { m.scafoldingBlocks = []; m.allow1by1towers = false }
    // water: around it when possible, unless the player said yes to swimming; no long drops, not even into water
    m.liquidCost = swim || ctx.swimAllowed() ? s.waterCostSwim : s.waterCost
    m.maxDropDown = s.maxDropDown
    m.infiniteLiquidDropdownDistance = false
    // b.position is missing for a block in a chunk that is not loaded (the pathfinder's stand-in): no extra cost then
    m.exclusionAreasStep = [b => b && b.position ? ctx.memory.dangerCost(b.position, nearWater) + edgeCost(b.position, s) + mobCost(b.position) + (swim || ctx.swimAllowed() ? 0 : deepCost(b)) : 0] // where it fell in before, lava and hole edges, creepers, the bottom of a lake
    m.exclusionAreasBreak = [b => b && b.position && ctx.protectedCached(b.position) ? 1000 : 0]
    m.exclusionAreasPlace = [b => b && b.position && ctx.placeBlockedCached(b.position) ? 1000 : 0]
    return m
  }
  // extra path cost near a mob it runs away from (combat.avoid), so that its ways lead around it
  let feared = []; let fearedAt = 0
  // how far the next of them is from p, on the ground; with `from`: from the straight way between the two
  function creeperFrom (p, from = p) {
    const a = ctx.opt('combat').avoid
    if (Date.now() - fearedAt > 500) { fearedAt = Date.now(); feared = Object.values(B().entities).filter(e => e.position && a.mobs.test(e.name)).map(e => e.position.clone()) }
    return Math.min(Infinity, ...feared.filter(q => Math.abs(q.y - p.y) <= 4).map(q => { const x = p.x - from.x; const z = p.z - from.z; const t = Math.max(0, Math.min(1, ((q.x - from.x) * x + (q.z - from.z) * z) / (x * x + z * z || 1))); return Math.hypot(q.x - from.x - t * x, q.z - from.z - t * z) }))
  }
  const mobCost = p => { const a = ctx.opt('combat').avoid; return creeperFrom(p) <= a.near + 1 ? a.stepCost : 0 }
  ctx.creeperFrom = creeperFrom
  ctx.creepers = () => Object.values(B().entities).filter(e => e.position && ctx.opt('combat').avoid.mobs.test(e.name)).map(e => e.position.clone())
  // extra path cost of standing at p (feet): next to lava, or at the edge of a deep hole
  const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]]
  // p (feet) is in water, on it, or at its edge: where a pond zone counts
  function nearWater (p) {
    const w = q => ctx.isWater(B().blockAt(q))
    if (w(p) || w(p.offset(0, -1, 0))) return true
    return SIDES.some(([dx, dz]) => w(p.offset(dx, 0, dz)) || w(p.offset(dx, -1, dz)))
  }
  // two or more blocks of water above it: it floats, no way leads along down there
  const deepCost = b => [0, 1, 2].every(y => ctx.isWater(B().blockAt(b.position.offset(0, y, 0)))) ? 100 : 0
  function edgeCost (p, s) {
    let c = 0
    for (const [dx, dz] of SIDES) {
      const below = B().blockAt(p.offset(dx, -1, dz))
      if (!below) continue
      if (below.name === 'lava' || (B().blockAt(p.offset(dx, 0, dz)) || {}).name === 'lava') { c = Math.max(c, s.lavaEdgeCost); continue }
      if (below.boundingBox !== 'empty' || below.name === 'water') continue
      let deep = true
      for (let dy = 2; dy <= s.holeDepth && deep; dy++) { const b = B().blockAt(p.offset(dx, -dy, dz)); deep = !!b && b.boundingBox === 'empty' && b.name !== 'water' }
      if (deep) c = Math.max(c, s.holeEdgeCost)
    }
    return c
  }
  return { makeMoves }
}

// ================================================================ stairs: every route underground. One step = one block to the side and at most one up or down, so the bot
// never digs under its own feet and can always walk back.
//   plan   A* over the cells it can stand in: digging costs, walking hardly      go   plans and runs a route
//   route  where it went down (memory.route, kept over restarts): climbOut goes back the same way
function staircases (ctx) {
  const { Vec3, goals, sleep, log, memory, check } = ctx
  const S = name => ctx.opt(name)
  const B = () => ctx.bot
  const C = () => S('movement').stairs
  const key = p => `${p.x},${p.y},${p.z}`
  const at = p => B().blockAt(p)
  const feet = () => { const p = B().entity.position; return new Vec3(Math.floor(p.x), Math.floor(p.y + 0.2), Math.floor(p.z)) } // + 0.2: on paths and farmland
  const DIRS = [[1, 0], [0, 1], [-1, 0], [0, -1]]
  const SIDES = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]
  const LIQUID = /water|lava|bubble_column|kelp|seagrass/
  const BAD = /lava|fire|magma|cactus|sweet_berry|powder_snow|cobweb|wither_rose|portal/
  const FALLS = /sand$|gravel$|concrete_powder$/
  const wet = b => LIQUID.test(b.name || '') || !!(b.getProperties && b.getProperties().waterlogged === true)

  // ---------------------------------------------------------------- what the blocks around are
  const isOpen = b => !!b && b.boundingBox === 'empty' && !wet(b) && !BAD.test(b.name)
  const hot = p => [[0, 0], ...DIRS].some(([x, z]) => [0, 1].some(y => /lava/.test((at(p.offset(x, y, z)) || {}).name || ''))) // lava right beside a cell to stand in: it flows, and burns from there
  const surfaceWater = b => b.boundingBox === 'empty' && wet(b) && !/lava/.test(b.name)
  // sand and gravel with nothing below them hang there only until something beside them changes, like the block that is dug
  const hangs = b => { if (!FALLS.test(b.name) || !b.position) return false; for (let i = 1; i < 40; i++) { const u = at(b.position.offset(0, -i, 0)); if (!u || u.boundingBox !== 'block') return true; if (!FALLS.test(u.name)) return false } return true }
  const isFloor = b => !!b && b.boundingBox === 'block' && !hangs(b) && !BAD.test(b.name) && !/fence|_wall$|_leaves$|door|chest|shulker|pointed_dripstone/.test(b.name) // a dripstone breaks off under its feet
  // digging it would let water or lava in
  // digging its way out of the water. 1: what is only below a block does not come up through it; 2: water may flow in, it swims anyway
  let afloat = 0
  const floods = p => SIDES.some(([x, y, z]) => { if ((afloat === 2 || (afloat && y < 0)) && !/lava/.test((at(p.offset(x, y, z)) || { name: 'lava' }).name)) return false; const b = at(p.offset(x, y, z)); return !b || wet(b) || /lava/.test(b.name) })
  function digCost (b) {
    if (!b || b.boundingBox === 'empty') return Infinity // liquids and the like
    if (b.diggable === false || b.hardness === null || b.hardness < 0 || b.hardness > 20) return Infinity
    if (ctx.protectedCached(b.position) || floods(b.position)) return Infinity
    let sand = 0; while (sand < 40 && FALLS.test((at(b.position.offset(0, sand + 1, 0)) || {}).name || '')) sand++ // all of it comes down
    const top = sand && at(b.position.offset(0, sand + 1, 0)); if (top && wet(top) && afloat !== 2) return Infinity // and the lake after it
    const byHand = b.harvestTools && !B().inventory.items().some(i => b.harvestTools[i.type]) // stone without a pickaxe: possible, but very slow
    return 2 + Math.min(b.hardness, 6) * (byHand ? 10 : 1.5) + 4 * sand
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
  // the top of water it can swim in: air above it
  const surface = p => { const b = at(p); return !!b && b.boundingBox === 'empty' && wet(b) && !/lava/.test(b.name) && isOpen(at(p.offset(0, 1, 0))) }
  // out in the open, not at the bottom of a pit: the land around is not higher
  function atSurface (p) {
    if (!skyAbove(p)) return false
    // near and further away: in the corner of a wide pit the near ones are still in the pit
    return [[4, 1], [9, 1], [C().wide, C().wideRise]].every(([r, rise]) => landAround(p, r) <= p.y + rise)
  }
  // the height that at least three of eight sides do not go over, r blocks away
  function landAround (p, r) {
    const c = Math.round(r * 0.7)
    return [[r, 0], [-r, 0], [0, r], [0, -r], [c, c], [-c, c], [c, -c], [-c, -c]].map(([x, z]) => surfaceY(p.x + x, p.z + z, p.y)).sort((a, b) => a - b)[2]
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
  // One step from p in direction d, dy = -1, 0 or 1 (-2, -3: a drop that does not hurt) → { to, clear: the cells that must be open, floor } (top first: what falls comes down before)
  function step (p, [dx, dz], dy) {
    const to = p.offset(dx, dy, dz)
    const clear = dy < 0 ? Array.from({ length: 2 - dy }, (_, i) => p.offset(dx, 1 - i, dz)) : dy > 0 ? [p.offset(0, 2, 0), to.offset(0, 1, 0), to] : [to.offset(0, 1, 0), to]
    return { to, clear, floor: to.offset(0, -1, 0) }
  }
  // in: isGoal(cell), guess(cell) = estimated cost to go → out: [{ to, clear, floor }] or null.
  // Too far to think through at once: the way to the most promising cell (partial = true), the rest is planned from there.
  // keep: Set of block keys that must stay (the steps of the way back); dig: false = only walk;
  // prefer: Set of cells to walk on if there is a choice; swim: may also swim, at the surface
  async function plan (start, isGoal, guess, token, { keep = new Set(), maxNodes = C().maxNodes, dig = true, prefer = null, swim = false } = {}) {
    const open = new Map(); const cost = new Map(); const ground = new Map()
    const memo = (m, p, f) => { const k = key(p); let v = m.get(k); if (v === undefined) { v = f(at(p), p); m.set(k, v) } return v }
    const costOf = p => memo(cost, p, b => isOpen(b) ? 0 : dig ? digCost(b) : Infinity)
    const floorAt = p => memo(ground, p, b => isFloor(b))
    const [scareAt, scareCost] = ctx.opt('combat').avoid.dig; const scare = new Map(); const scares = p => memo(scare, p, () => ctx.creeperFrom(p) < scareAt ? scareCost : 0)
    const heats = new Map(); const heat = p => memo(heats, p, () => hot(p))
    const pool = new Map(); const swims = p => swim && memo(pool, p, () => surface(p))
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
        for (let dy = swim ? -3 : -1; dy <= 1; dy++) {
          const m = step(node.p, DIRS[d], dy)
          const wade = swims(m.to)
          if (!wade && !floorAt(m.floor)) continue
          if (wade) { m.swim = true; m.clear = m.clear.filter(q => !q.equals(m.to)) }
          let c = wade ? 2.5 : 1; const digs = []
          const slow = swims(node.p) ? C().digAfloat : 1 // it has no ground under its feet
          for (const q of m.clear) { const x = costOf(q); if (x) { c += x * slow; digs.push(q) } if (c === Infinity) break }
          if (c === Infinity) continue
          // nor onto a block this plan has dug away before
          let gone = false
          for (let a = node, i = 0; a && a.move && i < 14 && !gone; i++, a = a.parent) gone = a.move.digs.some(q => q.equals(m.floor))
          if (gone) continue
          m.digs = digs; c += scares(m.to); if ((m.hot = heat(m.to))) c += C().lavaCost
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
  // quick: does not wait for the server to say that it is gone; the step into it would fail then, and it plans again
  async function digBlock (p, token, quick = false) {
    const bot = B()
    for (let i = 0; i < 16; i++) { // sand and gravel fall down again
      const b = at(p)
      if (!b || isOpen(b) || (afloat && surfaceWater(b))) return
      if (digCost(b) === Infinity || ctx.isProtected(p)) throw new Error(`cannot dig ${b.name} at ${key(p)} (${ctx.underPlayer(p) ? 'a player stands there' : ctx.isProtected(p) || (floods(p) ? 'water or lava beside it' : 'too hard')})`)
      while (ctx.isEating()) await sleep(200)
      const tool = bot.pathfinder.bestHarvestTool(b)
      if (tool) await bot.equip(tool, 'hand')
      // digging in the air takes five times longer: stand first. In the water it stays up meanwhile
      if (bot.entity.isInWater) bot.setControlState('jump', true)
      else for (let t = 0; t < 1000 && bot.entity.onGround === false; t += 50) await sleep(50)
      check(token)
      const above = at(p.offset(0, 1, 0))
      quickly.push({ pos: p.clone(), stateId: b.stateId }); if (quickly.length > 12) quickly.shift()
      try { await ctx.digSure(b, token, quick && Date.now() > doubt && !FALLS.test(b.name) && !(above && FALLS.test(above.name))) } finally { if (bot.entity.isInWater) bot.setControlState('jump', false) }
      if (onDug) onDug(b)
      if (above && FALLS.test(above.name)) await sleep(500)
    }
  }
  // The server puts the bot back again and again: it still has a block where the bot dug one. Which one it does not say, so those around
  // the bot count as there again, and are dug once more, this time waiting for its answer
  const quickly = []; let doubt = 0 // the last blocks dug; until when it waits for every answer
  function distrust () {
    doubt = Date.now() + C().doubtMs; const me = B().entity.position; let n = 0
    for (const { pos, stateId } of quickly.splice(0)) if (stateId && isOpen(at(pos)) && pos.offset(0.5, 0.5, 0.5).distanceTo(me.offset(0, 1, 0)) < 2.6 && !pos.equals(feet()) && !pos.equals(feet().offset(0, 1, 0))) { B()._updateBlockState(pos, stateId); n++ }
    return n
  }
  let onDug = null // told about every block a route digs
  const arrived = q => { const p = B().entity.position; if (surface(q)) return Math.abs(p.x - q.x - 0.5) < 0.45 && Math.abs(p.z - q.z - 0.5) < 0.45 && Math.abs(p.y - q.y) < 1.1; return Math.abs(p.x - q.x - 0.5) < 0.3 && Math.abs(p.z - q.z - 0.5) < 0.3 && Math.abs(p.y - q.y) < 0.6 && B().entity.onGround !== false }
  // walk to a cell next to it (by hand: the pathfinder is slow and sometimes stops for good)
  async function walkTo (q, token, clear = []) {
    const bot = B(); let back = 0; const onBack = () => { back++ }; bot.on('forcedMove', onBack)
    try { for (let tries = 0; tries < 2; tries++) {
      bot.pathfinder.setGoal(null)
      const t0 = Date.now()
      try {
        while (Date.now() - t0 < C().stepTimeoutMs) {
          check(token)
          if (arrived(q)) return
          if (back >= C().putBack) { const n = distrust(); throw new Error(`the server puts it back at ${key(feet())}, digging ${n} blocks there again`) }
          const shut = clear.find(c => (at(c) || {}).boundingBox === 'block'); if (shut) throw new Error(`${at(shut).name} is back at ${key(shut)}`) // the server did not agree, or something fell there
          await bot.lookAt(new Vec3(q.x + 0.5, q.y + 1.6, q.z + 0.5), true)
          bot.setControlState('forward', true)
          bot.setControlState('jump', bot.entity.isInWater || q.y > bot.entity.position.y + 0.4)
          await sleep(50)
        }
      } finally { bot.setControlState('forward', false); bot.setControlState('jump', false) }
      const t = setTimeout(() => { if (!token.cancelled) ctx.stopMotion() }, 4000)
      try { await bot.pathfinder.goto(new goals.GoalBlock(q.x, q.y, q.z)) } catch {} finally { clearTimeout(t) }
      check(token)
      if (feet().equals(q) || arrived(q)) return
    } } finally { bot.removeListener('forcedMove', onBack) }
    throw new Error(`could not step to ${key(q)}`)
  }
  async function run (path, token, enough) {
    const quick = C().quick
    // straight on over level ground: the first block of the next step is dug while it walks. Not on stairs, in the air it takes five times as long
    const level = (m, n) => !!n && !m.swim && !n.swim && !!m.floor && !!n.floor && m.to.y === n.to.y && m.to.y === feet().y && n.to.x - m.to.x === m.to.x - feet().x && n.to.z - m.to.z === m.to.z - feet().z && isFloor(at(n.floor))
    for (const [i, m] of path.entries()) {
      check(token)
      for (const q of m.clear) { if (enough && enough()) return; await digBlock(q, token, quick) }
      if (!m.swim && !isFloor(at(m.floor))) throw new Error(`no floor at ${key(m.floor)}`)
      if (!m.hot && hot(m.to) && !hot(feet())) throw new Error(`lava came to ${key(m.to)}`)
      const next = path[i + 1]; const ahead = quick && level(m, next) && !(enough && enough()) && next.clear.find(q => { const b = at(q); return b && !isOpen(b) && !FALLS.test(b.name) })
      const digging = ahead ? digBlock(ahead, token, true).catch(e => { if (e instanceof TypeError || e instanceof ReferenceError) throw e }) : null // what goes wrong there shows again in its own turn
      try { await walkTo(m.to, token, m.clear) } finally { await digging }
      remember(m.to)
    }
  }
  // plan and run; something changed on the way (gravel, a cave, pushed away): plan again from where it is
  // opts.enough: () → true: stop here, it has what it came for
  async function go (isGoal, guess, token, opts = {}) {
    for (let i = 0, legs = 0; i < 6 && legs < 30; legs++) {
      check(token)
      let start = feet()
      if (opts.swim && !surface(start) && wet(at(start) || {})) start = [1, 2, 3].map(up => start.offset(0, up, 0)).find((q, i, all) => surface(q) && all.slice(0, i).every(u => wet(at(u) || {}))) || start // bobbing: it is a block below the surface now and then. Not with a ceiling above
      if (isGoal(start) || (opts.enough && opts.enough())) return true
      const path = await plan(start, isGoal, guess, token, { keep: keepSet(), ...opts })
      if (!path) return false
      try { await run(path, token, opts.enough) } catch (e) { i++; check(token); log('stairs', `${e.message}, planning again`); await sleep(300) }
    }
    return isGoal(feet())
  }

  // A way to a goal nobody can walk to: down from a rock, out of deep water over a steep bank, through a wall of earth.
  // Digs steps, swims at the surface, never through builds, never straight down. → whether it is there
  async function digTo (goal, target, token) {
    if (B().entity.position.distanceTo(target) > C().digTo) return false
    log('stairs', `no way on foot from ${key(feet())} to ${key(target.floored())}, digging and swimming where needed`)
    ctx.crossingWater(true)
    try { return await go(p => goal.isEnd(p), p => 1.5 * Math.max(Math.abs(p.y - target.y), Math.abs(p.x - target.x) + Math.abs(p.z - target.z)), token, { swim: true }) } finally { ctx.crossingWater(false) }
  }

  // Out of water whose edge is too high to climb (a pit, a steep bank): swims to the side where it is easiest and digs steps up to
  // open ground there, or at least to a dry place. The rest of the way is then like any other. → whether it is out
  async function digAshore (token) {
    const bot = B()
    try { // from the surface: a way out starts there
      for (const end = Date.now() + 3000; bot.entity.isInWater && !surface(feet()) && Date.now() < end; await sleep(100)) { check(token); bot.setControlState('jump', true) }
    } finally { bot.setControlState('jump', false) }
    const start = feet(); const near = p => p.distanceTo(start) <= S('movement').dangers.landRadius
    const dry = p => isOpen(at(p)) && isFloor(at(p.offset(0, -1, 0))) && near(p)
    log('stairs', `the edge of the water is too high at ${key(start)}, digging steps out of it`)
    try {
      for (afloat = 1; afloat < 3; afloat++) for (const good of [p => dry(p) && skyAbove(p), dry]) if (await go(good, () => 0, token, { swim: true })) return true
    } finally { afloat = 0 }
    return false
  }

  // Digging to a goal instead of a long way round. Open ground is walked as usual, only what is in the way is dug.
  const through = (goal, target, token) => plan(feet(), p => goal.isEnd(p), p => 1.5 * Math.max(Math.abs(p.y - target.y), Math.abs(p.x - target.x) + Math.abs(p.z - target.z)), token, { keep: keepSet() })
  // Is that faster than the walk that takes so many seconds? → seconds it takes, or 0. Nothing is dug yet
  async function shortcut (goal, target, walkSec, token) {
    const bot = B(); const s = S('movement').shortcut
    if (feet().distanceTo(target) > C().digTo) return 0
    const path = await through(goal, target, token)
    if (!path || path.partial || !path.some(m => m.digs.length)) return 0
    let sec = 0
    for (const m of path) sec += m.digs.length ? s.step : 1 / s.walk
    for (const q of path.flatMap(m => m.digs)) { const b = at(q); const tool = bot.pathfinder.bestHarvestTool(b); sec += s.dig + (b.digTime ? b.digTime(tool ? tool.type : null, false, false, false) / 1000 : b.hardness * 5) }
    if (sec * s.gain < walkSec) return sec
    log('move', `walking there takes ${walkSec.toFixed(1)} s, digging through about ${sec.toFixed(1)} s: walking`); return 0
  }
  // walk: (cell) → walks there. Ends when nothing is in the way any more: from there it walks
  async function digThrough (goal, target, token, walk) {
    for (let i = 0; i < 12; i++) {
      check(token)
      const path = await through(goal, target, token); const first = path ? path.findIndex(m => m.digs.length) : -1
      if (first < 0) return
      if (first > 1) { await walk(path[first - 1].to); if (feet().distanceTo(path[first - 1].to) > 1.5) return; if (!feet().equals(path[first - 1].to)) continue }
      let last = first; while (last + 1 < path.length && path[last + 1].digs.length) last++
      try { await run(path.slice(first > 1 ? first : 0, last + 1), token) } catch (e) { check(token); log('stairs', `${e.message}, planning again`); await sleep(300) }
    }
  }

  // Its head is inside a block (it came to stand under leaves, something grew or fell there): no way starts like that. Breaks it.
  async function freeHead (token) {
    const q = feet().offset(0, 1, 0); const b = at(q)
    if (!b || isOpen(b) || digCost(b) === Infinity || ctx.isProtected(q)) return false
    log('stairs', `its head is in ${b.name} at ${key(q)}, breaking it`)
    await digBlock(q, token); return true
  }

  // Step blocks to build up with, dug out of the ground around it: aside, or one step down, never under its feet. → whether it has `want`
  const stepBlocks = () => B().inventory.items().filter(i => C().stepBlocks.test(i.name)).reduce((n, i) => n + i.count, 0)
  // height: how far up it has to go from the start; digging takes it lower, so that it needs more
  async function gatherSteps (height, spare, token) {
    const y = feet().y; const need = () => height + y - feet().y + spare
    for (let tries = 0; stepBlocks() < need() && tries < height + spare + 10; tries++) {
      const from = feet(); let best = null
      for (const d of DIRS) for (const dy of [0, -1]) {
        const m = step(from, d, dy); if (!isFloor(at(m.floor))) continue
        const digs = m.clear.filter(q => !isOpen(at(q)))
        const drops = q => { const b = at(q); return digCost(b) < Infinity && (!b.harvestTools || B().inventory.items().some(i => b.harvestTools[i.type])) }
        if (digs.length && digs.every(drops) && (!best || digs.length * 2 + dy > best.score)) best = { m, score: digs.length * 2 + dy }
      }
      if (!best) break
      if (!tries) log('stairs', `digging up to ${need()} step blocks to build up with`)
      try { await run([best.m], token); await sleep(300) } catch (e) { check(token); break }
    }
    return stepBlocks() >= need() - spare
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
    const from = feet(); const top = Math.max(surfaceY(from.x, from.z, from.y), landAround(from, C().wide) - C().wideRise)
    log('stairs', `no way out at ${key(from)}, digging a staircase up`)
    const ok = await go(atSurface, p => Math.max(0, top - p.y) * STEP * 1.6, token, { maxNodes: C().maxNodes * 2 })
    log('stairs', ok ? `out at ${key(feet())}` : 'found no safe way up')
    return ok
  }

  return {
    feet, key, isOpen, isFloor, floods, digCost, digBlock, skyAbove, atSurface, dryPlace, go, towards, begin, route, forget, keepSet, underground, trapped, climbOut, digTo, digAshore, shortcut, digThrough, freeHead, gatherSteps, stepBlocks,
    // fn runs with every block the routes dig reported to `report`
    watching: async (report, fn) => { const old = onDug; onDug = report; try { return await fn() } finally { onDug = old } }
  }
}

// ================================================================ walking: doors, getting unstuck, going to a goal, players, bases, searching
function walking (ctx, stairs) {
  const { goals, Vec3, sleep, log, memory, check } = ctx
  const B = () => ctx.bot
  const v = (x, y, z) => new Vec3(Number(x), Number(y), Number(z))
  const key = p => `${p.x},${p.y},${p.z}`
  const S = name => ctx.opt(name) // settings of one task, e.g. S('movement').followDistance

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
    if (!wasOpen && S('movement').closeDoorsBehind) {
      try { await bot.activateBlock(bot.blockAt(door.position)) } catch {}
    }
    log('move', `${crossed ? 'went through' : 'could not pass'} ${door.name} at ${key(door.position)}`)
    return crossed
  }

  // ---------------------------------------------------------------- stuck
  // The pathfinder can stop for good without saying so, mostly in a hole the bot just dug: its walk never ends.
  // in: goal → out: true when the walk ended (there or not), false when the bot stood still for movement.stallSec.
  async function walkUnlessStalled (goal, token) {
    const bot = B()
    const limit = S('movement').stallSec * 1000
    let walking = true; let failed = null
    const walk = bot.pathfinder.goto(goal).catch(e => { failed = e }).then(() => { walking = false })
    let at = Date.now(); let from = bot.entity.position.clone(); let round = at; let centre = from // round: up and down in the water, to and fro at an edge: moves, but gets nowhere
    while (walking) {
      await Promise.race([walk, sleep(100)])
      const busy = (bot.pathfinder.isMining && bot.pathfinder.isMining()) || ctx.isEating() // hard blocks take long
      if (busy || bot.entity.position.distanceTo(from) > 0.8) { at = Date.now(); from = bot.entity.position.clone() }
      if (busy || bot.entity.position.distanceTo(centre) > 3) { round = Date.now(); centre = bot.entity.position.clone() }
      if (walking && !token.cancelled && (Date.now() - at > limit || Date.now() - round > S('movement').roundSec * 1000)) { ctx.stopMotion(); await walk; return false }
    }
    if (failed) throw failed
    return true
  }
  const house = buildings(ctx, { B, S, walkUnlessStalled })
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

  // On top of a tree or of its own pillar, too high to step down: breaks the leaves or the step blocks under its feet, layer by layer.
  // up: it wants to go higher, then its pillar stays: it would build it again. → true when it came down
  async function downFromTree (token, up = false) {
    const bot = B(); const s = S('movement'); const from = bot.entity.position.y
    const free = p => [[1, 0], [-1, 0], [0, 1], [0, -1]].every(([x, z]) => { const b = bot.blockAt(p.offset(x, 0, z)); return b && (b.boundingBox === 'empty' || /_leaves$/.test(b.name)) && !/lava/.test(b.name) }) // one block wide: a pillar, not the ground
    const pillar = b => !up && s.stairs.stepBlocks.test(b.name) && free(b.position)
    for (let i = 0, leaves = 0; leaves < s.treeDown.layers && i < s.treeDown.pillar; i++) {
      check(token)
      const under = bot.blockAt(bot.entity.position.offset(0, -0.5, 0))
      if (!under || !(/_leaves$/.test(under.name) || pillar(under)) || ctx.isProtected(under.position)) break
      if (/_leaves$/.test(under.name)) leaves++
      let fall = 1
      while (fall <= s.treeDown.fall && (bot.blockAt(under.position.offset(0, -fall, 0)) || {}).boundingBox === 'empty') fall++
      const floor = bot.blockAt(under.position.offset(0, -fall, 0))
      if (fall > s.treeDown.fall || !floor || floor.boundingBox !== 'block' || /magma|cactus/.test(floor.name)) break
      if (i === 0) log('move', /_leaves$/.test(under.name) ? 'on top of a tree, coming down through the leaves' : 'on top of a pillar, taking it down under its feet')
      await ctx.digSure(under, token)
      for (let t = 0; t < 1500 && (t < 200 || !bot.entity.onGround); t += 50) await sleep(50)
    }
    return bot.entity.position.y < from - 0.9
  }

  // ---------------------------------------------------------------- walking to a goal
  // Walk to a goal. If short of it: go through a door on the way; if there is none, retry once
  // allowing it to step up on blocks it carries (still never next to builds), e.g. to leave a hole.
  // Water on the way that the pathfinder cannot plan across (it does not see how to climb out at the other side): looks for the
  // other side toward the target and swims there, at the surface. → whether it is across
  async function crossWater (target, token, reach = 6) { // reach: how far away the water may begin
    const bot = B(); const me = bot.entity.position.floored(); const max = S('movement').swimAcross
    const dir = Math.atan2(target.z - me.z, target.x - me.x); const left = p => Math.hypot(target.x - p.x, target.z - p.z)
    for (const turn of [0, 0.4, -0.4, 0.8, -0.8]) {
      let shore = me; let landing = null; let wet = 0
      for (let d = 1; d <= max && !landing; d++) {
        const x = Math.round(me.x + Math.cos(dir + turn) * d); const z = Math.round(me.z + Math.sin(dir + turn) * d); let found = null
        for (let y = me.y + 2; y >= me.y - 3 && !found; y--) { const b = bot.blockAt(v(x, y, z)); if (b && b.boundingBox !== 'empty') found = { land: v(x, y + 1, z) }; else if (ctx.isWater(b)) found = { water: true }; else if (b && /lava/.test(b.name)) found = { lava: true } }
        if (!found || found.lava) break
        if (found.water) { wet++; continue }
        const head = bot.blockAt(found.land.offset(0, 1, 0)); const feet = bot.blockAt(found.land)
        if (!feet || !head || feet.boundingBox !== 'empty' || head.boundingBox !== 'empty') { if (wet) break; continue }
        if (!wet) shore = found.land; else landing = found.land
      }
      if (!landing || wet < 2 || left(landing) > left(me) - 3) continue
      if (shore.distanceTo(me) > reach) continue // not at the water yet: the way there is the pathfinder's
      if (shore !== me) try { await walkUnlessStalled(new goals.GoalNear(shore.x, shore.y, shore.z, 1), token) } catch (e) { check(token) }
      log('move', `swimming across ${wet} blocks of water to ${key(landing)}`)
      ctx.crossingWater(true)
      try {
        const there = () => !bot.entity.isInWater && bot.entity.onGround && bot.entity.position.distanceTo(landing) < 3
        if (await swimTo(() => landing.offset(0.5, 0.5, 0.5), there, token, 4000 + wet * 800)) return true
      } finally { ctx.crossingWater(false) }
      return false
    }
    return false
  }
  // Walks part of a long way: a third, half or two thirds of it, straight or to one side. → whether it got closer
  async function oneStage (target, n, token) {
    const bot = B(); const from = bot.entity.position.clone()
    const far = Math.hypot(target.x - from.x, target.z - from.z)
    if (far < S('movement').stageFrom) return false
    for (const [part, side] of [[0.5, 0], [0.35, 0.35], [0.35, -0.35], [0.25, 0]]) {
      check(token)
      const x = from.x + (target.x - from.x) * part - (target.z - from.z) * side; const z = from.z + (target.z - from.z) * part + (target.x - from.x) * side
      try { await walkUnlessStalled(new goals.GoalNearXZ(x, z, Math.max(5, far * 0.12)), token) } catch (e) { check(token) }
      const now = bot.entity.position
      if (Math.hypot(target.x - now.x, target.z - now.z) < far - 5) { log('move', `no way to ${key(target.floored())} in one go, went on to ${key(now.floored())} first`); return true }
    }
    return false
  }
  async function smartGoto (goal, token, tries = S('movement').retries) {
    const bot = B()
    const used = new Set()
    const base = ctx.getMoves()
    let scaffolded = false; let cutting = false
    let lastErr = null
    let stalls = 0; let climbed = false; let stages = 0; let lakes = 0; let dug = false; let swam = false
    // still down where it mined: first back up the way it came, unless the goal is down there too
    const target = goalTarget(goal)
    if (stairs.underground() && !goal.isEnd(bot.entity.position.floored()) && !(target && target.y < stairs.route().entry[1] - 1)) await stairs.climbOut(token)
    // in a hole or cave: dig a staircase out instead of piling up blocks
    const getOut = async () => {
      if (bot.entity.isInWater && !swam) { // once: its way may lead through that water
        swam = true
        if (await swimOut(token, target)) return true
        // every bank is too high to climb: digs steps, on the side where it wants to go
        if (target && !dug && !base.dig && !base.scaffold && bot.entity.isInWater) { dug = true; if (await stairs.digTo(goal, target, token)) return true }
      }
      if (await downFromTree(token, !!target && target.y > bot.entity.position.y + 1)) return true
      if (climbed || (target && target.y < bot.entity.position.y - 1) || !stairs.trapped()) return false
      climbed = true
      return stairs.climbOut(token)
    }
    // To a player: the walk turned out to be a long way round. Thinks about digging while it walks, and stops only to dig
    let faster = null; let compared = !goal.toPlayer || !target || base.dig
    const compare = async r => {
      if (compared || r.status !== 'success' || !r.path.length) return
      const s = S('movement').shortcut; let sec = 0; let from = bot.entity.position
      for (const q of r.path) { sec += from.distanceTo(q) / (ctx.isWater(bot.blockAt(new Vec3(Math.floor(q.x), Math.floor(q.y), Math.floor(q.z)))) ? s.swim : s.walk); from = q }
      if (sec < s.from || sec < s.detour * bot.entity.position.distanceTo(target) / s.walk) return
      compared = true
      try { const dig = await stairs.shortcut(goal, target, sec, token); if (dig && !token.cancelled) { faster = { dig, sec }; ctx.stopMotion() } } catch (e) { if (!token.cancelled) log('move', `no shortcut: ${e.message}`) }
    }
    bot.on('path_update', compare)
    try {
      if (await house.go(goal, target, token)) return
      for (let i = 0; i <= tries; i++) {
        check(token)
        lastErr = null
        let ended = true
        try { await stairs.freeHead(token); ended = await walkUnlessStalled(goal, token) } catch (e) { lastErr = e }
        check(token)
        if (faster) {
          log('move', `walking there takes ${Math.round(faster.sec)} s, digging through about ${Math.round(faster.dig)} s: digging`); faster = null
          await stairs.digThrough(goal, target, token, p => walkUnlessStalled(new goals.GoalBlock(p.x, p.y, p.z), token))
          if (goal.isEnd(bot.entity.position.floored())) return
          i--; continue
        }
        if (!ended && !goal.isEnd(bot.entity.position.floored())) {
          log('move', `stood still at ${key(bot.entity.position.floored())}, stepping aside and trying again`)
          if (await getOut()) { i--; continue }
          if (stalls === 1 && target && !dug && !base.dig && !base.scaffold) { dug = true; if (await stairs.digTo(goal, target, token)) return } // the pathfinder does not get on from here: the way of the staircases
          if (++stalls > S('movement').stallTries) throw new Error('stuck, could not get away')
          await stepAside(token)
          i--; continue
        }
        if (goal.isEnd(bot.entity.position.floored())) return
        if (await getOut()) { i--; continue }
        if (i === tries) break
        const door = findDoorToward(goalTarget(goal), used)
        if (door) { used.add(key(door.position)); await passDoor(door, token); continue }
        if (!cutting && !base.dig) { cutting = true; ctx.setMoves({ ...base, leaves: true }, token); continue } // through leaves
        // too far to plan in one go (water, hills between): first to somewhere on the way, then on from there
        if (target && lakes < 3 && await crossWater(target, token)) { lakes++; i = -1; continue }
        if (target && stages < S('movement').stages && await oneStage(target, stages++, token)) { i = -1; continue }
        if (target && !dug && !base.dig && !base.scaffold) { dug = true; if (await stairs.digTo(goal, target, token)) return }
        if (scaffolded || base.scaffold || !S('movement').stepUpWhenStuck) break
        // up with blocks: how high? None left: digs some; that is not possible either: asks for them, and says so
        const spare = 6 // some go sideways, and from the top of its pillar over to the edge
        const high = target ? Math.ceil(target.y - bot.entity.position.y) : 0
        if (!base.dig && high > 1 && high <= 20 && stairs.trapped() && stairs.stepBlocks() < high + spare && !await stairs.gatherSteps(high, spare, token)) {
          throw ctx.fail(`shut in at ${key(bot.entity.position.floored())}, has ${stairs.stepBlocks()} blocks, needs more to build up`, { reply: { msg: 'need', item: `${high} dirt to get out of here` } })
        }
        scaffolded = true
        log('move', `no way from ${key(bot.entity.position.floored())}${target ? ` to ${key(target.floored())}` : ''}, retrying with step-up blocks allowed (${stairs.stepBlocks()} of them)`)
        ctx.setMoves({ ...base, leaves: true, scaffold: true }, token)
      }
    } finally { bot.off('path_update', compare); if (scaffolded || cutting) ctx.setMoves(base, token) }
    throw new Error(lastErr ? lastErr.message : 'could not reach the target')
  }
  // The pathfinder cannot plan rising in water or climbing out at its edge: swim there by hand.
  // posOf: () → where to; until: () → true when it is there. → whether it got there
  async function swimTo (posOf, until, token, ms = S('movement').swimMs) {
    const bot = B()
    ctx.stopMotion()
    try {
      for (const end = Date.now() + ms; Date.now() < end && !until(); await sleep(100)) {
        check(token)
        const p = posOf(); const me = bot.entity.position
        await bot.lookAt(p.offset(0, 0.3, 0), true)
        bot.setControlState('forward', Math.hypot(p.x - me.x, p.z - me.z) > 0.3)
        bot.setControlState('jump', p.y > me.y - 0.5 || (bot.oxygenLevel !== undefined && bot.oxygenLevel < 8))
      }
      return until()
    } finally { bot.clearControlStates() }
  }
  let triedOut = 0 // it did not get out here: not over and over at the same bank
  // toward: where it wants to go, that side comes first
  async function swimOut (token, toward = null) {
    const bot = B(); const land = Date.now() - triedOut > 15000 && ctx.dryLand(S('movement').dangers.landRadius, { toward, climb: true })
    if (!land) return false
    triedOut = 0
    log('move', `in the water, swimming to dry land at ${key(land)}`)
    const out = await swimTo(() => land.offset(0.5, 1.2, 0.5), () => !bot.entity.isInWater && bot.entity.onGround, token)
    if (!out) triedOut = Date.now()
    return out
  }
  // Slipped into the water while it works on land: out first. From in there no way is found and digging takes five times as long
  async function dryFirst (token) {
    const bot = B()
    for (let t = 0; t < 600 && !bot.entity.onGround && !bot.entity.isInWater; t += 50) await sleep(50) // still falling
    return !!bot.entity.isInWater && !ctx.swimAllowed() && swimOut(token)
  }
  // Walk towards something that may be unreachable: gives up after items.dropGiveUpSec without getting any closer.
  // posOf: () → where it is now. clock: pass the same object to keep counting over several walks to one target.
  async function walkOrGiveUp (goal, posOf, token, clock = {}) {
    const bot = B()
    const limit = S('items').dropGiveUpSec * 1000
    await dryFirst(token)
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
      for (const p of found.slice(0, 5)) if (['chest', 'crafting_table', 'furnace'].includes(kind)) memory.addStation(kind, p)
    }
    base.objects = objects; base.scanned = new Date().toISOString(); memory.save()
    log('memory', `base: ${Object.entries(objects).map(([k, l]) => `${l.length} ${k}`).join(', ') || 'nothing special'}`)
    return objects
  }

  // ---------------------------------------------------------------- searching and finding players
  // Something it has seen before, further away than it looks now (memory.resources): go there. → true when it is there now
  async function recall (args, token) {
    const r = S('mining').recall; const known = args.block && memory.resources[args.block]
    if (!known || (args.recalled = args.recalled || []).length >= r.tries) return false
    const me = B().entity.position
    const tried = p => args.recalled.some(q => q.distanceTo(p) < 24) || !!(args.skip && args.skip.has(key(p))) // there already, or out of reach
    const spots = known.map(p => v(...p)).filter(p => p.distanceTo(me) <= r.range && !tried(p)).sort((a, b) => a.distanceTo(me) - b.distanceTo(me))
    for (const p of spots) { // in sight and gone: forget it
      if (tried(p) || args.recalled.length >= r.tries) continue // the walk to the one beside it failed
      const b = B().blockAt(p)
      if (b && !(args.block === 'wood' ? /_log$/ : new RegExp(`(^|_)${args.block}$`)).test(b.name)) { memory.forgetResource(args.block, p); continue }
      args.recalled.push(p)
      log('search', `no ${args.block} here, but there was some at ${key(p)}`)
      try { await smartGoto(new goals.GoalNear(p.x, p.y, p.z, 6), token, 1) } catch (e) { check(token); continue }
      return true
    }
    return false
  }
  // in: args of a task that found nothing → out: true after moving on (look again), false when all steps are used.
  // First to a place where it saw some before; else it walks away from players, their places, their builds and where it already looked; without any, in a random direction.
  // Blocks on the surface: straight on in that direction, much further. The step count is
  // kept in args, so a task restarted after a reflex goes on counting.
  async function explore (args, what, token) {
    const bot = B()
    const hill = S('movement').explore.uphill; const high = !!args.block && hill.blocks.test(args.block)
    const far = !!args.block && (high || !/_ore$|^ancient_debris$/.test(args.block)) // ores: a tunnel comes next, see prospect
    const s = { ...S('movement').explore, ...(far ? S('movement').explore.far : {}) }
    if (await recall(args, token)) return true
    args.exploreStep = args.exploreStep || 0
    if (args.exploreStep >= s.steps) return false
    if (far && stairs.trapped()) await stairs.climbOut(token) // shut in down there it would search on the spot
    args.exploreStep++
    log('search', `no ${what} here, looking further (${args.exploreStep}/${s.steps})`)
    const from = bot.entity.position.clone()
    const visited = args.exploreVisited = args.exploreVisited || [] // never back to where it already looked
    const avoid = [
      ...visited, ...ctx.creepers(),
      ...Object.keys(bot.players).filter(n => n !== bot.username).map(n => bot.players[n].entity ? bot.players[n].entity.position : memory.players[n] && v(...memory.players[n].pos)),
      ...Object.values(memory.places).map(p => v(p.x, p.y, p.z)),
      ...memory.zones.map(z => v((z.min[0] + z.max[0]) / 2, from.y, (z.min[2] + z.max[2]) / 2)),
      ...[...memory.playerBlocks].slice(-200).map(k => v(...k.split(',')))
    ].filter(Boolean)
    visited.push(from)
    let ax = 0; let az = 0 // sum of the pushes away from each of them, the nearest pushes most
    for (const p of avoid) { const dx = from.x - p.x; const dz = from.z - p.z; const d2 = Math.max(1, dx * dx + dz * dz); ax += dx / d2; az += dz / d2 }
    const known = Math.hypot(ax, az) > 1e-6
    const away = known ? Math.atan2(az, ax) + (Math.random() - 0.5) * (Math.PI * 2 / 3) : Math.random() * Math.PI * 2
    if (far && args.heading === undefined) args.heading = away
    if (high) { // the highest land in view
      let best = null
      for (const r of hill.look) for (let a = 0; a < Math.PI * 2; a += Math.PI / 8) {
        const [x, z] = [Math.floor(from.x + Math.cos(a) * r), Math.floor(from.z + Math.sin(a) * r)]
        if (visited.some(q => q !== from && Math.hypot(q.x - x, q.z - z) < hill.fresh)) continue
        const low = Math.floor(Math.max(hill.from, from.y + hill.higher)); let y = Math.floor(from.y) + 110
        while (y > low) { const b = bot.blockAt(v(x, y, z)); if (b && b.boundingBox === 'block' && !/_leaves$|_log$/.test(b.name)) break; y-- }
        if (y > low && (!best || y > best.y)) best = { y, a }
      }
      if (best) args.heading = best.a
    }
    const wetAt = (x, z) => { for (let y = Math.floor(from.y) + 20; y > from.y - 30; y--) { const b = bot.blockAt(v(x, y, z)); if (b && ctx.isWater(b)) return true; if (b && b.boundingBox === 'block') return false } return false }
    const seen = (x, z) => visited.some(q => q !== from && Math.hypot(q.x - x, q.z - z) < s.blocks * 0.75)
    // a lake ahead and to both sides of it: swims across when its other side is not too far, else it turns back and searches the same land again
    const point = i => { const a = args.heading + (i % 2 ? 1 : -1) * Math.ceil(i / 2) * Math.PI / 4; return [Math.floor(from.x + Math.cos(a) * s.blocks), Math.floor(from.z + Math.sin(a) * s.blocks)] }
    if (far && [0, 1, 2].every(i => wetAt(...point(i)) || seen(...point(i))) && await crossWater(from.offset(Math.cos(args.heading) * 100, 0, Math.sin(args.heading) * 100), token, s.blocks)) return true
    for (let i = 0, walks = 0; i < 8 && walks < 3; i++) { // blocked, or a lake: turns a little more to one side, then to the other. The next step begins with the old direction again, else it goes in circles
      const angle = away + (Math.random() - 0.5) * (Math.PI * 2 / 3) * i
      const [x, z] = far ? point(i) : [Math.floor(from.x + Math.cos(angle) * s.blocks), Math.floor(from.z + Math.sin(angle) * s.blocks)]
      if (far && i < 7 && (wetAt(x, z) || seen(x, z))) continue
      walks++
      const walk = bot.pathfinder.goto(new goals.GoalNearXZ(x, z, 1)).catch(() => {})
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
  // nothing between the head of someone standing in cell n and the player: not through a wall or a floor
  function inSight (n, e) {
    const eyes = new Vec3(n.x + 0.5, n.y + 1.62, n.z + 0.5); const way = e.position.offset(0, 1.4, 0).minus(eyes)
    return !B().world.raycast(eyes, way.normalize(), Math.max(0.1, e.position.offset(0, 1.4, 0).distanceTo(eyes) - 0.4))
  }
  // in: player → out: their entity, with the bot next to them. Not in view: go where they were last seen; still not
  // there: ask them to come closer (once) and wait until they show up. st remembers this across a reflex.
  // throwing: stand where items can be thrown to them (see throwGoal); no such place: just close by.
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
          for (let i = 0; i < 4 && (bot.blockAt(v(p.x, ground - 1, p.z)) || {}).boundingBox === 'empty' && !ctx.isWater(bot.blockAt(v(p.x, ground - 1, p.z))) && !ctx.isWater(bot.blockAt(v(p.x, ground, p.z))); i++) ground-- // on the water, or in a boat there: the surface
          try {
            await smartGoto(Object.assign(throwGoal(goals, pl.entity.position.clone(), ground, far, n => !ctx.isWater(bot.blockAt(v(n.x, n.y, n.z))) && inSight(n, pl.entity)), { toPlayer: true }), token)
            if (pl.entity && (Math.abs(ctx.dist(pl.entity) - far) <= 1.2 || ++near >= S('movement').reachTries)) return pl.entity
            continue
          } catch (e) { check(token); log('move', `no good place to throw to ${player}, going close instead`) }
          if (!pl.entity) continue
        }
        await smartGoto(Object.assign(new goals.GoalNear(p.x, p.y, p.z, range), { toPlayer: true }), token)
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

  return { B, v, key, S, smartGoto, resolveTarget, explore, reachPlayer, step: house.step, walkOrGiveUp, dryFirst, swimTo, isBase, baseOf, goToBase, scanBase, stairs }
}

// ================================================================ boats: with the player into the boat, and out again
function boating (ctx, { B, S, swimTo }) {
  const { goals, sleep, log } = ctx
  const C = () => S('movement').boats
  const isBoat = e => !!e && C().kinds.test(e.name || '')
  const riders = e => (e.passengers || []).filter(Boolean)
  const free = e => riders(e).length < (/chest/.test(e.name) ? 1 : C().seats)
  const entityOf = name => { const p = B().players[name]; return p && p.entity }
  let joined = null // the player it sits in a boat with
  let lastTry = 0; let busy = false; let alone = 0 // since when the player is out of it

  // the seat next to the player, else the nearest boat nobody sits in
  function boatFor (player) {
    const theirs = player && isBoat(player.vehicle) && player.vehicle
    if (theirs && theirs.isValid !== false && free(theirs)) return theirs
    const from = (player || B().entity).position
    return Object.values(B().entities).filter(e => isBoat(e) && !riders(e).length && e.position.distanceTo(from) <= C().range)
      .sort((a, b) => a.position.distanceTo(from) - b.position.distanceTo(from))[0] || null
  }
  async function sitDown (boat, token) {
    const bot = B()
    const near = () => bot.entity.position.distanceTo(boat.position) <= C().reach
    if (!near()) {
      const p = boat.position
      ctx.setMoves({ swim: true }, token) // the boat may lie in the water
      try { await Promise.race([bot.pathfinder.goto(new goals.GoalNear(p.x, p.y, p.z, 2)).catch(() => {}), sleep(C().walkTimeoutMs)]) } finally { ctx.setMoves({}, token) }
      if (token) ctx.check(token)
    }
    if (!near()) return false
    try { bot.pathfinder.setGoal(null) } catch {}
    bot.clearControlStates()
    await bot.lookAt(boat.position.offset(0, 0.4, 0), true)
    bot.mount(boat)
    for (let t = 0; t < 1000 && !bot.vehicle; t += 50) await sleep(50)
    return !!bot.vehicle
  }
  async function board (name, token) {
    if (B().vehicle) return
    const player = name && entityOf(name)
    const boat = boatFor(player)
    if (!boat) throw ctx.fail(`no free boat within ${C().range} blocks`, { reply: { msg: 'notFound', item: 'a boat' } })
    const together = player && isBoat(player.vehicle) // before it walks there: they may be out again when it sits down, then it gets out too
    if (!await sitDown(boat, token)) throw new Error('could not get into the boat')
    joined = together ? name : null
    log('boat', `sat down in the ${boat.name}${joined ? ` with ${joined}` : ''}`)
  }
  // the game's own "get out" is sneaking; the library sends jumping on new versions, which does nothing
  async function leave () {
    const bot = B(); joined = null
    for (let i = 0; i < 4 && bot.vehicle; i++) {
      if (bot.supportFeature('newPlayerInputPacket')) {
        const keys = shift => ({ inputs: { forward: false, backward: false, left: false, right: false, jump: false, shift, sprint: false } })
        bot._client.write('player_input', keys(true)); await sleep(150); bot._client.write('player_input', keys(false))
      } else bot.dismount()
      for (let t = 0; t < 500 && bot.vehicle; t += 50) await sleep(50)
    }
    if (bot.vehicle) throw new Error('could not get out of the boat')
    log('boat', 'got out')
  }
  // Out of the boat it stands on it, or in the water: no way starts there. Over to the nearest dry ground, unless there is something else to do
  async function ashore () {
    const bot = B(); await sleep(300)
    const below = p => [0, -1].some(y => ctx.isWater(bot.blockAt(p.offset(0, y, 0))))
    const land = below(bot.entity.position) && ctx.dryLand(S('movement').dangers.landRadius)
    if (!land || ctx.task() || ctx.reflex()) return
    log('boat', `over to dry ground at ${land.x},${land.y + 1},${land.z}`)
    const spot = land.offset(0.5, 1, 0.5)
    await swimTo(() => spot, () => !!ctx.task() || !!ctx.reflex() || (bot.entity.onGround && !bot.entity.isInWater && !below(bot.entity.position)), {})
  }
  // Every 250 ms. In: with whoever it follows, or the nearest player when it has nothing to do. Out: when they are out.
  async function tick () {
    const bot = B()
    if (busy || !ctx.spawned() || !bot.entity) return
    busy = true
    try {
      if (bot.vehicle) {
        const p = joined && entityOf(joined)
        const riding = riders(bot.vehicle).some(e => e !== bot.entity && e.type === 'player') || (p && isBoat(p.vehicle))
        if (riding || !joined) alone = 0; else alone = alone || Date.now() // the list of who sits where has gaps for a moment
        if (ctx.orderNeedsLand() || (alone && Date.now() - alone >= C().aloneMs)) { alone = 0; await leave(); await ashore() }
        return
      }
      joined = null // out in whatever way, also when the boat broke
      if (!ctx.freeToRide() || Date.now() - lastTry < C().tryEveryMs) return
      const leader = entityOf(ctx.followed()) || ctx.nearestPlayer(C().range)
      if (!leader || !isBoat(leader.vehicle) || ctx.dist(leader) > C().range) return
      lastTry = Date.now()
      if (boatFor(leader)) await board(leader.username)
    } catch (e) { log('boat', e.message) } finally { busy = false }
  }
  // Sitting down, the engine would go on simulating a walk: it is switched off, the bot is where the boat is
  const sit = bot => { bot.physicsEnabled = !bot.vehicle; if (bot.vehicle && bot.vehicle.position) bot.entity.position = bot.vehicle.position.clone() }
  // orders it can do without getting out
  const stays = /^(follow|board|leave|look|say|equip|note|notes|remember|forget|places|protect|idle|inventory)$/
  return { board, leave, tick, sit, stays }
}

// ================================================================ buildings: the pathfinder knows no doors, gates or trapdoors and is bad at ladders.
// Looks for the way with all of them itself, walks the part around them by hand like a player, and closes what it opened.
//   plan   the cells to the goal, or null       go   → true: it is there; false: the rest (or all of it) is for the pathfinder
function buildings (ctx, { B, S, walkUnlessStalled }) {
  const { goals, Vec3, sleep, log, check } = ctx
  const key = p => `${p.x},${p.y},${p.z}`
  const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]]
  const DOOR = /_door$/; const GATE = /_fence_gate$/; const TRAP = /_trapdoor$/
  const BAD = /water|lava|fire|magma|cactus|sweet_berry|powder_snow|cobweb|wither_rose|portal/
  const C = () => S('movement').buildings
  const isOpen = b => String(b.getProperties().open) === 'true'
  const special = b => !!b && (DOOR.test(b.name) || GATE.test(b.name) || TRAP.test(b.name) || b.name === 'ladder')
  const feet = () => { const p = B().entity.position; return new Vec3(Math.floor(p.x), Math.floor(p.y + 0.4), Math.floor(p.z)) } // + 0.4: on slabs and stairs
  const ids = () => ctx.memo('building parts', () => Object.values(B().registry.blocksByName).filter(b => DOOR.test(b.name) || GATE.test(b.name) || TRAP.test(b.name) || b.name === 'ladder').map(b => b.id))

  // what one search knows about the blocks: each is looked at once
  function view () {
    const seen = new Map()
    const at = (x, y, z) => {
      const k = `${x},${y},${z}`; let c = seen.get(k); if (c) return c
      const b = B().blockAt(new Vec3(x, y, z)); c = { b, name: b ? b.name : '' }
      const tops = b ? (b.shapes || []).map(q => q[4]) : [9]; c.top = b && b.boundingBox === 'empty' ? 0 : tops.length ? Math.max(...tops) : b && b.boundingBox === 'block' && !b.shapes ? 1 : 0
      c.ladder = c.name === 'ladder'; c.trap = TRAP.test(c.name); c.gate = GATE.test(c.name); c.door = DOOR.test(c.name) || c.gate
      if (c.ladder) c.facing = b.getProperties().facing
      if (c.door || c.trap) { const q = b.getProperties(); c.open = isOpen(b); c.facing = q.facing; c.alongZ = /north|south/.test(q.facing); c.locked = /^iron/.test(c.name) && !c.open }
      seen.set(k, c); return c
    }
    // may a body be in this cell when it moves along z (true), along x (false) or up and down (null)?
    const free = (c, z) => {
      if (!c.b || BAD.test(c.name)) return false
      if (c.ladder) return true
      if (c.door) return z !== null && c.alongZ === z && !c.locked
      if (c.trap) return z === null ? !c.locked : c.top <= 0.2
      return c.top <= 0.2
    }
    const floor = c => c.top >= 0.5 && c.top <= 1 && !BAD.test(c.name) && !(c.trap && c.open) && !c.door && !c.ladder
    const rung = (x, y, z) => { const c = at(x, y, z); if (c.ladder) return true; const l = c.trap && at(x, y - 1, z); return !!l && l.ladder && l.facing === c.facing } // a trapdoor is climbed when it faces like the ladder below
    const stands = (x, y, z) => floor(at(x, y - 1, z)) || rung(x, y, z) || rung(x, y - 1, z)
    return { at, free, floor, rung, stands }
  }

  async function plan (goal, target) {
    const w = view(); const c = C(); const from = feet()
    const guess = p => (Math.abs(p.x - target.x) + Math.abs(p.z - target.z) + 1.5 * Math.abs(p.y - target.y)) * c.greed
    const start = { p: from, g: 0, f: guess(from), before: null }
    const best = new Map([[key(from), start]]); const open = [start]
    for (let n = 0; open.length && n < c.cells; n++) {
      if (n % 400 === 399) await sleep(0) // the game goes on meanwhile
      let i = 0; for (let k = 1; k < open.length; k++) if (open[k].f < open[i].f) i = k
      const node = open[i]; open[i] = open[open.length - 1]; open.pop()
      if (node.done) continue
      node.done = true
      const { x, y, z } = node.p
      if (goal.isEnd(node.p)) { const way = []; for (let q = node; q; q = q.before) way.unshift(q.p); return way }
      const add = (nx, ny, nz, cost) => {
        const p = new Vec3(nx, ny, nz); const k = key(p); const g = node.g + cost; const old = best.get(k)
        if (old && old.g <= g) return
        const next = { p, g, f: g + guess(p), before: node }; best.set(k, next); open.push(next)
        if (old) old.done = true
      }
      for (const [dx, dz] of DIRS) {
        const along = dz !== 0; const nx = x + dx; const nz = z + dz
        const here = w.at(x, y, z); if (here.door && !w.free(here, along)) continue // out of a doorway only straight on
        const legs = w.at(nx, y, nz); const head = w.at(nx, y + 1, nz)
        if (w.free(head, along)) {
          if (w.free(legs, along)) {
            const pass = legs.door ? c.doorCost : 0
            if (w.stands(nx, y, nz)) add(nx, y, nz, 1 + pass)
            else if (!pass) for (let d = 1; d <= 3; d++) { if (!w.free(w.at(nx, y - d, nz), null) || w.at(nx, y - d, nz).trap) break; if (w.stands(nx, y - d, nz)) { add(nx, y - d, nz, 1 + d); break } }
          } else if (w.floor(legs) && w.free(w.at(x, y + 2, z), null) && !w.at(x, y + 2, z).trap && w.free(w.at(nx, y + 2, nz), along)) add(nx, y + 1, nz, 2)
        }
      }
      if (w.rung(x, y, z) && w.free(w.at(x, y + 1, z), null) && w.free(w.at(x, y + 2, z), null)) add(x, y + 1, z, 1.3)
      if (w.rung(x, y - 1, z)) add(x, y - 1, z, 1.3)
    }
    return null
  }

  const block = p => B().blockAt(p)
  // opens or closes it → whether it is that way now
  async function turn (p, want) {
    for (let i = 0; i < 3; i++) {
      const b = block(p); if (!b || !special(b) || isOpen(b) === want) return true
      await B().activateBlock(b).catch(() => {})
      for (let t = 0; t < 400 && isOpen(block(p)) !== want; t += 50) await sleep(50)
    }
    return isOpen(block(p)) === want
  }
  // one cell further, by hand
  async function step (from, to, token) {
    const bot = B(); const up = to.y > from.y; const ladder = from.x === to.x && from.z === to.z
    const x = to.x + 0.5; const z = to.z + 0.5
    try {
      for (const end = Date.now() + C().stepMs; Date.now() < end; await sleep(50)) {
        check(token)
        const me = bot.entity.position; const off = Math.hypot(x - me.x, z - me.z); const low = me.y - to.y
        if (ladder ? (up ? low > -0.05 : low < 0.3) : off < 0.3 && low > -0.6 && low < 0.6) return true
        const wall = ladder && (block(to).name === 'ladder' ? block(to) : block(from)); const face = wall && wall.name === 'ladder' && { north: [0, 1], south: [0, -1], west: [1, 0], east: [-1, 0] }[wall.getProperties().facing]
        const centre = ladder && off > 0.1 // else it hangs on the edge of an open trapdoor: sneaks to the middle first
        if (centre) await bot.lookAt(new Vec3(x, me.y + 1, z), true)
        else if (face) await bot.lookAt(new Vec3(x + face[0], me.y + 1.62 + (up ? 0.5 : -0.5), z + face[1]), true)
        else if (off > 0.15) await bot.lookAt(new Vec3(x, me.y + 1.55, z), true)
        const onLadder = /ladder/.test((block(me.floored()) || {}).name || '') || /ladder/.test((block(me.offset(0, -0.2, 0).floored()) || {}).name || '')
        bot.setControlState('sneak', centre); bot.setControlState('forward', ladder ? centre : off > 0.15)
        bot.setControlState('jump', ladder ? up : (onLadder && low < 0.05) || (up && low < -0.6 && bot.entity.isCollidedHorizontally === true))
      }
      return false
    } finally { bot.clearControlStates() }
  }
  async function walkBy (way, token) {
    const opened = []; let ok = true
    const closeBehind = async (all, now = 0) => { // not while it stands in it, or still has to go through it
      for (const o of [...opened]) if (all || (B().entity.position.distanceTo(o.p.offset(0.5, 0, 0.5)) > 1.1 && !way.some((p, i) => i > now && p.equals(o.p)))) { opened.splice(opened.indexOf(o), 1); if (S('movement').closeDoorsBehind) await turn(o.p, false) }
    }
    try {
      for (let i = 1; i < way.length && ok; i++) {
        const [a, b] = [way[i - 1], way[i]]; const sideways = a.x !== b.x || a.z !== b.z
        for (const p of sideways ? [b] : b.y > a.y ? [b, b.offset(0, 1, 0)] : [b]) {
          const q = block(p); if (!q || !special(q) || q.name === 'ladder' || isOpen(q) || (sideways && TRAP.test(q.name))) continue
          if (!await turn(p, true)) { ok = false; break }
          opened.push({ p }); log('move', `opened the ${q.name} at ${key(p)}`)
        }
        ok = ok && await step(a, b, token)
        if (ok) await closeBehind(false, i)
      }
      return ok
    } finally { if (!token.cancelled) await closeBehind(true) }
  }

  async function go (goal, target, token) {
    const bot = B(); const near = C().radius
    if (!target || bot.entity.position.distanceTo(target) > C().maxAway || goal.isEnd(feet())) return false
    const parts = [bot.entity.position, target].some(point => bot.findBlocks({ point, matching: ids(), maxDistance: near, count: 1 }).length)
    if (!parts) return false
    for (let n = 0; n < C().tries; n++) {
      check(token)
      const way = await plan(goal, target); check(token)
      if (!way) return false
      const at = i => way[i] && (special(block(way[i])) || (i && way[i].x === way[i - 1].x && way[i].z === way[i - 1].z))
      const first = way.findIndex((_, i) => at(i)); if (first < 0) return false // nothing the pathfinder cannot do
      if (first > 4) { // up to it as usual
        const p = way[first - 2]
        try { if (await walkUnlessStalled(new goals.GoalBlock(p.x, p.y, p.z), token)) continue } catch (e) { check(token) }
      }
      ctx.stopMotion()
      let last = way.length - 1; while (!at(last)) last-- // what is left after the last of them: a few steps by hand, else the pathfinder
      if (await walkBy(way.length - last > 8 ? way.slice(0, last + 3) : way, token)) return goal.isEnd(feet())
      log('move', `did not get on at ${key(feet())}, looking for the way again`)
    }
    return false
  }
  return { plan, go, step }
}

// ================================================================ commands
function movementCommands (ctx, walk, boats) {
  const { goals, sleep, check } = ctx
  const { B, v, S, smartGoto, resolveTarget, reachPlayer, isBase, baseOf, goToBase, stairs } = walk

  // a walk that fails is tried once more before it is reported
  const twice = async (walk, token) => { try { return await walk() } catch (e) { check(token); if (e.final) throw e; await sleep(500); return walk() } }

  return {
    tasks: {
      async goto (args, token) {
        if (isBase(args.place)) { const base = await baseOf(args.player || ctx.orderPlayer(), token); await goToBase(base, token); return `at the base of ${args.player || ctx.orderPlayer()}: ${ctx.pos()}` }
        if (args.player) { await twice(() => reachPlayer(args.player, args.range ?? S('movement').comeRange, token, args.reach = args.reach || {}), token); return `at ${args.player}: ${ctx.pos()}` }
        const { pos, what } = resolveTarget(args)
        const range = args.range ?? S('movement').gotoRange
        const goal = args.y === undefined && !args.place ? new goals.GoalNearXZ(pos.x, pos.z, range) : new goals.GoalNear(pos.x, pos.y, pos.z, range)
        await twice(() => smartGoto(goal, token), token)
        return `at ${what}: ${ctx.pos()}`
      },
      async walk ({ blocks = 5, dir }, token) {
        const bot = B()
        const d = dir ? ctx.DIRS[dir] : null
        if (dir && !d) throw new Error('dir: north/south/east/west, or omit for forward')
        const p = bot.entity.position
        const dx = d ? d[0] : -Math.sin(bot.entity.yaw); const dz = d ? d[1] : -Math.cos(bot.entity.yaw)
        await smartGoto(new goals.GoalNearXZ(Math.floor(p.x + dx * blocks) + 0.5, Math.floor(p.z + dz * blocks) + 0.5, 1), token)
        return `at ${ctx.pos()}`
      },
      async come (args, token) {
        const { player, range = S('movement').comeRange } = args
        await twice(() => reachPlayer(player, range, token, args.reach = args.reach || {}), token)
        return `at ${player}`
      },
      async follow (args, token) {
        const { player, distance = S('movement').followDistance } = args
        const bot = B()
        const after = async e => { await stairs.freeHead(token); check(token); bot.pathfinder.setGoal(followGoal(goals, bot, e, distance, S('movement').followStep), true) }
        const e = bot.players[player] && bot.players[player].entity ? ctx.playerEntity(player) : await reachPlayer(player, distance, token, args.reach = args.reach || {})
        await after(e)
        ctx.openEnded() // goes on until the next order: that one ends it
        let goal = e; let still = { pos: bot.entity.position.clone(), at: Date.now() }; let again = 0
        while (true) {
          check(token)
          if (!bot.vehicle && await ctx.takeCloseBy(token)) { goal = null; again = 0 } // then after them again
          const now = bot.players[player] && bot.players[player].entity
          if (!now) { // out of sight: go after them
            goal = await reachPlayer(player, distance, token, args.reach = args.reach || {}); check(token)
            await after(goal)
          } else if (bot.vehicle) goal = null // sits in a boat with them
          else if (now !== goal) { goal = now; await after(goal) }
          // The pathfinder plans again only when the player moves: its last way may end too far from them. Standing there: set off
          // again; twice in vain: walk there with all it knows about doors and holes
          if (!goal || bot.vehicle || ctx.dist(goal) <= distance + 1.5) { again = 0; still.at = Date.now() } else if (still.pos.distanceTo(bot.entity.position) > 0.5) still = { pos: bot.entity.position.clone(), at: Date.now() }
          else if (Date.now() - still.at > S('movement').followStillMs) {
            if (++again > 2) { again = 0; await reachPlayer(player, distance, token, args.reach = args.reach || {}).catch(() => {}); check(token); goal = bot.players[player] && bot.players[player].entity }
            if (goal) await after(goal)
            still = { pos: bot.entity.position.clone(), at: Date.now() }
          }
          await sleep(500)
        }
      },
      async climb (args, token) {
        if (!stairs.underground() && !stairs.trapped()) return 'already in the open'
        if (!await stairs.climbOut(token)) throw new Error('found no safe way up')
        return `up at ${ctx.pos()}`
      },
      async stairs ({ depth = S('movement').stairs.depth }, token) {
        const from = stairs.feet()
        stairs.begin(from)
        if (!await stairs.go(q => q.y <= from.y - depth, q => Math.max(0, q.y - from.y + depth) * 9, token)) throw new Error(`no safe way ${depth} blocks down here`)
        return `down at ${ctx.pos()}`
      },
      // sit down in a boat with, or next to, the player
      board: async ({ player }, token) => { await boats.board(player, token); return 'in the boat' },
      async leave () { await boats.leave(); return 'out of the boat' },
      async look ({ player, x, y, z }) {
        if (player) { const e = ctx.playerEntity(player); await B().lookAt(e.position.offset(0, e.height, 0)) } else await B().lookAt(v(x, y, z))
        return 'ok'
      }
    },
    quickWait: { follow: 1 }
  }
}

// in: ctx (src/main.js) → out: the walking functions for skills.js and reflexes.js, and the commands about moving
function createMovement (ctx) {
  const walk = walking(ctx, staircases(ctx))
  const boats = boating(ctx, walk)
  return { ...walk, boats, commands: movementCommands(ctx, walk, boats) }
}

module.exports = { settings, profiles, createMovement, buildings, digGoal, followGoal, throwGoal, noLavaJumps, oddBlocks }
