'use strict'
// Turning idle behaviour on and off (the behaviour itself: lib/idle.js).
// Help and tuning: settings.js. Apply edits with `ctl.js reload`.
module.exports = function (ctx) {
  return {
    // answer immediately
    instant: {
      idle: ({ on = true }) => `idle ${ctx.setIdle(on === true || on === 'on') ? 'on' : 'off'}`
    }
  }
}
