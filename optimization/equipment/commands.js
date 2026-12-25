'use strict'
// Holding and wearing items. Wearing the best armor is automatic (lib/reflexes.js).
// Help and tuning: settings.js. Apply edits with `ctl.js reload`.
module.exports = function (ctx, actions) {
  const { B } = actions

  return {
    // answer immediately
    instant: {
      equip: async ({ item, dest = 'hand' }) => { await B().equip(ctx.invItem(item), dest); return `equipped ${item}` }
    }
  }
}
