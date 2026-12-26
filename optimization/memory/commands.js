'use strict'
// Named places and notes. `worlds` and `forgetworld` are core commands in static-configs/bot.js.
// Help and tuning: settings.js. Apply edits with `ctl.js reload`.
module.exports = function (ctx, actions) {
  const { memory } = ctx
  const { B, v, key } = actions

  return {
    // answer immediately
    instant: {
      places: () => [...Object.entries(memory.places).map(([n, p]) => `${n}: ${p.x},${p.y},${p.z}${p.owner ? ' (' + p.owner + ')' : ''}${p.note ? ' - ' + p.note : ''}`),
        ...Object.entries(memory.bases || {}).map(([pl, b]) => `base of ${pl}: ${b.pos.map(c => c ?? '?').join(',')}${Object.keys(b.objects || {}).length ? ' - ' + Object.entries(b.objects).map(([k, l]) => `${l.length} ${k}`).join(', ') : ''}`)].join('\n') || 'no places',
      // remember name=.. [x y z | player=..] [owner note]; with x2 y2 z2 it also becomes a protected zone
      remember: ({ name, x, y, z, player, owner, note, x2, y2, z2 }) => {
        if (!name) throw new Error('name required')
        const p = x !== undefined ? v(x, y, z) : player ? ctx.playerEntity(player).position.floored() : B().entity.position.floored()
        memory.places[name] = { x: p.x, y: p.y, z: p.z, owner, note }
        if (x2 !== undefined) memory.addZone({ name, owner, min: [Math.min(p.x, x2), Math.min(p.y, y2), Math.min(p.z, z2)], max: [Math.max(p.x, x2), Math.max(p.y, y2), Math.max(p.z, z2)] })
        memory.save()
        ctx.understood()
        return `remembered ${name} at ${key(p)}${x2 !== undefined ? ' (protected zone)' : ''}`
      },
      forget: ({ name }) => { delete memory.places[name]; memory.zones = memory.zones.filter(z => z.name !== name); memory.save(); ctx.understood(); return `forgot ${name}` },
      note: ({ text }) => { memory.notes.push(`${new Date().toISOString().slice(0, 16)} ${text}`); memory.notes = memory.notes.slice(-100); memory.save(); ctx.understood(); return 'noted' },
      notes: () => memory.notes.slice(-20).join('\n') || 'no notes'
    }
  }
}
