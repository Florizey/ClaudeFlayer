'use strict'
// Placing blocks and building.
// Help and tuning: settings.js. Apply edits with `ctl.js reload`.
module.exports = function (ctx, actions) {
  const { goals, Vec3, sleep, log, memory, check } = ctx
  const { B, v, key, S, smartGoto } = actions

  // ---------------------------------------------------------------- placing and building
  async function placeOne (item, target, token) {
    const bot = B()
    const at = bot.blockAt(target)
    if (at && at.boundingBox !== 'empty') return at.name === item ? 'already' : `blocked by ${at.name}`
    let ref = null
    for (const [dx, dy, dz] of [[0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]]) {
      const b = bot.blockAt(target.offset(dx, dy, dz))
      if (b && b.boundingBox === 'block') { ref = b; break }
    }
    if (!ref) return 'nothing to place against'
    const eye = bot.entity.position.offset(0, bot.entity.eyeHeight || 1.62, 0)
    const feet = bot.entity.position.floored()
    const inMyBody = target.x === feet.x && target.z === feet.z && (target.y === feet.y || target.y === feet.y + 1)
    if (eye.distanceTo(target.offset(0.5, 0.5, 0.5)) > S('building').placeReach || inMyBody) {
      await smartGoto(new goals.GoalPlaceBlock(target, bot.world, { range: 4 }), token, 1)
    }
    check(token)
    while (ctx.isEating()) await sleep(200)
    await bot.equip(ctx.invItem(item), 'hand')
    check(token)
    ctx.markPlacing()
    try { await bot.placeBlock(ref, target.minus(ref.position)) } catch (e) {
      const now = bot.blockAt(target)
      if (!now || now.boundingBox === 'empty') throw e
    }
    return 'placed'
  }
  // out (optional): { got, total } is filled in: blocks that stand there now, of all asked
  async function buildList (list, token, out = {}) {
    let placed = 0; let already = 0; const failed = []; const placedAt = []
    out.total = list.length; out.got = 0
    for (let i = 0; i < list.length; i++) {
      check(token)
      const b = list[i]
      if (!ctx.countItem(b.item)) {
        const need = list.slice(i).filter(x => x.item === b.item).length
        out.got = placed + already
        return `placed ${placed}; stopped: out of ${b.item} (need ${need} more)`
      }
      try {
        const r = await placeOne(b.item, b.pos, token)
        if (r === 'placed') { placed++; if (placedAt.length < 8) placedAt.push(key(b.pos)) } else if (r === 'already') already++; else failed.push(`${key(b.pos)}: ${r}`)
      } catch (e) {
        if (token.cancelled) throw e
        failed.push(`${key(b.pos)}: ${e.message}`)
      }
    }
    out.got = placed + already
    return `placed ${placed}${placed && placed <= 8 ? ` (${placedAt.join(' ')})` : ''}, already ${already}, failed ${failed.length}${failed.length ? ': ' + failed.slice(0, 6).join('; ') : ''}`
  }
  function groundY (x, z, fromY) {
    for (let y = fromY + 8; y >= fromY - 8; y--) {
      const b = B().blockAt(new Vec3(x, y, z))
      if (b && b.boundingBox === 'block' && !/leaves|log/.test(b.name)) return y
    }
    return null
  }
  // in: [{ pos, item }] → throws "I need 12 cobblestone" when the inventory does not cover what is still to place
  function needBlocks (list) {
    const need = {}
    for (const b of list) { const at = B().blockAt(b.pos); if (!at || at.name !== b.item) need[b.item] = (need[b.item] || 0) + 1 }
    const missing = Object.entries(need).map(([item, n]) => [item, n - ctx.countItem(item)]).filter(([, n]) => n > 0).map(([item, n]) => `${n} ${item}`).join(', ')
    if (missing) throw ctx.fail(`missing ${missing}`, { reply: { msg: 'need', item: missing } })
  }
  const isClear = b => b && b.boundingBox === 'empty' && !/water|lava/.test(b.name)

  // a flat, free square near the player or x,z
  function findSite (args) {
    const { player, x, z, size, height, radius, minDist } = { ...S('building').site, ...args }
    const bot = B()
    let c
    if (player) { const p = ctx.playerEntity(player).position; c = { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) } } else c = { x, y: Math.floor(bot.entity.position.y), z }
    const cands = []
    for (let dx = -radius; dx <= radius; dx++) for (let dz = -radius; dz <= radius; dz++) cands.push([c.x + dx, c.z + dz])
    const ctr = ([cx, cz]) => Math.hypot(cx + size / 2 - c.x, cz + size / 2 - c.z)
    cands.sort((a, b) => ctr(a) - ctr(b))
    for (const [cx, cz] of cands) {
      if (ctr([cx, cz]) < size / 2 + minDist) continue
      const h = groundY(cx, cz, c.y)
      if (h === null) continue
      let ok = true
      for (let dx = -1; dx <= size && ok; dx++) {
        for (let dz = -1; dz <= size && ok; dz++) {
          const inside = dx >= 0 && dz >= 0 && dx < size && dz < size
          if (inside && groundY(cx + dx, cz + dz, h) !== h) { ok = false; break }
          for (let dy = 1; dy <= height && ok; dy++) if (!isClear(bot.blockAt(v(cx + dx, h + dy, cz + dz)))) ok = false
          if (ok && memory.zoneAt(v(cx + dx, h + 1, cz + dz), 2)) ok = false
        }
      }
      if (ok) return { x: cx, y: h + 1, z: cz }
    }
    return null
  }

  return {
    // may take time; cancelled by stop, paused by reflexes
    tasks: {
      async place ({ item, x, y, z }, token) {
        ctx.invItem(item)
        const r = await placeOne(item, v(x, y, z), token)
        if (r !== 'placed' && r !== 'already') throw new Error(r)
        return `${item} at ${x},${y},${z}`
      },
      // blocks: [[x,y,z,item?], ...] placed in order. name= registers the build as a protected zone.
      async build (args, token) {
        const { blocks, item, name, owner } = args
        const num = n => n !== '' && n !== null && Number.isFinite(Number(n))
        if (!Array.isArray(blocks) || !blocks.every(b => Array.isArray(b) && b.slice(0, 3).every(num))) throw new Error('blocks must be [[x,y,z,item?], ...] with numbers')
        const list = blocks.map(b => ({ pos: v(b[0], b[1], b[2]), item: b[3] || item }))
        if (list.length >= S('building').confirmBlocks) await ctx.requireConfirm(token)
        needBlocks(list)
        const counts = {}
        const out = await buildList(list, token, counts)
        args.result = counts // fewer than asked: the bot says so instead of "Done"
        if (name) {
          const xs = list.map(b => b.pos.x); const ys = list.map(b => b.pos.y); const zs = list.map(b => b.pos.z)
          memory.addZone({ name, owner, min: [Math.min(...xs), Math.min(...ys), Math.min(...zs)], max: [Math.max(...xs), Math.max(...ys), Math.max(...zs)] })
        }
        return out
      },
      // simple box house; x,y,z = floor-level corner (lowest x and z). Registered as a protected zone + place.
      async house (args, token) {
        await ctx.requireConfirm(token)
        if (args.x === undefined) { // no spot given: a flat one near the player
          args.owner = args.owner || args.player || ctx.orderPlayer()
          const site = findSite({ player: args.player || ctx.orderPlayer(), size: args.size || S('building').house.size })
          if (!site) throw new Error('no flat spot near the player')
          Object.assign(args, site)
        }
        const { x, y, z, size, height, wall, door, doorSide, owner = args.player || ctx.orderPlayer() } = { ...S('building').house, ...args }
        let { roof, name } = args
        roof = roof || wall
        const n = size - 1; const mid = Math.floor(n / 2)
        const gap = { south: [mid, n], north: [mid, 0], east: [n, mid], west: [0, mid] }[doorSide]
        if (!gap) throw new Error('doorSide: north/south/east/west')
        const list = []
        for (let dy = 0; dy < height; dy++) {
          for (let dx = 0; dx <= n; dx++) {
            for (let dz = 0; dz <= n; dz++) {
              if (!(dx === 0 || dz === 0 || dx === n || dz === n)) continue
              if (dy < 2 && dx === gap[0] && dz === gap[1]) continue
              list.push({ pos: v(x + dx, y + dy, z + dz), item: wall })
            }
          }
        }
        const roofTiles = []
        for (let dx = 0; dx <= n; dx++) for (let dz = 0; dz <= n; dz++) roofTiles.push({ ring: Math.min(dx, dz, n - dx, n - dz), pos: v(x + dx, y + height, z + dz), item: roof })
        roofTiles.sort((a, b) => a.ring - b.ring)
        list.push(...roofTiles)
        needBlocks(list)
        const out = await buildList(list, token)
        // the door goes in from outside, facing into the house, so it sits flush with the wall
        if (door && door !== 'none' && ctx.countItem(door)) {
          const dpos = v(x + gap[0], y, z + gap[1])
          const out1 = { south: [0, 2], north: [0, -2], east: [2, 0], west: [-2, 0] }[doorSide]
          const stand = dpos.offset(out1[0], 0, out1[1])
          try {
            await smartGoto(new goals.GoalBlock(stand.x, stand.y, stand.z), token)
            await B().lookAt(dpos.offset(0.5, 0, 0.5), true)
            await placeOne(door, dpos, token)
          } catch (e) { if (token.cancelled) throw e; log('task', `door not placed: ${e.message}`) }
        }
        name = name || `house ${x},${y},${z}`
        memory.addZone({ name, owner, min: [x, y, z], max: [x + n, y + height, z + n] })
        memory.places[name] = { x: x + mid, y, z: z + mid, owner, note: `${size}x${size} ${wall} house, door ${doorSide}` }
        memory.save()
        return `${name}: ${out}`
      }
    },
    // answer immediately
    instant: {
      findsite: args => { const s = findSite(args); return s ? `site ${s.x},${s.y},${s.z}` : `no flat ${args.size || S('building').site.size} blocks wide spot nearby` }
    }
  }
}
