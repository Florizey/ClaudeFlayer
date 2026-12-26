'use strict'
// Trees. Large oaks and cherries grow sideways branches, and a sideways log usually means "built by a player".
//   treeOf     in: position of a log → out: positions of all logs connected to it (same kind, also diagonally)
//   isBranch   in: a sideways log → out: true when it is the branch of a wild tree, not part of a build
// What a wild tree looks like: optimization/protection/settings.js `tree`. In doubt it is a build.
module.exports = function (ctx) {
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
