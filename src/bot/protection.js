'use strict'
// Never break what players built. What counts as built, and the margins: src/config/tuning.js protection.

// ================================================================ trees: large oaks and cherries grow sideways branches, and a sideways log usually means "built by a player".
//   treeOf     in: position of a log → out: positions of all logs connected to it (same kind, also diagonally)
//   isBranch   in: a sideways log → out: true when it is the branch of a wild tree. In doubt it is a build
function wildTrees (ctx) {
  const { Vec3, memory } = ctx
  const S = () => ctx.opt('protection').tree
  const at = p => ctx.bot.blockAt(p)
  const key = p => `${p.x},${p.y},${p.z}`
  const prop = (b, name) => { const v = b.getProperties && b.getProperties()[name]; return v === undefined ? '' : String(v) } // true or 'true', by version

  function treeOf (from) {
    const start = at(from)
    if (!start) return []
    const seen = new Set([key(start.position)]); const logs = [start.position]
    for (let i = 0; i < logs.length && logs.length < S().maxLogs; i++) {
      for (let x = -1; x <= 1; x++) {
        for (let y = -1; y <= 1; y++) {
          for (let z = -1; z <= 1; z++) {
            const p = logs[i].offset(x, y, z); const k = key(p)
            if (seen.has(k)) continue
            seen.add(k)
            const b = at(p)
            if (b && b.name === start.name) logs.push(new Vec3(p.x, p.y, p.z))
          }
        }
      }
    }
    return logs
  }

  // logs of trees already recognised (key → name): half cut they no longer look like one
  let wild = new Map()
  let refused = new Map() // the same for "no", only for a few seconds
  function isBranch (b) {
    const k = key(b.position)
    if (wild.get(k) === b.name) return true
    if (refused.has(k)) return false
    const logs = treeOf(b.position)
    const ok = looksWild(logs)
    if (wild.size > 5000) wild = new Map()
    for (const p of logs) (ok ? wild : refused).set(key(p), b.name)
    return ok
  }
  function looksWild (logs) {
    const s = S()
    if (logs.length >= s.maxLogs) return false
    const own = new Set(logs.map(key)); const leaves = new Set(); let trunks = 0
    for (const p of logs) {
      if (memory.playerBlocks.has(key(p))) return false
      const under = at(p.offset(0, -1, 0))
      const rests = !own.has(key(p.offset(0, -1, 0))) && !!under && under.boundingBox !== 'empty' && !/_leaves$/.test(under.name)
      if (rests) {
        if (/^[xz]$/.test(prop(at(p), 'axis'))) return false // lies on something: a wall, a floor, a bridge
        if (!s.ground.test(under.name) || ++trunks > 1) return false // two posts carry a beam
      }
      for (const [x, y, z] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
        const q = p.offset(x, y, z); const n = at(q)
        if (!n || !/_leaves$/.test(n.name)) continue
        if (prop(n, 'persistent') === 'true') return false // leaves placed by hand
        leaves.add(key(q))
      }
    }
    return leaves.size >= s.minLeaves
  }
  return { treeOf, isBranch, clear: () => { refused = new Map() } }
}

