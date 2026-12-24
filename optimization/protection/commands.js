'use strict'
// Checking and registering protected areas (the rule itself: lib/protection.js).
// What each command does for Claude: guide.md. Tuning: settings.js. Apply edits with `ctl.js reload`.
module.exports = function (ctx, actions) {
  const { memory } = ctx
  const { v } = actions

  return {
    // answer immediately
    instant: {
      // is it OK to dig here? (protected = player build or close to one)
      check: ({ x, y, z }) => ctx.isProtected(v(x, y, z)) || 'free',
      zones: () => memory.zones.map(z => `${z.name}: ${z.min.join(',')} -> ${z.max.join(',')}${z.owner ? ' (' + z.owner + ')' : ''}`).join('\n') || 'no zones',
      protect: ({ name, x, y, z, x2, y2, z2, owner }) => {
        memory.addZone({ name, owner, min: [Math.min(x, x2), Math.min(y, y2), Math.min(z, z2)], max: [Math.max(x, x2), Math.max(y, y2), Math.max(z, z2)] })
        return `protected ${name}`
      }
    }
  }
}
