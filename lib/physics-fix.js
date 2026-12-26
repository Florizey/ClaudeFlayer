'use strict'
// The physics library compares box edges exactly. A bot pressed against a block at x or z = 2, -2, 32 or -32 is, by rounding
// (2.3 - 0.3 = 1.9999999999999998), "already inside" it: it then walks into the block and the server throws it back, for
// good. Here edges that differ by less than EPS count as touching. Changes the library's class in memory, not its files.
const EPS = 1e-7
module.exports = function fix (AABB) {
  const P = AABB.prototype
  if (P.edgesFixed) return
  P.edgesFixed = true
  for (const [axis, min, max] of [['X', 'minX', 'maxX'], ['Z', 'minZ', 'maxZ']]) {
    const original = P[`computeOffset${axis}`]
    P[`computeOffset${axis}`] = function (other, offset) {
      const gap = offset > 0 ? this[min] - other[max] : other[min] - this[max]
      if (gap >= 0 || gap < -EPS) return original.call(this, other, offset)
      const touching = other.clone() // put its edge exactly on the block's edge
      if (offset > 0) touching[max] = this[min]; else touching[min] = this[max]
      return original.call(this, touching, offset)
    }
  }
}
