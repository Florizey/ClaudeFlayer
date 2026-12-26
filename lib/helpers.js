'use strict'
// Read-only questions about the world and the inventory, shared by the other modules and the commands.
module.exports = function (ctx) {
  const B = () => ctx.bot
  const DIRS = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] }

  const label = e => e.username || e.name || 'entity'
  const dist = e => e.position.distanceTo(B().entity.position)
  const isHostile = e => e.type === 'hostile' || e.kind === 'Hostile mobs'
  const nearestPlayer = range => B().nearestEntity(e => e.type === 'player' && e.username !== B().username && dist(e) <= range)
  const pos = () => { const p = B().entity.position; return `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}` }

  function facing () {
    const yaw = B().entity.yaw
    const dx = -Math.sin(yaw); const dz = -Math.cos(yaw)
    return Math.abs(dx) > Math.abs(dz) ? (dx > 0 ? 'east' : 'west') : (dz > 0 ? 'south' : 'north')
  }
  const countItem = name => B().inventory.items().filter(i => i.name === name).reduce((n, i) => n + i.count, 0)
  function invText () {
    const totals = {}
    for (const i of B().inventory.items()) totals[i.name] = (totals[i.name] || 0) + i.count
    return 'inv: ' + (Object.entries(totals).map(([n, c]) => `${c} ${n}`).join(', ') || 'empty')
  }
  function nearbyText (radius = ctx.opt('basics').nearbyRadius) {
    const bot = B()
    const list = Object.values(bot.entities).filter(e => e !== bot.entity && e.position && dist(e) <= radius)
      .sort((a, b) => dist(a) - dist(b)).slice(0, 15).map(e => `${label(e)}${isHostile(e) ? '(hostile)' : ''} ${dist(e).toFixed(0)}m`)
    return 'nearby: ' + (list.join(', ') || 'nothing')
  }
  function stateText () {
    const bot = B()
    const dim = String(bot.game.dimension || '').replace('minecraft:', '')
    const zone = ctx.memory.zoneAt(bot.entity.position.floored())
    const worn = [5, 6, 7, 8].map(s => bot.inventory.slots[s]).filter(Boolean).map(i => i.name.split('_')[0])
    const reflex = ctx.reflex()
    return [
      `pos ${pos()} ${dim} facing ${facing()}${zone ? ` in "${zone.name}"` : ''} | hp ${bot.health === undefined ? '?' : Math.round(bot.health)} food ${bot.food ?? '?'} | time ${bot.time.timeOfDay}`,
      `hand: ${bot.heldItem ? bot.heldItem.name : 'empty'} | armor: ${worn.join(',') || 'none'} | task: ${ctx.taskText()} | reflex: ${reflex ? reflex.name : 'none'} | idle: ${ctx.idleStatus()}`,
      `order: ${ctx.orderText()}`,
      nearbyText(),
      invText()
    ].join('\n')
  }
  function playerEntity (name) {
    const p = B().players[name]
    if (!p || !p.entity) throw new Error(`player ${name} is not in view`)
    return p.entity
  }
  function blockId (name) { const b = B().registry.blocksByName[name]; if (!b) throw new Error(`unknown block ${name}`); return b.id }
  function invItem (name) { const it = B().inventory.items().find(i => i.name === name); if (!it) throw new Error(`no ${name} in inventory`); return it }

  // a block full of water: water, bubbles, water plants (always in water) or waterlogged
  const WATERY = /^(water|bubble_column|kelp|kelp_plant|seagrass|tall_seagrass)$/
  const isWater = b => !!b && (WATERY.test(b.name) || !!(b.getProperties && b.getProperties().waterlogged === true))
  const isAir = b => !!b && /^(cave_|void_)?air$/.test(b.name)

  return { isWater, isAir, DIRS, label, dist, isHostile, nearestPlayer, pos, facing, countItem, invText, nearbyText, stateText, playerEntity, blockId, invItem }
}
