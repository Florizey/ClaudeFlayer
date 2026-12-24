'use strict'
// Build protection (rule 2). What counts as built, and the margins, are in optimization/protection/settings.js.
module.exports = function (ctx) {
  const { Vec3, memory } = ctx
  const B = () => ctx.bot
  const S = () => ctx.opt('protection')

  function isArtificial (b) {
    const s = S()
    if (!b || (b.boundingBox === 'empty' && !s.builtNonSolid.test(b.name))) return false
    if (s.logs.test(b.name) && !/^stripped_/.test(b.name)) {
      const axis = b.getProperties && b.getProperties().axis
      return axis === 'x' || axis === 'z' // sideways logs are almost always built
    }
    return s.artificial.test(b.name) && !s.natural.test(b.name)
  }

  // Returns a reason string if digging/placing at p would touch or come near a player build, else null.
  function isProtected (p, margin = S().margin, zoneMargin = Math.max(margin, S().zoneMargin ?? margin)) {
    p = new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z))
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
  setInterval(() => cache.clear(), S().cacheMs || 10000).unref()
  function protectedCached (p) { // breaking: full margins
    const k = `b${p.x},${p.y},${p.z}`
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
  function onBlockUpdate (oldB, newB) {
    if (!newB || !oldB || oldB.type === newB.type || Date.now() < botPlacingUntil) return
    const pp = S().playerPlaced
    if (newB.boundingBox === 'empty' || pp.ignore.test(newB.name)) return
    if (oldB.boundingBox !== 'empty' && !pp.replaceable.test(oldB.name)) return
    const bot = B()
    const p = newB.position
    const c = p.offset(0.5, 0.5, 0.5)
    const others = Object.values(bot.players).filter(pl => pl.entity && pl.username !== bot.username).map(pl => pl.entity.position.distanceTo(c))
    if (!others.length || Math.min(...others) >= pp.maxPlayerDistance) return
    if (bot.entity && bot.entity.position.distanceTo(c) <= Math.min(...others)) return // the bot is closer: its own step block
    memory.playerBlocks.add(`${p.x},${p.y},${p.z}`)
    cache.clear()
    memory.save()
  }

  return {
    isArtificial,
    isProtected,
    protectedCached,
    placeBlockedCached,
    onBlockUpdate,
    clearProtectCache: () => cache.clear(),
    markPlacing: (ms = 2000) => { botPlacingUntil = Date.now() + ms }
  }
}