// ================================================================ builds: is this block built, or too close to something built? Also remembers what players place while it watches
function createProtection (ctx) {
  const { Vec3, memory } = ctx
  const B = () => ctx.bot
  const S = () => ctx.opt('protection')
  const tree = wildTrees(ctx)

  const ownWall = new Set() // step blocks of its ways, and what it put between a creeper and itself: its own, not a build
  function isArtificial (b) {
    const s = S()
    if (b && ownWall.size && ownWall.has(`${b.position.x},${b.position.y},${b.position.z}`)) return false
    if (!b || (b.boundingBox === 'empty' && !s.builtNonSolid.test(b.name))) return false
    if (s.logs.test(b.name) && !/^stripped_/.test(b.name)) {
      const axis = b.getProperties && b.getProperties().axis
      return (axis === 'x' || axis === 'z') && !tree.isBranch(b) // sideways logs are almost always built
    }
    return s.artificial.test(b.name) && !s.natural.test(b.name)
  }

  // Returns a reason string if digging/placing at p would touch or come near a player build, else null.
  // a block of its wall with a creeper still behind it stays: it looks for another way out
  const holds = p => ownWall.size > 0 && ownWall.has(`${p.x},${p.y},${p.z}`) && ctx.creeperFrom(p) <= ctx.opt('combat').avoid.near
  function isProtected (p, margin = S().margin, zoneMargin = Math.max(margin, S().zoneMargin ?? margin)) {
    p = new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z))
    if (holds(p)) return 'holding off a creeper'
    const z = memory.zoneAt(p, margin === 0 ? 0 : zoneMargin)
    if (z) return `near ${z.name}`
    for (let dx = -margin; dx <= margin; dx++) {
      for (let dy = -margin; dy <= margin; dy++) {
        for (let dz = -margin; dz <= margin; dz++) {
          const q = p.offset(dx, dy, dz)
          if (memory.playerBlocks.has(`${q.x},${q.y},${q.z}`)) return `near a player-placed block at ${q.x},${q.y},${q.z}`
          const b = B().blockAt(q)
          if (isArtificial(b)) return `near ${b.name} at ${q.x},${q.y},${q.z}`
        }
      }
    }
    return null
  }

  // the pathfinder asks about many blocks per route: answers are cached for a few seconds
  const cache = new Map()
  const clearCache = () => { cache.clear(); tree.clear() }
  setInterval(clearCache, S().cacheMs || 10000).unref()
  // the ground a player stands on, and what is right beside and below it: they would fall
  function underPlayer (p) {
    const bot = B(); const s = S().underPlayer
    return Object.values((bot && bot.players) || {}).some(({ entity: e, username }) => e && username !== bot.username && p.y < Math.floor(e.position.y + 0.01) && p.y >= e.position.y - s.deep &&
      Math.abs(p.x + 0.5 - e.position.x) <= s.around && Math.abs(p.z + 0.5 - e.position.z) <= s.around)
  }
  function protectedCached (p) { // breaking: full margins
    if (underPlayer(p)) return true // never from the cache: they walk around
    const k = `b${p.x},${p.y},${p.z}`
    if (holds(p)) return 'holding off a creeper'
    if (!cache.has(k)) cache.set(k, isProtected(p))
    return cache.get(k)
  }
  function placeBlockedCached (p) { // placing step blocks: only not inside a build or touching it
    const k = `p${p.x},${p.y},${p.z}`
    if (!cache.has(k)) cache.set(k, isProtected(p, S().stepBlockMargin, 0))
    return cache.get(k)
  }

  // remember blocks that players place while the bot watches
  let botPlacingUntil = 0
  // A sapling that turns straight into a log is a tree growing; by hand that is impossible (the sapling must go first).
  // The rest of the trunk arrives within moments, before or after it, and does not count as placed by a player.
  let placedLogs = [] // { k, p, name, t } logs just remembered as placed
  let grown = [] // { p, name, t } trees that just grew
  const sameTree = (tree, p, name, t) => tree.name === name && Math.abs(tree.t - t) <= S().grown.withinMs &&
    Math.abs(p.x - tree.p.x) <= S().grown.reach && Math.abs(p.z - tree.p.z) <= S().grown.reach && p.y >= tree.p.y
  function treeGrowth (oldB, newB) {
    const now = Date.now()
    placedLogs = placedLogs.filter(o => now - o.t <= S().grown.withinMs)
    grown = grown.filter(o => now - o.t <= S().grown.withinMs)
    if (!S().logs.test(newB.name)) return false
    if (S().grown.sapling.test(oldB.name)) {
      const tree = { p: newB.position, name: newB.name, t: now }
      grown.push(tree)
      memory.playerBlocks.delete(`${newB.position.x},${newB.position.y},${newB.position.z}`)
      for (const o of placedLogs) if (sameTree(tree, o.p, o.name, o.t)) memory.playerBlocks.delete(o.k)
      cache.clear()
      memory.save()
      return true
    }
    return grown.some(tree => sameTree(tree, newB.position, newB.name, now))
  }
  // blocks the bot digs itself: when the server puts one back, no player placed it
  const ownDigs = new Map() // key → { name, t }
  function digging (b) {
    for (const [k, d] of ownDigs) if (Date.now() - d.t > S().ownDigMs) ownDigs.delete(k)
    ownDigs.set(`${b.position.x},${b.position.y},${b.position.z}`, { name: b.name, t: Date.now() })
  }
  const putBack = b => { const d = ownDigs.get(`${b.position.x},${b.position.y},${b.position.z}`); return !!d && d.name === b.name && Date.now() - d.t <= S().ownDigMs }
  // The bot itself put a block down: for a build it says so before (markPlacing), else it is a step block of its way, which it may
  // take away again. Protected like a build, it would lock the bot in.
  function markWall (p) { if (ownWall.size > 200) ownWall.delete(ownWall.values().next().value); ownWall.add(`${p.x},${p.y},${p.z}`); cache.clear() }
  // Where it tries to put which step block. The server sometimes answers "still empty" and puts it there all the same: then no
  // blockPlaced comes, and it would count as a build right under its feet
  const ownPuts = new Map() // key → { name, t }
  function placing (p, name) {
    const k = `${p.x},${p.y},${p.z}`; ownPuts.delete(k)
    if (Date.now() < botPlacingUntil) return // of a build
    for (const [o, d] of ownPuts) if (Date.now() - d.t > S().ownPutMs) ownPuts.delete(o)
    ownPuts.set(k, { name, t: Date.now() })
  }
  function ownPut (b) {
    const k = `${b.position.x},${b.position.y},${b.position.z}`; const d = ownPuts.get(k)
    if (!d || d.name !== b.name || Date.now() - d.t > S().ownPutMs) return false
    return ownPuts.delete(k)
  }
  function onPlaced (oldB, newB) {
    if (!newB || !newB.position) return
    if (Date.now() < botPlacingUntil) ownWall.delete(`${newB.position.x},${newB.position.y},${newB.position.z}`); else markWall(newB.position)
  }
  function onBlockUpdate (oldB, newB) {
    if (!newB || !oldB || oldB.type === newB.type) return
    if (ownPut(newB)) return markWall(newB.position)
    if (Date.now() < botPlacingUntil) return
    if (treeGrowth(oldB, newB) || putBack(newB)) return
    const pp = S().playerPlaced
    if (newB.boundingBox === 'empty' || pp.ignore.test(newB.name)) return
    if (oldB.boundingBox !== 'empty' && !pp.replaceable.test(oldB.name)) return
    const bot = B()
    const p = newB.position
    const c = p.offset(0.5, 0.5, 0.5)
    const others = Object.values(bot.players).filter(pl => pl.entity && pl.username !== bot.username).map(pl => pl.entity.position.distanceTo(c))
    if (!others.length || Math.min(...others) >= pp.maxPlayerDistance) return
    if (bot.entity && bot.entity.position.distanceTo(c) <= Math.min(...others)) return // the bot is closer: its own step block
    const k = `${p.x},${p.y},${p.z}`; ownWall.delete(k)
    if (S().logs.test(newB.name) && !memory.playerBlocks.has(k)) placedLogs.push({ k, p, name: newB.name, t: Date.now() })
    memory.playerBlocks.add(k)
    cache.clear()
    memory.save()
  }

  return {
    isArtificial,
    isProtected,
    protectedCached,
    placeBlockedCached,
    onBlockUpdate,
    underPlayer,
    clearProtectCache: clearCache,
    treeOf: tree.treeOf,
    digging,
    markWall,
    placing,
    onPlaced,
    markPlacing: (ms = 2000) => { botPlacingUntil = Date.now() + ms }
  }
}

module.exports = { createProtection }
