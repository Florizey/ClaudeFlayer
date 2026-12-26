'use strict'
// Giving, collecting, chests and crafting.
// Help and tuning: settings.js. Apply edits with `ctl.js reload`.
module.exports = function (ctx, actions) {
  const { goals, sleep, check, memory } = ctx
  const { B, S, smartGoto, resolveTarget, reachPlayer, fetchDrop, isBase, baseOf, goToBase, key } = actions

  // an empty slot in the chest, or a stack of the same item with space left
  function roomFor (c, i) {
    if (!c.slots || c.inventoryStart === undefined) return true // unknown: just try
    const slots = c.slots.slice(0, c.inventoryStart)
    return slots.some(s => !s) || slots.some(s => s && s.type === i.type && s.count < (s.stackSize || 64))
  }
  // containers around the bot, nearest first
  function containersNear () {
    const bot = B(); const it = S('items')
    const ids = Object.values(bot.registry.blocksByName).filter(x => it.containers.test(x.name)).map(x => x.id)
    return bot.findBlocks({ matching: ids, maxDistance: it.freeChestSearch, count: it.maxChests }).map(p => bot.blockAt(p)).filter(Boolean) // opening a player's chest is fine, also in a protected build
  }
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
  // Items fly where the bot looks. The server only learns that a moment after looking, so wait before dropping.
  async function aimAtFace (e) {
    const d = Math.hypot(e.position.x - B().entity.position.x, e.position.z - B().entity.position.z)
    const face = d >= S('items').handover.throwDistance - 1 // too close: thrown at the face it would fly past them, so at the feet
    await B().lookAt(e.position.offset(0, face ? e.height * 0.9 : 0, 0), true)
    await sleep(S('items').handover.aimMs)
  }
  // target: the player to throw them to, without: where it looks now
  async function tossItems (item, count, target) {
    const bot = B()
    ctx.invItem(item)
    let left = Math.min(count || Infinity, ctx.countItem(item))
    const want = left
    while (left > 0) {
      const stack = bot.inventory.items().find(i => i.name === item)
      if (!stack) break
      if (target && target.isValid !== false) await aimAtFace(target) // for every stack: they may have moved
      const n = Math.min(stack.count, left)
      if (n === stack.count) await bot.tossStack(stack); else await bot.toss(stack.type, null, n)
      left -= n
      await sleep(100)
    }
    return want - left
  }

  // throws "I need 2 stick" with what the closest recipe still lacks
  const runs = (recipe, count) => Math.ceil(count / (recipe.result.count || 1)) // count = items wanted; one recipe run makes result.count
  function needIngredients (it, count) {
    const bot = B()
    const recipes = bot.recipesAll(it.id, null, true)
    if (!recipes.length) throw new Error(`${it.name} cannot be crafted`)
    const lacks = recipes.map(r => r.delta.filter(d => d.count < 0)
      .map(d => ({ name: bot.registry.items[d.id].name, n: -d.count * runs(r, count) - ctx.countItem(bot.registry.items[d.id].name) })).filter(d => d.n > 0))
      .sort((a, b) => a.reduce((n, d) => n + d.n, 0) - b.reduce((n, d) => n + d.n, 0))[0]
    if (lacks.length) { const item = lacks.map(d => `${d.n} ${d.name}`).join(', '); throw ctx.fail(`missing ${item}`, { reply: { msg: 'need', item } }) }
  }
  // ---------------------------------------------------------------- handing over, checked
  // Other players' inventories are not visible, but the server announces every pickup (who, which item).
  const onGround = st => [...st.ids].map(id => B().entities[id]).filter(Boolean)
  // how many of the dropped items the player does not have: still on the ground, or back with the bot
  function missing (st, item) {
    const ground = onGround(st).reduce((n, e) => n + ((e.getDroppedItem() || {}).count || 1), 0)
    return ground + Math.max(0, ctx.countItem(item) - st.base)
  }
  // drop `count`, then wait until the player has them all or `waitMs` is over; sets st.left
  async function handOver (st, playerEntity, item, count, waitMs, token) {
    const bot = B()
    const before = new Set(Object.keys(bot.entities))
    let taker = null
    const track = () => {
      for (const e of Object.values(bot.entities)) {
        if (before.has(String(e.id)) || e.name !== 'item' || e.position.distanceTo(bot.entity.position) > S('items').handover.trackRadius) continue
        const d = e.getDroppedItem()
        if (d && d.name === item) st.ids.add(e.id)
      }
    }
    const onCollect = (who, what) => { track(); if (who && what && st.ids.has(what.id)) taker = who }
    ctx.invItem(item)
    const have = ctx.countItem(item)
    const n = Math.min(count || Infinity, have)
    if (!st.tries) st.total = n
    st.ids.clear(); st.base = have - n; st.left = n; st.tries++
    st.at = ctx.pos()
    memory.removeDrop(st.drop)
    st.drop = memory.addDrop({ item, count: n, player: playerEntity.username, pos: st.at.split(',').map(Number), at: new Date().toISOString() })
    bot.on('playerCollect', onCollect)
    try {
      await tossItems(item, n, playerEntity)
      for (const end = Date.now() + waitMs; Date.now() < end;) {
        await sleep(100)
        check(token)
        track()
        const ground = onGround(st)[0]
        if (ground) { const p = ground.position.floored(); st.at = `${p.x},${p.y},${p.z}` }
        st.left = missing(st, item)
        if (!st.left && taker && taker.id === playerEntity.id) return
      }
    } finally {
      track()
      const ground = onGround(st) // the memory keeps what is still lying there
      memory.removeDrop(st.drop)
      if (ground.length) st.drop = memory.addDrop({ ...st.drop, count: ground.reduce((n, e) => n + ((e.getDroppedItem() || {}).count || 1), 0), pos: st.at.split(',').map(Number) })
      bot.removeListener('playerCollect', onCollect)
    }
    if (!st.left && !(taker && taker.id === playerEntity.id)) {
      throw new Error(`${item} is gone from ${st.at}, but not to that player${taker ? ` (${ctx.label(taker)} took it)` : ''}`)
    }
  }
  async function takeBack (st, token) {
    for (const e of onGround(st)) {
      check(token)
      await B().pathfinder.goto(new goals.GoalNear(e.position.x, e.position.y, e.position.z, 0)).catch(() => {})
      await sleep(300)
    }
  }

  return {
    // may take time; cancelled by stop, paused by reflexes
    tasks: {
      // in: { player, item, count } → out: "gave N item" once the player picked them up. Not picked up: take the
      // items back and drop them again (settings.js handover), then tell the player where they are.
      // Progress is kept in args.state: a reflex restarts the task with the same args, and nothing is given twice.
      async give (args, token) {
        const { player, item, count } = args
        const h = S('items').handover
        const st = args.state || (args.state = { total: 0, left: 0, tries: 0, ids: new Set(), base: 0, at: '' })
        if (st.tries) st.left = missing(st, item) // resumed after a reflex
        while (!st.tries || (st.left > 0 && st.tries < h.waitsMs.length)) {
          let e
          try {
            if (st.tries) await takeBack(st, token)
            e = await reachPlayer(player, S('movement').giveRange, token, st.reach = st.reach || {}, true)
          } catch (err) { // cannot get there again: tell the player where the items lie
            if (token.cancelled || !onGround(st).length) throw err
            break
          }
          check(token)
          await handOver(st, e, item, st.tries ? st.left : count, h.waitsMs[st.tries], token)
        }
        if (!st.left) return `gave ${st.total} ${item}`
        ctx.say(ctx.template('notReceived', { coordinates: st.at }))
        throw ctx.fail(`gave ${st.total - st.left} ${item}; ${player} did not pick up ${st.left}, left at ${st.at}`, { told: true })
      },
      // pick up dropped items lying around
      async collect ({ item, radius = S('items').collectRadius }, token) {
        const bot = B()
        let n = 0
        const skipped = new Set()
        for (let i = 0; i < S('items').collectMax; i++) {
          check(token)
          const drop = bot.nearestEntity(e => e.name === 'item' && !skipped.has(e) && e.position.distanceTo(bot.entity.position) <= radius &&
            (!item || (e.getDroppedItem && e.getDroppedItem() && e.getDroppedItem().name === item)))
          if (!drop) break
          if (await fetchDrop(drop, token, 300, 700)) n++; else skipped.add(drop)
        }
        return `collected ${n} drops${skipped.size ? `, ${skipped.size} out of reach` : ''}. ${ctx.invText()}`
      },
      async craft ({ item, count = 1 }, token) {
        const bot = B()
        const it = bot.registry.itemsByName[item]
        if (!it) throw new Error(`unknown item ${item}`)
        let table = null
        let recipe = bot.recipesFor(it.id, null, count, null)[0]
        if (!recipe) {
          const radius = S('items').craftingTableSearch
          table = bot.findBlock({ matching: ctx.blockId('crafting_table'), maxDistance: radius })
          needIngredients(it, count)
          if (!table) throw ctx.fail(`no crafting table within ${radius}`, { reply: { msg: 'need', item: 'crafting table' } })
          recipe = bot.recipesFor(it.id, null, count, table)[0]
          if (!recipe) throw new Error(`missing ingredients for ${item}`)
          await smartGoto(new goals.GoalNear(table.position.x, table.position.y, table.position.z, 2), token)
        }
        // one run at a time: on a busy server a run can leave its ingredients in the 2x2 grid with nothing made. Closing
        // the inventory gives them back (a table's window is closed by mineflayer itself); then that run is done again
        const want = ctx.countItem(item) + runs(recipe, count) * recipe.result.count
        let tries = S('items').craftRetries
        for (let i = runs(recipe, count); i > 0;) {
          const before = ctx.countItem(item)
          await bot.craft(recipe, 1, table)
          if (!table) bot.closeWindow(bot.inventory)
          await sleep(S('items').craftSettleMs)
          if (ctx.countItem(item) > before) { i--; continue }
          if (--tries < 0) break
          ctx.log('task', `a craft of ${item} made nothing, again`)
        }
        const have = ctx.countItem(item)
        if (have < want) throw new Error(`crafted only part: have ${have} ${item}`)
        return `crafted ${item}; have ${have}`
      },
      // a chest named (place=, x y z, near player=) → that one. place=base → the player's base (asked if not known). No
      // chest named → the nearest one with room. A full chest is left for the next one, and remembered as full for a while.
      async deposit ({ item = 'all', count, ...where }, token) {
        const bot = B(); const it = S('items')
        const items = () => bot.inventory.items().filter(i => item === 'all' ? !it.keepOnDeposit.test(i.name) && !(it.keepFoodOnDeposit && bot.registry.foodsByName[i.name]) : i.name === item)
        if (!items().length) throw new Error(`no ${item} to deposit`)
        let base = null; let chests
        const owner = where.player || ctx.orderPlayer()
        if (isBase(where.place)) {
          base = await baseOf(owner, token)
          await goToBase(base, token)
          chests = containersNear()
        } else if (where.place || where.x !== undefined || where.player) {
          chests = [chestAt(where)]
        } else {
          chests = containersNear()
          if (!chests.length && owner && memory.bases[owner]) { base = memory.bases[owner]; await goToBase(base, token); chests = containersNear() } // none here: the player's base
        }
        if (!chests.length) throw ctx.fail(`no chest or barrel within ${it.freeChestSearch} blocks`, { reply: { msg: 'notFound', item: 'chest' } })
        const fullUntil = k => base && base.full && base.full[k] > Date.now() - it.fullForgetMin * 60000
        chests.sort((a, b) => fullUntil(key(a.position)) - fullUntil(key(b.position))) // known full ones last
        const total = count || Infinity
        let n = 0; let tried = 0
        for (const chest of chests) {
          if (n >= total || !items().length) break
          check(token)
          try { await smartGoto(new goals.GoalNear(chest.position.x, chest.position.y, chest.position.z, 2), token) } catch (e) {
            if (token.cancelled) throw e
            ctx.log('items', `could not get to the chest at ${key(chest.position)}: ${e.message}`); continue
          }
          tried++
          const c = await bot.openContainer(chest)
          let full = false
          try {
            for (const i of items()) {
              const k = Math.min(total - n, i.count); if (k <= 0) break
              if (!roomFor(c, i)) { full = true; break } // checked first: a failed deposit leaves the stack on the cursor
              try { await c.deposit(i.type, null, k); n += k } catch (e) { if (!/full/i.test(e.message)) throw e; full = true; break }
            }
          } finally { c.close() }
          // what a failed deposit left on the cursor comes back to the inventory once the chest is closed
          for (let w = 0; full && w < 10 && !items().length; w++) await sleep(100)
          if (full) {
            ctx.log('items', `chest at ${key(chest.position)} is full, trying the next one`)
            if (base) { base.full = base.full || {}; base.full[key(chest.position)] = Date.now(); memory.save() }
          } else if (base && base.full) delete base.full[key(chest.position)]
        }
        if (!n) throw ctx.fail(tried ? `all ${tried} chests are full` : 'could not get to any chest', { reply: { msg: 'cant' } })
        const left = items().length && count === undefined ? '; no room for the rest' : count !== undefined && n < count ? `; no room for ${count - n}` : ''
        return `deposited ${n} ${item}${left}`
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
      drops: () => memory.dropped.map(d => `${d.count} ${d.item} at ${d.pos.join(',')}${d.player ? ` for ${d.player}` : ''}, ${Math.round((Date.now() - new Date(d.at)) / 60000)} min ago`).join('\n') || 'no drops',
      drop: async ({ item, count }) => {
        const note = (name, n) => memory.addDrop({ item: name, count: n, pos: ctx.pos().split(',').map(Number), at: new Date().toISOString() })
        if (item === 'all') { for (const i of B().inventory.items()) { await B().tossStack(i); note(i.name, i.count) } return 'dropped all' }
        const n = await tossItems(item, count)
        note(item, n)
        return `dropped ${n} ${item}`
      }
    }
  }
}
