'use strict'
// Giving, collecting, chests and crafting.
// What each command does for Claude: guide.md. Tuning: settings.js. Apply edits with `ctl.js reload`.
module.exports = function (ctx, actions) {
  const { goals, sleep, check } = ctx
  const { B, S, smartGoto, resolveTarget } = actions

  function chestAt (args) {
    const bot = B()
    const { pos } = resolveTarget(args)
    const b = bot.blockAt(pos)
    if (b && /chest|barrel|shulker_box/.test(b.name)) return b
    const it = S('items')
    const near = bot.findBlock({ point: pos, matching: Object.values(bot.registry.blocksByName).filter(x => it.containers.test(x.name)).map(x => x.id), maxDistance: it.containerSearch })
    if (!near) throw new Error('no chest or barrel there')
    return near
  }
  async function tossItems (item, count) {
    const bot = B()
    ctx.invItem(item)
    let left = Math.min(count || Infinity, ctx.countItem(item))
    const want = left
    while (left > 0) {
      const stack = bot.inventory.items().find(i => i.name === item)
      if (!stack) break
      const n = Math.min(stack.count, left)
      if (n === stack.count) await bot.tossStack(stack); else await bot.toss(stack.type, null, n)
      left -= n
      await sleep(100)
    }
    return want - left
  }

  return {
    // may take time; cancelled by stop, paused by reflexes
    tasks: {
      // bring items to a player: walk over, face them, drop
      async give ({ player, item, count }, token) {
        const { pos } = resolveTarget({ player })
        await smartGoto(new goals.GoalNear(pos.x, pos.y, pos.z, S('movement').giveRange), token)
        const e = ctx.playerEntity(player)
        await B().lookAt(e.position.offset(0, e.height * 0.5, 0), true)
        const n = await tossItems(item, count)
        return `gave ${n} ${item}`
      },
      // pick up dropped items lying around
      async collect ({ item, radius = S('items').collectRadius }, token) {
        const bot = B()
        let n = 0
        for (let i = 0; i < S('items').collectMax; i++) {
          check(token)
          const drop = bot.nearestEntity(e => e.name === 'item' && e.position.distanceTo(bot.entity.position) <= radius &&
            (!item || (e.getDroppedItem && e.getDroppedItem() && e.getDroppedItem().name === item)))
          if (!drop) break
          await bot.pathfinder.goto(new goals.GoalNear(drop.position.x, drop.position.y, drop.position.z, 1)).catch(() => {})
          await sleep(300); n++
        }
        return `collected ${n} drops. ${ctx.invText()}`
      },
      async craft ({ item, count = 1 }, token) {
        const bot = B()
        const it = bot.registry.itemsByName[item]
        if (!it) throw new Error(`unknown item ${item}`)
        let table = null
        let recipe = bot.recipesFor(it.id, null, 1, null)[0]
        if (!recipe) {
          const radius = S('items').craftingTableSearch
          table = bot.findBlock({ matching: ctx.blockId('crafting_table'), maxDistance: radius })
          if (!table) throw new Error(`missing ingredients, or needs a crafting table (none within ${radius})`)
          recipe = bot.recipesFor(it.id, null, 1, table)[0]
          if (!recipe) throw new Error(`missing ingredients for ${item}`)
          await smartGoto(new goals.GoalNear(table.position.x, table.position.y, table.position.z, 2), token)
        }
        await bot.craft(recipe, count, table)
        return `crafted ${item}; have ${ctx.countItem(item)}`
      },
      async deposit ({ item = 'all', count, ...where }, token) {
        const bot = B()
        const chest = chestAt(where)
        await smartGoto(new goals.GoalNear(chest.position.x, chest.position.y, chest.position.z, 2), token)
        const c = await bot.openContainer(chest)
        try {
          const it = S('items')
          const items = bot.inventory.items().filter(i => item === 'all' ? !it.keepOnDeposit.test(i.name) && !(it.keepFoodOnDeposit && bot.registry.foodsByName[i.name]) : i.name === item)
          if (!items.length) throw new Error(`no ${item} to deposit`)
          let n = 0
          for (const i of items) { const k = count ? Math.min(count - n, i.count) : i.count; if (k <= 0) break; await c.deposit(i.type, null, k); n += k }
          return `deposited ${n} ${item}`
        } finally { c.close() }
      },
      async withdraw ({ item, count = 1, ...where }, token) {
        const bot = B()
        const chest = chestAt(where)
        await smartGoto(new goals.GoalNear(chest.position.x, chest.position.y, chest.position.z, 2), token)
        const c = await bot.openContainer(chest)
        try {
          const it = bot.registry.itemsByName[item]
          if (!it) throw new Error(`unknown item ${item}`)
          const have = c.containerItems().filter(i => i.type === it.id).reduce((s, i) => s + i.count, 0)
          if (!have) throw new Error(`no ${item} in that chest`)
          await c.withdraw(it.id, null, Math.min(count, have))
          return `took ${Math.min(count, have)} ${item}`
        } finally { c.close() }
      }
    },
    // answer immediately
    instant: {
      inventory: () => ctx.invText(),
      drop: async ({ item, count }) => {
        if (item === 'all') { for (const i of B().inventory.items()) await B().tossStack(i); return 'dropped all' }
        return `dropped ${await tossItems(item, count)} ${item}`
      }
    }
  }
}
