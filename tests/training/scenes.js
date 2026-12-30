'use strict'
// The training orders: for each kind the words of the player, the scene it happens in, and how the WORLD shows that it was done.
// Never trusts what the bot says. A kind: { level 1 (common) .. 4 (hard), make(r) → { say: [texts], setup(s), check(s) } }, optional:
//   during(s): what happens meanwhile; plan: what the agent would send if the bot asks it; tool: handed over when it says "I need a ..";
//   answer: { swim|confirm|protected|base: text } (default yes); ends: 'cancelled' (the order must not finish)
// s: the scene helpers of run.js. s.P / s.W: names of player and worker, s.o: the spot. Checks → null when right, else what is wrong.

function rng (seed) { // the same numbers for the same seed
  let a = seed >>> 0
  const f = () => { a = (a + 0x6D2B79F5) >>> 0; let t = Math.imul(a ^ (a >>> 15), a | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
  f.int = (lo, hi) => lo + Math.floor(f() * (hi - lo + 1))
  f.pick = list => list[Math.floor(f() * list.length)]
  return f
}
// the player got at least n of these (all kinds together)
const got = (n, ...items) => async s => { let c = 0; for (const i of items) c += await s.count(s.P, i); return c >= n ? null : `player has ${c} of ${n} ${items[0]}` }
const all = (...checks) => async s => { for (const c of checks) { const r = await c(s); if (r) return r } return null }
const near = within => Object.assign(async s => { const [a, b] = [await s.pos(s.P), await s.pos(s.W)]; const d = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]); return d <= within ? null : `${d.toFixed(1)} blocks from the player` }, { stays: true }) // stays: the player does not walk about meanwhile
const LOG = '#minecraft:logs'

// ---- difficult places (topic 1 of tests/test.md): the bot is put into one, the player on the flat ground says "come to me".
// With nothing, a pickaxe, blocks, or both. It has 3 minutes, must stay alive and may not ask the agent
const KITS = [[], [['stone_pickaxe', 1]], [['dirt', 16]], [['stone_pickaxe', 1], ['dirt', 16]], [['oak_log', 4]]]
const hard = (level, build, more = {}) => ({
  level, sec: 180, group: 'hard', make: r => {
    const kit = r.pick(KITS); let died = 0
    return {
      ...more, say: [r.pick(['come to me', 'come here'])],
      setup: async s => { await s.arena(); const at = await build(s, r); await s.put(s.P, s.at(-10, 0, r.int(-6, 6))); await s.put(s.W, at); for (const [i, n] of kit) await s.give(s.W, i, n); died = await s.score(s.W, 'tdeath') },
      check: Object.assign(async s => {
        if (await s.score(s.W, 'tdeath') > died) return `died (it had ${kit.map(k => k[0]).join('+') || 'nothing'})`
        const n = await near(5)(s); return n && `${n} (it had ${kit.map(k => k[0]).join('+') || 'nothing'})`
      }, { stays: true })
    }
  }
})
const PLACES = {
  // a cellar somebody built, no stairs: nothing of it may be dug. Up with blocks; it has none: it says so and gets some
  cellar: hard(4, async (s, r) => {
    const d = r.int(3, 6); await s.fill(s.at(5, -d - 3, -3), s.at(11, -d - 1, 3), 'dirt'); await s.fill(s.at(5, -d, -3), s.at(11, -1, 3), 'oak_planks'); await s.fill(s.at(6, -d, -2), s.at(10, -1, 2), 'air')
    const [a, b] = [s.at(5, -d, -3), s.at(11, -1, 3)]; const ref = [a[0], Math.min(300, a[1] + 100), a[2]]
    await s.sure(`clone ${a.join(' ')} ${b.join(' ')} ${ref.join(' ')}`); s.kept = `${ref.join(' ')} ${ref[0] + 6} ${ref[1] + d - 1} ${ref[2] + 6} ${a.join(' ')} masked` // everything that was built is still there
    return s.at(8, -d, 0)
  }, { blocks: true }),
  // walls too hard to dig, earth below: digs its blocks there and builds up
  hardPit: hard(4, async (s, r) => { const d = r.int(3, 6); await s.fill(s.at(4, -d - 3, -4), s.at(12, -1, 4), 'obsidian'); await s.fill(s.at(6, -d - 2, -2), s.at(10, -d - 1, 2), 'dirt'); await s.fill(s.at(6, -d, -2), s.at(10, -1, 2), 'air'); return s.at(8, -d, 0) }),
  // a shaft of one block, straight down
  shaft: hard(3, async (s, r) => { const d = r.int(4, 10); await s.fill(s.at(8, -d, 0), s.at(8, -1, 0), 'air'); return s.at(8, -d, 0) }),
  // a wide hole with walls too high to jump
  pit: hard(3, async (s, r) => { const d = r.int(3, 9); const w = r.int(1, 2); await s.fill(s.at(8 - w, -d, -w), s.at(8 + w, -1, w), 'air'); return s.at(8, -d, 0) }),
  // a closed cave
  cave: hard(3, async (s, r) => { const d = r.int(6, 11); await s.fill(s.at(5, -d, -3), s.at(11, -d + 2, 3), 'air'); return s.at(8, -d, r.int(-2, 2)) }),
  // at the bottom of deep water; the bank is one or two blocks above it
  deepWater: hard(3, async (s, r) => { const d = r.int(4, 9); const low = r.int(1, 2); await s.fill(s.at(5, -d, -3), s.at(12, -1, 4), 'air'); await s.fill(s.at(5, -d, -3), s.at(12, -low, 4), 'water'); return s.at(8, -d, 0) }),
  // a cave full of water; the way up is at its other end
  floodedCave: hard(4, async (s, r) => { const d = r.int(4, 7); const l = r.int(4, 7); await s.fill(s.at(5, -d, 0), s.at(5 + l, -d + 1, 1), 'water'); await s.fill(s.at(5 + l, -d, 0), s.at(6 + l, -1, 1), 'water'); return s.at(5, -d, 0) }),
  // on top of a steep rock
  rock: hard(3, async (s, r) => { const h = r.int(6, 13); const w = r.int(2, 3); await s.fill(s.at(8 - w, 0, -w), s.at(8 + w, h - 1, w), r.pick(['stone', 'dirt'])); return s.at(8, h, 0) }),
  // at the edge of a high plateau; the only gentle way down is on its far side
  cliff: hard(3, async (s, r) => {
    const h = r.int(5, 8); await s.fill(s.at(3, 0, -8), s.at(9, h - 1, 8), 'stone')
    for (let i = 0; i < h; i++) await s.fill(s.at(10 + i, 0, 6), s.at(10 + i, h - 1 - i, 8), 'stone')
    return s.at(3, h, -5)
  }),
  // an overhang over deep water: up is not the way to the air
  underLedge: hard(4, async (s, r) => { const d = r.int(4, 6); await s.fill(s.at(4, -d, -3), s.at(13, -1, 3), 'water'); await s.fill(s.at(4, -2, -3), s.at(9, -1, 3), 'stone'); return s.at(5, -d, 0) })
}

// Dig or walk? Walls between the two, open only at one end, in a yard with a border nobody gets over. One of the ways is clearly
// faster: it has to take that one. mat, thick: the walls; walls: how many (each costs a long way round); gap: how far the opening is
const choice = (fast, make) => ({
  level: 3, sec: 120, group: 'choice', make: r => {
    const { mat, thick, walls, gap, kit } = make(r); let box = null; let ref = null
    return {
      say: [r.pick(['come to me', 'come here'])],
      setup: async s => {
        await s.arena(); for (const [a, b] of [[[-16, -16], [16, -16]], [[-16, 16], [16, 16]], [[-16, -16], [-16, 16]], [[16, -16], [16, 16]]]) await s.fill(s.at(a[0], 0, a[1]), s.at(b[0], 5, b[1]), 'obsidian')
        for (let i = 0; i < walls; i++) {
          const x = -4 + i * (thick + 3); const side = i % 2 ? -1 : 1
          await s.fill(s.at(x, 0, -15), s.at(x + thick - 1, 4, 15), mat); await s.fill(s.at(x, 0, side * gap), s.at(x + thick - 1, 4, side * (gap - 1)), 'air')
        }
        box = [s.at(-15, 0, -15), s.at(15, 4, 15)]; ref = [box[0][0], Math.min(300, box[0][1] + 100), box[0][2]]
        await s.sure(`clone ${box[0].join(' ')} ${box[1].join(' ')} ${ref.join(' ')}`)
        await s.put(s.P, s.at(-10, 0, 0)); await s.put(s.W, s.at(13, 0, 0)); for (const i of kit) await s.give(s.W, i)
      },
      check: async s => {
        const n = await near(7)(s); if (n) return n
        const same = await s.passed(`execute if blocks ${ref.join(' ')} ${ref[0] + 30} ${ref[1] + 4} ${ref[2] + 30} ${box[0].join(' ')} masked`); const took = same ? 'walk' : 'dig'
        return took === fast ? null : `took the slow way: ${took} instead of ${fast} (${walls} walls of ${mat}, ${thick} thick, with ${kit[0] || 'nothing'})`
      }
    }
  }
})
const CHOICES = {
  digEarth: choice('dig', r => ({ mat: 'dirt', thick: 1, walls: r.int(2, 4), gap: 15, kit: r.pick([[], ['stone_shovel']]) })),
  digRock: choice('dig', r => ({ mat: 'stone', thick: 1, walls: r.int(2, 4), gap: 15, kit: ['iron_pickaxe'] })),
  walkRock: choice('walk', r => ({ mat: 'stone', thick: r.int(1, 2), walls: r.int(1, 3), gap: 15, kit: [] })), // by hand a stone takes 7.5 s
  walkEarth: choice('walk', r => ({ mat: 'dirt', thick: r.int(2, 4), walls: 1, gap: r.int(3, 5), kit: [] }))
}

// Without an order: where it looks, and what it does after a minute. The server says it, not the bot
const looks = async s => { // → degrees between where it looks and the face of the player
  const m = /\[(-?[\d.]+)f, (-?[\d.]+)f\]/.exec(await s.rc(`data get entity ${s.W} Rotation`)); const [a, b] = [await s.pos(s.W), await s.pos(s.P)]; const [dx, dy, dz] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
  const yaw = Math.atan2(-dx, dz) * 180 / Math.PI; const pitch = -Math.atan2(dy, Math.hypot(dx, dz)) * 180 / Math.PI
  return { yaw: Number(m[1]), off: Math.max(Math.abs(((Number(m[1]) - yaw) % 360 + 540) % 360 - 180), Math.abs(Number(m[2]) - pitch)) }
}
const IDLE = {
  idleFace: { level: 1, group: 'idle', sec: 60, make: r => ({ say: ['come here'], setup: s => s.arena(), check: Object.assign(async s => {
    await s.sleep(6500); const bad = []
    for (let i = 0; i < 6; i++) { const w = await s.pos(s.W); const a = r() * 2 * Math.PI; const d = r.int(3, 6); await s.rc(`tp ${s.P} ${w[0] + Math.cos(a) * d} ${w[1]} ${w[2] + Math.sin(a) * d}`); await s.sleep(1000); const { off } = await looks(s); if (off > 12) bad.push(Math.round(off)) }
    return bad.length ? `did not look at the face in ${bad.length} of 6 places (${bad.join(', ')} degrees off)` : null
  }, { stays: true }) }) },
  idleDance: { level: 1, group: 'idle', sec: 60, make: r => ({ say: ['come here'], setup: async s => { await s.arena(); await s.rc('scoreboard objectives add tsneak minecraft.custom:minecraft.sneak_time'); await s.rc(`scoreboard players add ${s.W} tsneak 0`) }, check: Object.assign(async s => {
    await s.sleep(6500); const y = (await s.pos(s.W))[1]; const t0 = Date.now(); const was = await s.score(s.W, 'tsneak'); let began = 0; let turned = 0; let yaw = null; let high = 0
    while (Date.now() - t0 < (began ? began + 6000 : 85000)) {
      await s.sleep(200); high = Math.max(high, (await s.pos(s.W))[1] - y); if (!began && await s.score(s.W, 'tsneak') > was) began = Date.now() - t0
      if (began) { const now = (await looks(s)).yaw; if (yaw !== null) turned += Math.abs(((now - yaw) % 360 + 540) % 360 - 180); yaw = now }
    }
    if (!began) return 'did not dance in 85 s'
    if (began < 50000) return `danced after only ${Math.round(began / 1000)} s`
    if (high > 0.1) return `jumped (${high.toFixed(2)} high)`
    if (turned < 60) return `hardly turned (${Math.round(turned)} degrees)`
    const w = await s.pos(s.W); await s.put(s.P, s.at(w[0] - s.o[0] > 0 ? -14 : 14, 0, 0)); await s.sleep(7000); const [a, b] = [await s.score(s.W, 'tsneak'), (await s.sleep(1500), await s.score(s.W, 'tsneak'))]
    return b > a ? 'still danced after the player had gone' : near(10)(s)
  }, { stays: true }) }) }
}

// The player sits down in a boat while the bot stands by, follows or works: it sits down too (after its work), gets out when
// they do, stays out of the water and alive. Their boat has room for two, or a chest in it: then it takes the one beside it
const boats = (say, work) => ({
  level: 3, group: 'boats', sec: 90, make: r => {
    const water = r() < 0.5; const beside = r() < 0.5; let died = 0
    const where = `(${water ? 'water' : 'land'}, ${beside ? 'the boat beside it' : 'the same boat'})`
    return {
      open: true, say,
      setup: async s => {
        await s.arena(); if (water) await s.pool(4, -3)
        await s.boat(6, 0, beside ? 'oak_chest_boat' : 'oak_boat'); if (beside) await s.boat(6, 2, 'oak_boat', false)
        died = await s.score(s.W, 'tdeath')
      },
      during: async s => { await s.sleep(work ? 1500 : 2500); await s.ride(true) },
      check: async s => {
        const told = why => `${why} ${where}`
        if (!await s.until(() => s.sits(s.W), work ? 60000 : 12000)) return told('did not sit down in a boat')
        if (!beside && !await s.riding(s.W)) return told('sat down in another boat')
        if (work) { // an order while it sits there: gets out, does it, comes back
          const n = await s.count(s.P, 'dirt'); if (n < 3) return told(`sat down before its work was done: ${n} of 3 dirt`)
        }
        await s.sleep(r.int(1000, 4000)); if (!await s.sits(s.W)) return told('got out while the player was still in')
        await s.ride(false)
        if (!await s.until(async () => !await s.sits(s.W), 6000)) return told('stayed behind in the boat')
        await s.put(s.P, s.at(-8, 0, 0)); await s.sleep(12000)
        if (await s.score(s.W, 'tdeath') > died) return told('died after it got out')
        if (await s.sits(s.W)) return told('sat down again without the player')
        if (await s.passed(`execute at ${s.W} if block ~ ~ ~ water`)) return told('still in the water 12 s after it got out')
        return null
      }
    }
  }
})

// Things a player throws down within 3 blocks of the bot, while it stands by or follows: in its inventory within 5 seconds
const closeBy = say => ({ level: 2, group: 'close', sec: 60, make: r => ({ open: true, say: [say], setup: s => s.arena(), check: async s => {
  await s.sleep(5000); const late = []
  for (let i = 0; i < 4; i++) {
    const had = await s.count(s.W, 'apple'); const [x, y, z] = await s.pos(s.W); const d = 1.5 + r() * 1.3; const [px, , pz] = await s.pos(s.P)
    let a = r() * 2 * Math.PI; for (let k = 0; k < 8 && Math.hypot(x + Math.cos(a) * d - px, z + Math.sin(a) * d - pz) < 2.5; k++) a += Math.PI / 4 // not at the feet of the player
    await s.rc(`summon item ${(x + Math.cos(a) * d).toFixed(2)} ${(y + 0.5).toFixed(2)} ${(z + Math.sin(a) * d).toFixed(2)} {Item:{id:"minecraft:apple",count:1},PickupDelay:40s}`)
    if (!await s.until(async () => await s.count(s.W, 'apple') > had, 5000)) late.push(i + 1)
    if (say === 'follow me') { await s.put(s.P, s.at(r.int(-10, 10), 0, r.int(-10, 10))); await s.sleep(3000) }
  }
  return late.length ? `did not pick up ${late.length} of 4 apples in 5 s (${late.join()})` : null
} }) })

// ---- houses of players. build(s) puts one up → { size: two corners, rooms: places inside, out: places outside, chest }. Everything has to
// be as before in the end, doors closed too. The last two are only for scoring
const door = (s, x, y, z, facing, kind = 'oak') => s.sure(`setblock ${s.at(x, y, z).join(' ')} ${kind}_door[facing=${facing},half=lower]`).then(() => s.sure(`setblock ${s.at(x, y + 1, z).join(' ')} ${kind}_door[facing=${facing},half=upper]`))
const put = (s, x, y, z, block) => s.sure(`setblock ${s.at(x, y, z).join(' ')} ${block}`)
const box = (s, a, b, block, more) => s.fill(s.at(...a), s.at(...b), block, more)
const HOUSES = {
  cottage: async s => { // two rooms, a door between them
    await box(s, [4, -1, -4], [12, 3, 4], 'oak_planks', 'hollow'); await box(s, [8, 0, -3], [8, 2, 3], 'oak_planks'); await door(s, 4, 0, 0, 'east'); await door(s, 8, 0, 2, 'east')
    await box(s, [6, 1, -4], [6, 1, -4], 'glass'); await put(s, 10, 0, 3, 'crafting_table'); await put(s, 5, 0, -3, 'bookshelf'); await put(s, 9, 0, -1, 'oak_fence')
    return { size: [[4, -1, -4], [12, 3, 4]], rooms: [[6, 0, 2], [10, 0, 0], [6, 0, -2]], out: [[-6, 0, 0], [14, 0, 6], [2, 0, -7]], chest: [11, 0, -3] }
  },
  floors: async s => { // stairs up to a second floor
    await box(s, [4, -1, -4], [13, 7, 4], 'spruce_planks', 'hollow'); await box(s, [5, 3, -3], [12, 3, 3], 'spruce_planks'); await door(s, 4, 0, -1, 'east', 'spruce')
    await box(s, [7, 3, 3], [9, 3, 3], 'air'); for (let i = 0; i < 4; i++) await put(s, 7 + i, i, 3, 'spruce_stairs[facing=east]')
    return { size: [[4, -1, -4], [13, 7, 4]], rooms: [[6, 0, -2], [12, 0, -3], [11, 4, -2], [6, 4, 0]], out: [[-6, 0, 3], [2, 0, 7]], chest: [6, 4, -3] }
  },
  tower: async s => { // three floors, a ladder
    await box(s, [4, -1, -3], [9, 11, 3], 'stone_bricks', 'hollow'); for (const y of [3, 7]) await box(s, [5, y, -2], [8, y, 2], 'oak_planks')
    await door(s, 4, 0, 0, 'east'); await box(s, [8, 0, 0], [8, 7, 0], 'ladder[facing=west]')
    return { size: [[4, -1, -3], [9, 11, 3]], rooms: [[6, 0, 1], [6, 4, -1], [6, 8, 1]], out: [[-5, 0, 0], [6, 0, 6]], chest: [5, 8, -2] }
  },
  cellar: async s => { // a trapdoor in the floor, a ladder down
    await box(s, [4, -1, -4], [11, 3, 4], 'oak_planks', 'hollow'); await box(s, [4, -6, -4], [11, -2, 4], 'cobblestone', 'hollow'); await door(s, 4, 0, 1, 'east')
    await box(s, [10, -5, 0], [10, -2, 0], 'ladder[facing=west]'); await put(s, 10, -1, 0, 'oak_trapdoor[facing=west,half=top]')
    return { size: [[4, -6, -4], [11, 3, 4]], rooms: [[6, 0, 2], [9, 0, -3], [6, -5, 2], [8, -5, -2]], out: [[-6, 0, 1], [6, 0, 7]], chest: [5, -5, -3] }
  },
  garden: async s => { // scoring: a fence with a gate around it, stairs along the wall
    for (const [a, b] of [[[2, 0, -8], [15, 0, -8]], [[2, 0, 8], [15, 0, 8]], [[2, 0, -8], [2, 0, 8]], [[15, 0, -8], [15, 0, 8]]]) await box(s, a, b, 'oak_fence')
    await put(s, 2, 0, -3, 'oak_fence_gate[facing=east]'); await box(s, [6, -1, -4], [13, 7, 5], 'stone_bricks', 'hollow'); await box(s, [7, 3, -3], [12, 3, 4], 'birch_planks'); await door(s, 6, 0, 2, 'east', 'birch')
    await box(s, [12, 3, -1], [12, 3, 1], 'air'); for (let i = 0; i < 4; i++) await put(s, 12, i, -1 + i, 'stone_brick_stairs[facing=south]')
    return { size: [[2, -1, -8], [15, 7, 8]], rooms: [[8, 0, 0], [8, 4, 2], [11, 4, -2]], out: [[-6, 0, 0], [4, 0, 5]], chest: [7, 4, -3] }
  },
  manor: async s => { // scoring: two doors one after the other, stairs, a ladder to the attic
    await box(s, [4, -1, -5], [14, 11, 5], 'dark_oak_planks', 'hollow'); for (const y of [3, 7]) await box(s, [5, y, -4], [13, y, 4], 'oak_planks'); await box(s, [7, 0, -4], [7, 2, 4], 'dark_oak_planks')
    await door(s, 4, 0, 0, 'east', 'dark_oak'); await door(s, 7, 0, 0, 'east', 'dark_oak'); await box(s, [9, 3, -4], [11, 3, -4], 'air'); for (let i = 0; i < 4; i++) await put(s, 9 + i, i, -4, 'oak_stairs[facing=east]')
    await box(s, [5, 4, 3], [5, 7, 3], 'ladder[facing=east]')
    return { size: [[4, -1, -5], [14, 11, 5]], rooms: [[5, 0, 3], [10, 0, 2], [9, 4, 1], [9, 8, 0]], out: [[-6, 0, 2], [8, 0, 8]], chest: [12, 8, 3] }
  }
}
const inHouse = what => ({ level: 3, group: 'houses', sec: 90, make: (r, seed) => {
  const names = Object.keys(HOUSES); const name = r.pick(seed >= OFFSET.score ? names.slice(-2) : names.slice(0, -2)); const n = r.int(2, 9); let h
  const say = what === 'come' ? r.pick(['come to me', 'come here']) : what === 'store' ? `put ${n} dirt in the chest` : `take ${n} bread from the chest`
  const inside = [...Array(3).keys()]; const mine = r.pick(inside); const theirs = r.pick(inside.filter(i => i !== mine)); const outside = what !== 'come' || r() < 0.4; const flip = r() < 0.5
  return {
    say: [say],
    setup: async s => {
      await s.arena(); h = await HOUSES[name](s); s.house = name
      await s.chest(h.chest[0], h.chest[2], what === 'fetch' ? { bread: n + 3 } : {}, h.chest[1]); await s.keep(...h.size) // the chest first: it belongs to the copy
      const [a, b] = [h.rooms[mine], outside ? r.pick(h.out) : h.rooms[theirs]]; const [w, p] = what === 'come' && flip ? [a, b] : [b, a]
      await s.put(s.P, s.at(...p)); await s.put(s.W, s.at(...w)); if (what === 'store') await s.give(s.W, 'dirt', n + 4)
    },
    check: Object.assign(async s => {
      const told = why => why && `${why} (${name}, from ${outside && !(what === 'come' && flip) ? 'outside' : 'inside'})`
      const bad = what === 'come' ? await near(4)(s) || await sameFloor(s) : what === 'store' ? (await s.inChest('dirt') >= n ? null : `${await s.inChest('dirt')} of ${n} dirt in the chest`) : await got(n, 'bread')(s) && await s.count(s.W, 'bread') < n ? 'nobody has the bread' : null
      await s.forgetChest(); return told(bad)
    }, { stays: what === 'come' })
  }
} })
const sameFloor = async s => { const [a, b] = [await s.pos(s.W), await s.pos(s.P)]; return Math.abs(a[1] - b[1]) > 1.5 ? `on another floor: ${a[1].toFixed(0)}, the player ${b[1].toFixed(0)}` : null }

// ---- giant trees, 2 x 2 logs thick. The player gets the wood, nothing of the trunk hangs in the air, no dangerous fall.
// mega_pine is only for scoring
const giant = n0 => ({ level: 4, group: 'giants', sec: 240, make: (r, seed) => {
  const n = n0 || r.int(10, 40); const kind = r.pick(seed >= OFFSET.score ? ['mega_spruce', 'mega_jungle_tree', 'mega_pine'] : ['mega_spruce', 'mega_jungle_tree']); const log = /jungle/.test(kind) ? 'jungle_log' : 'spruce_log'; const x = r.int(4, 7); const z0 = r.int(-6, -2); const zs = n > 40 ? [z0, z0 + 10] : [z0 + 3] // two of them for a stack: some are low
  const high = (s, block, more) => s.fill(s.at(-16, 28, -16), s.at(16, 55, 16), block, more)
  return {
    say: [`bring me ${n} wood`],
    setup: async s => {
      await s.arena(); await high(s, 'air')
      for (const who of [s.P, s.W]) await s.put(who, s.at(-14, 0, 14)); await new Promise(resolve => setTimeout(resolve, 700)) // what appears right beside them would count as built by a player
      for (const z of zs) {
        await s.fill(s.at(x - 1, -1, z - 1), s.at(x + 2, -1, z + 2), 'dirt')
        for (let i = 0; !/^Placed/.test(await s.rc(`place feature minecraft:${kind} ${s.at(x, 0, z).join(' ')}`)); i++) if (i > 60) throw new Error(`${kind} did not grow`)
      }
      await s.fill(s.at(-9, 0, -1), s.at(-7, 9, 1), 'air'); await new Promise(resolve => setTimeout(resolve, 1500)); await s.put(s.P, s.at(-8, 0, 0)); await s.put(s.W, s.at(0, 0, 0)); await s.give(s.W, 'stone_axe', 1)
    },
    check: async s => {
      const bad = await got(n, LOG)(s); let gap; let hangs = 0
      for (const z of zs) for (let y = gap = -1; y < 45; y++) { const m = /filled (\d+)/i.exec(await s.fill(s.at(x, y, z), s.at(x + 1, y, z + 1), 'air', `replace ${log}`)); if (y < 0) continue; if (!m) gap = gap < 0 ? y : gap; else if (gap >= 0) hangs += Number(m[1]) }
      await high(s, 'air')
      return bad ? `${bad} (${kind})` : hangs ? `${hangs} logs of the trunk hang above ${gap} (${kind})` : null
    }
  }
} })

// Creepers that come while it works, the player is in creative mode: they go for the bot. Not hurt, and the order gets done
const creeps = (n, where) => ({ level: 3, group: 'creepers', hostile: true, sec: 150, make: r => {
  const [say, item, many] = where === 'tunnel' ? ['stone', ['cobblestone', 'stone'], r.int(3, 6)] : r.pick([['dirt', ['dirt'], r.int(4, 10)], ['wood', LOG, 3]]); let hurt = 0; let died = 0
  return {
    say: [`bring me ${many} ${say}`], hostile: true,
    setup: async s => {
      await s.arena()
      if (where === 'tunnel') { for (const who of [s.P, s.W]) await s.put(who, s.at(-14, 0, 0)); await s.sleep(500); await s.fill(s.at(3, 0, -5), s.at(16, 6, 5), 'stone'); await s.fill(s.at(3, 0, 0), s.at(12, 1, 0), 'air'); await s.sleep(500); await s.put(s.P, s.at(0, 0, 0)); await s.put(s.W, s.at(11, 0, 0)); await s.give(s.W, 'stone_pickaxe') } else await s.trees(3)
      if (where === 'water') await s.pool(-2, -12)
      await s.rc(`gamemode creative ${s.P}`)
    },
    during: async s => {
      hurt = await s.score(s.W, 'thurt'); died = await s.score(s.W, 'tdeath'); await s.sleep(r.int(1000, 3000)); const [x, y, z] = (await s.pos(s.W)).map(Math.floor)
      for (let i = 0; i < n; i++) { const a = r() * 2 * Math.PI; const p = where === 'tunnel' ? s.at(3, 0, 0) : [x + Math.round(11 * Math.cos(a)), y + 1, z + Math.round(11 * Math.sin(a))]; await s.rc(`summon creeper ${p.join(' ')} {Tags:["${s.tag}","${s.tag}m"],PersistenceRequired:1b}`) }
    },
    check: all(got(many, ...[].concat(item)), async s => { const h = await s.score(s.W, 'thurt') - hurt; return await s.score(s.W, 'tdeath') > died ? 'it died' : h > 0 ? `the bot lost ${h / 10} health` : null })
  }
} })
// Babies between the grown ones: they are never hurt. Without grown ones it says that it finds none
const MEAT = { cow: 'beef', pig: 'porkchop', sheep: 'mutton', chicken: 'chicken' }
const count = async (s, tag) => Number((/count: (\d+)/i.exec(await s.rc(`execute if entity @e[tag=${tag}]`)) || [])[1] || 0)
const HEALTH = { cow: 10, pig: 10, sheep: 8, chicken: 4, rabbit: 3, mooshroom: 10 }
const young = only => ({ level: 2, group: 'young', sec: 90, make: r => { const animal = r.pick(Object.keys(MEAT)); return {
  say: [only ? `kill a ${animal}` : r.pick([`bring me 2 ${MEAT[animal]}`, `kill 2 ${animal}s`])], ...(only ? { ends: 'failed' } : {}),
  setup: async s => { await s.arena(); await s.give(s.W, 'stone_sword'); for (let i = 0; i < 4; i++) await s.rc(`summon ${animal} ${s.at(r.int(4, 9), 0, r.int(-3, 3)).join(' ')} {Tags:["${s.tag}","${s.tag}y"],Age:-24000,PersistenceRequired:1b}`); if (!only) for (let i = 0; i < 4; i++) await s.rc(`summon ${animal} ${s.at(r.int(4, 9), 0, r.int(-3, 3)).join(' ')} {Tags:["${s.tag}","${s.tag}m"],PersistenceRequired:1b}`) },
  check: async s => { const n = await count(s, `${s.tag}y`); if (n < 4) return `${4 - n} babies are dead`; const well = Number((/count: (\d+)/i.exec(await s.rc(`execute if entity @e[tag=${s.tag}y,nbt={Health:${HEALTH[animal]}f}]`)) || [])[1] || 0); if (well < 4) return `${4 - well} babies are hurt`; return only ? null : got(1, MEAT[animal])(s) }
} } })
// The right tool when it has it (its wear shows it), else the hand; stone without a pickaxe: it makes one
const USES = { wood: ['stone_axe', LOG], dirt: ['stone_shovel', ['dirt']], sand: ['stone_shovel', ['sand']], gravel: ['stone_shovel', ['gravel', 'flint']], stone: ['stone_pickaxe', ['cobblestone', 'stone']], coal: ['stone_pickaxe', ['coal']], leaves: ['shears', '#minecraft:leaves'], beef: ['stone_sword', ['beef']] }
const tools = has => ({ level: 2, group: 'tools', sec: 150, make: r => { const what = r.pick(Object.keys(USES).slice(0, has ? 8 : 5)); const [tool, items] = USES[what]; const n = what === 'beef' ? 1 : r.int(3, 7); return {
  say: [`bring me ${n} ${what}`],
  setup: async s => { await s.arena(); await s.put(s.P, s.at(-6, 0, 0)); await s.trees(3); if (what === 'coal') await s.fill(s.at(4, -1, -12), s.at(9, -1, -7), 'coal_ore'); if (what === 'beef') for (let i = 0; i < 3; i++) await s.rc(`summon cow ${s.at(8, 0, i * 3 - 3).join(' ')} {Tags:["${s.tag}","${s.tag}m"],PersistenceRequired:1b}`); if (/sand|gravel|stone/.test(what)) await s.fill(s.at(4, -2, -12), s.at(9, -1, -7), what); if (has) for (const [t] of Object.values(USES)) await s.give(s.W, t) },
  check: all(got(n, ...[].concat(items)), async s => { if (!has) return null; const used = /damage": (\d+)/.exec(await s.rc(`data get entity ${s.W} Inventory[{id:"minecraft:${tool}"}].components`)); return used && Number(used[1]) >= n - 1 ? null : `used the ${tool} ${used ? used[1] : 0} times for ${n} blocks` })
} } })

// Everyday situations nobody thinks of: the player walks off, the bag is full, a tool is almost broken, it is hungry, the player is up on a hill or down in a tunnel
const JUNK = ['andesite', 'diorite', 'granite', 'tuff', 'calcite', 'mud', 'clay_ball', 'flint', 'feather', 'string', 'bone', 'gunpowder', 'wheat_seeds', 'rotten_flesh', 'spider_eye', 'leather', 'paper', 'brick', 'snowball', 'sugar', 'kelp', 'cactus', 'bamboo', 'sugar_cane', 'pumpkin', 'melon_slice', 'cobbled_deepslate', 'netherrack', 'soul_sand', 'basalt', 'blackstone', 'moss_block', 'pointed_dripstone', 'ink_sac', 'red_sand', 'gravel', 'sand', 'glow_ink_sac']
const life = (level, make) => ({ level, group: 'life', sec: 200, make })
const LIFE = {
  walksOff: life(2, r => { const n = r.int(3, 7); const [say, item] = r.pick([['dirt', ['dirt']], ['wood', LOG]]); return { say: [`bring me ${n} ${say}`], setup: async s => { await s.wild(); await s.trees(3) }, during: async s => { await s.sleep(2500); await s.player('walk', { blocks: r.int(25, 40), dir: r.pick(['north', 'south', 'east', 'west']) }) }, check: got(n, ...[].concat(item)) } }),
  fullBag: life(2, r => { const n = r.int(2, 6); const [say, item] = r.pick([['dirt', ['dirt']], ['wood', LOG]]); return { say: [`bring me ${n} ${say}`], setup: async s => { await s.arena(); await s.put(s.P, s.at(-8, 0, 0)); await s.trees(3); for (const i of JUNK.slice(0, 36)) await s.give(s.W, i, 64) }, check: got(n, ...[].concat(item)) } }),
  wornTool: life(2, r => { const n = r.int(5, 9); return { say: [`bring me ${n} stone`], setup: async s => { await s.arena(); await s.put(s.P, s.at(-8, 0, 0)); await s.trees(3); await s.fill(s.at(5, 0, -4), s.at(8, 2, 4), 'stone'); await s.rc(`give ${s.W} stone_pickaxe[damage=${131 - r.int(1, 4)}]`) }, check: got(n, 'cobblestone', 'stone') } }),
  hungry: life(2, r => { const n = r.int(6, 12); return { say: [`bring me ${n} dirt`], setup: async s => { await s.wild(); await s.give(s.W, 'bread', 5); await s.rc(`effect give ${s.W} hunger 6 200 true`); await s.sleep(6500) }, check: all(got(n, 'dirt'), async s => await s.count(s.W, 'bread') < 5 ? null : 'it never ate') } }),
  onHill: life(3, r => { const h = r.int(4, 8); return { say: ['come here'], setup: async s => { await s.arena(); await s.put(s.W, s.at(12, 0, r.int(-6, 6))); await s.put(s.P, s.at(-14, 0, 14)); await s.sleep(400); for (let y = 0; y < h; y++) await s.fill(s.at(-10, y, -5), s.at(0, y, 5), 'dirt'); await s.sleep(300); await s.put(s.P, s.at(-5, h, 0)) }, check: near(6) } }),
  inTunnel: life(3, r => { const d = r.int(5, 9); return { say: ['come here'], setup: async s => { await s.arena(); await s.put(s.P, s.at(-14, 0, 14)); await s.put(s.W, s.at(14, 0, 14)); await s.sleep(400); await s.fill(s.at(-6, -d - 1, -1), s.at(12, -d + 1, 1), 'stone'); await s.fill(s.at(-5, -d, 0), s.at(11 - d, -d + 1, 0), 'air'); for (let i = 0; i <= d; i++) await s.fill(s.at(11 - i, -i, 0), s.at(11 - i, 2 - i, 0), 'air'); await s.sleep(300); await s.put(s.P, s.at(-4, -d, 0)) }, check: near(6) } }),
  stages: life(4, r => { const i = r.pick(['stone_pickaxe', 'stone_axe', 'furnace', 'stone_sword']); return { say: [`make me a ${i.replace('_', ' ')}`], setup: async s => { await s.wild(); await s.trees(4) }, check: got(1, i) } })
}

// Many blocks of one kind: digs six, picks them up, goes on. The player stands away from it, else they pick the drops up themselves. How many lay around uncollected at most is in the bot's log
const many = (block, item, kit, setup) => ({ level: 2, group: 'many', sec: 170, make: r => { const n = r.int(13, 20); return { say: [`bring me ${n} ${block}`], setup: async s => { await s.arena(); if (setup) await setup(s, r, n); await s.fill(s.at(-9, 0, -1), s.at(-7, 9, 1), 'air'); await s.put(s.P, s.at(-8, 0, 0)); // not inside a tree
 for (const i of kit) await s.give(s.W, i) }, check: got(n, ...[].concat(item)) } } })
const MANY = {
  manyDirt: many('dirt', 'dirt', []),
  manySand: many('sand', 'sand', ['stone_shovel'], s => s.fill(s.at(4, -3, -8), s.at(12, -1, 8), 'sand')),
  manyStone: many('stone', ['cobblestone', 'stone'], ['stone_pickaxe'], (s, r) => s.fill(s.at(5, 0, -5), s.at(9, 2, 5), 'stone')),
  manyWood: many('wood', LOG, ['stone_axe'], s => s.trees(6))
}

// out of a pool over its edge, from different depths and distances: a player is out in a few seconds
const overEdge = { level: 2, sec: 40, group: 'edge', make: r => ({ say: ['come here'], setup: async s => { await s.arena(); await s.pool(4, -3); await s.put(s.P, s.at(-6, 0, r.int(-4, 4))); await s.put(s.W, s.at(r.int(5, 11), -r.int(1, 3), r.int(-2, 4))) }, check: Object.assign(near(5), { stays: true }) }) }

// ---- mining (topic 12): natural land, no ore put there. far: also takes away what is within 34 blocks, so that it has to search.
// kit: what it carries; it may need wood for a pickaxe first
const ores = (ore, item, { far = false, kit = ['stone_pickaxe'], sec = 420, many = [3, 6] } = {}) => ({
  level: 4, sec, group: 'ores', make: r => {
    const n = r.int(...many)
    return {
      say: [r.pick([`bring me ${n} ${ore}`, `mine ${n} ${ore} for me`])], tool: false,
      setup: async s => {
        await s.wild(); if (!kit.length) await s.trees(3)
        if (far) {
          const [x, y, z] = s.o; const R = 34
          for (const kind of [`${ore}_ore`, `deepslate_${ore}_ore`]) for (let top = y + 24; top > Math.max(-64, y - 90); top -= 7) { const low = Math.max(-64, top - 6); await s.sure(`fill ${x - R} ${low} ${z - R} ${x + R - 1} ${top} ${z + R - 1} ${low < 0 ? 'deepslate' : 'stone'} replace minecraft:${kind}`) }
        }
        for (const i of kit) await s.give(s.W, i)
      },
      check: got(n, item)
    }
  }
})

// ---- food (topic 13): gathered around the player, cooked, handed over
const COOKED = ['cooked_beef', 'cooked_porkchop', 'cooked_mutton', 'cooked_chicken', 'cooked_rabbit']
const RAW = ['beef', 'porkchop', 'mutton', 'chicken', 'rabbit']
const alive = (s, more) => s.passed(`execute if entity @e[tag=${s.tag}m${more}]`)
const none = (...items) => async s => { for (const i of items) if (await s.count(s.P, i)) return `the player got raw ${i}`; return null }
const meal = (make, more = {}) => ({ level: 3, sec: 300, group: 'food', make: r => ({ tool: true, ...make(r) }), ...more })
const FOOD = {
  // animals spread over natural land, a baby among them: all grown ones, cooked
  foodWild: meal(r => { const kinds = [r.pick(['cow', 'pig']), r.pick(['sheep', 'chicken'])]; const n = r.int(1, 2); return {
    say: [r.pick(['bring me some food', 'gather some food', 'get me some food please'])],
    setup: async s => { await s.wild(); await s.trees(3); for (const k of kinds) await s.mobs(k, n, 30); await s.mobs(kinds[0], 1, 8, 'Age:-24000,'); for (const i of ['stone_sword', 'stone_pickaxe']) await s.give(s.W, i) },
    check: all(got(kinds.length * n, ...COOKED), none(...RAW), async s => { for (const k of kinds) if (await s.passed(`execute if entity @e[tag=${s.tag}m,type=${k},nbt={Age:0}]`)) return `a ${k} is still alive`; return await alive(s, '') ? null : 'the baby is dead' })
  } }),
  // no animal, but bushes and things lying around
  foodPlants: meal(r => ({ say: ['bring me some food'], setup: async s => { await s.arena(); for (let i = 0; i < 5; i++) { const p = s.at(r.int(-12, 12), 0, r.int(5, 12) * (i % 2 ? 1 : -1)); await s.sure(`setblock ${p.join(' ')} sweet_berry_bush[age=3]`) } for (const x of [-1, 1]) await s.rc(`summon item ${s.at(x * r.int(8, 12), 0, r.int(6, 11)).join(' ')} {Item:{id:"minecraft:bread",count:1},PickupDelay:40,Tags:["${s.tag}"]}`) }, check: all(got(5, 'sweet_berries'), got(2, 'bread')) })),
  // none at all: looks further, then says so
  foodNone: meal(() => ({ say: ['bring me some food'], ends: ['failed', 'done'], setup: async s => { await s.arena(); await s.rc(`execute positioned ${s.o.join(' ')} run kill @e[type=!player,type=!item,distance=..150]`) }, check: async s => s.ended === 'done' && !await s.carries(s.P) ? 'it said Done and brought nothing' : null })), // done: a melon grew around the corner
  cookFurnace: meal(r => { const n = r.int(2, 9); return { say: [r.pick(['cook the meat', 'cook this and bring to me', 'cook the beef'])], setup: async s => { await s.arena(); await s.sure(`setblock ${s.at(8, 0, 6).join(' ')} furnace`); await s.give(s.W, 'coal', 2); await s.give(s.W, 'beef', n) }, check: all(got(n, 'cooked_beef'), none('beef')) } }),
  // somebody's furnace is at work: hands off
  cookTaken: meal(r => { const n = r.int(2, 4); return { say: ['cook the meat'], setup: async s => { await s.arena(); await s.trees(3); await s.sure(`setblock ${s.at(8, 0, 6).join(' ')} furnace{Items:[{Slot:0b,id:"minecraft:raw_iron",count:9}]}`); await s.give(s.W, 'coal', 2); await s.give(s.W, 'stone_pickaxe'); await s.give(s.W, 'porkchop', n) }, check: all(got(n, 'cooked_porkchop'), async s => await s.passed(`execute if data block ${s.at(8, 0, 6).join(' ')} Items[{id:"minecraft:raw_iron",count:9}]`) ? null : 'touched the furnace of somebody') } }),
  // neither fuel nor furnace, in one case not even a pickaxe
  cookNothing: meal(r => { const n = r.int(2, 8); const pick = r() < 0.5; return { say: ['cook the meat'], setup: async s => { await s.wild(); await s.trees(3); if (pick) await s.give(s.W, 'stone_pickaxe'); await s.give(s.W, 'mutton', n) }, check: all(got(n, 'cooked_mutton'), none('mutton')) } }),
  steak: meal(r => { const n = r.int(2, 4); return { say: [r.pick([`bring me ${n} cooked beef`, `get me ${n} steaks`])], setup: async s => { await s.wild(); await s.trees(3); await s.mobs('cow', 4, 20); await s.give(s.W, 'stone_sword'); await s.give(s.W, 'stone_pickaxe') }, check: all(got(n, 'cooked_beef'), none('beef')) } }),
  // the only cow stands in a pen: asks. No: it lives; yes: cooked
  foodPen: meal(r => { const yes = r() < 0.5; return {
    say: ['bring me some meat'], answer: { theirs: yes ? 'yes' : 'no' }, ...(yes ? {} : { ends: 'failed' }),
    setup: async s => { await s.arena(); await s.rc(`execute positioned ${s.o.join(' ')} run kill @e[type=!player,type=!item,distance=..150]`); await s.fill(s.at(6, 0, 4), s.at(12, 0, 10), 'oak_fence'); await s.fill(s.at(7, 0, 5), s.at(11, 0, 9), 'air'); await s.sure(`setblock ${s.at(9, 0, 4).join(' ')} oak_fence_gate[facing=north]`); await s.rc(`summon cow ${s.at(9, 0, 7).join(' ')} {Tags:["${s.tag}","${s.tag}m"],PersistenceRequired:1b}`); await s.give(s.W, 'coal', 2); await s.give(s.W, 'furnace'); await s.give(s.W, 'stone_pickaxe') },
    check: yes ? got(1, 'cooked_beef') : async s => await alive(s, '') ? null : 'killed the cow of somebody'
  } })
}

// ---- sleeping (topic 14). The time is the same for the whole server: scenes of the night wait until none of the day is on, and the other way round.
// Only while they wait or run; without them it is always day
const clock = { mode: null, n: 0 }
async function holds (s, mode) {
  while (clock.n && (clock.mode !== mode || mode === 'morning')) await s.sleep(500)
  clock.n++; if (clock.mode !== mode) { clock.mode = mode; await s.rc(`time set ${mode === 'day' ? 'day' : 'midnight'}`) }
  for (const g of ['players_sleeping_percentage', 'playersSleepingPercentage']) await s.rc(`gamerule ${g} 101`) // the night goes on
  await s.sleep(1500)
}
const lets = async s => { if (--clock.n <= 0) { clock.n = 0; clock.mode = null; await s.rc('time set day') } }
const FACES = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] }
async function putBed (s, r, dx, dz, taken) {
  const face = r.pick(Object.keys(FACES)); const [x, z] = FACES[face]; const how = `facing=${face},occupied=${taken}`
  await s.sure(`setblock ${s.at(dx, 0, dz).join(' ')} red_bed[part=foot,${how}] strict`); await s.sure(`setblock ${s.at(dx + x, 0, dz + z).join(' ')} red_bed[part=head,${how}] strict`)
  return [s.at(dx, 0, dz), s.at(dx + x, 0, dz + z)]
}
const lying = s => s.passed(`execute as ${s.W} if data entity @s sleeping_pos`)
const inBed = async s => {
  if (!await lying(s)) return 'it is not asleep'
  const p = await s.pos(s.W); return s.bed.some(b => Math.hypot(b[0] + 0.5 - p[0], b[2] + 0.5 - p[2]) < 1) ? null : `it sleeps in another bed, at ${p.map(Math.round)}`
}
const nap = (mode, make) => ({ level: 2, sec: 120, group: 'sleep', make: r => { const k = make(r); return { say: [r.pick(['sleep', 'go to sleep', 'go to bed'])], ...k, setup: async s => { await s.arena(); await k.setup(s); await holds(s, mode); s.held = true }, last: async s => { if (s.held) await lets(s) } } } })
const SLEEP = {
  sleepOne: nap('night', r => ({ setup: async s => { s.bed = await putBed(s, r, r.int(6, 14), r.int(-10, 10), false) }, check: inBed })),
  // the nearest is taken, another one is empty, a third is further away (the bot stands up to 3 blocks beside the middle)
  sleepTaken: nap('night', r => ({ setup: async s => { const side = r.pick([-1, 1]); await putBed(s, r, 4 * side, 3, true); s.bed = await putBed(s, r, 9 * side, r.int(-2, 2), false); await putBed(s, r, -14 * side, 13, false) }, check: inBed })),
  sleepHouse: nap('night', r => ({
    setup: async s => {
      const [a, b] = [[7, 0, -3], [13, 4, 3]]; await s.fill(s.at(...a), s.at(...b), 'oak_planks'); await s.fill(s.at(8, 0, -2), s.at(12, 3, 2), 'air')
      for (const [y, half] of [[0, 'lower'], [1, 'upper']]) await s.sure(`setblock ${s.at(7, y, 0).join(' ')} oak_door[facing=east,half=${half}] strict`)
      s.bed = await putBed(s, { pick: () => 'east' }, 11, r.pick([-2, 2]), false)
    },
    check: all(inBed, async s => Number((/filled (\d+)/i.exec(await s.fill(s.at(7, 0, -3), s.at(13, 4, 3), 'air', 'replace oak_planks')) || [])[1]) === 7 * 7 * 5 - 5 * 5 * 4 - 2 ? null : 'broke the house')
  })),
  // gets up for the next order
  sleepUp: nap('night', r => ({ say: ['go to sleep', 'come here'], setup: async s => { s.bed = await putBed(s, r, 12, r.int(-6, 6), false) }, check: all(async s => await lying(s) ? 'it is still in bed' : null, near(6)) })),
  sleepMorning: nap('morning', r => ({ setup: async s => { s.bed = await putBed(s, r, 8, 3, false) }, check: async s => { const bad = await inBed(s); if (bad) return bad; await s.rc('time set day'); await s.sleep(3000); return await lying(s) ? 'it did not get up in the morning' : null } })),
  sleepDay: nap('day', r => ({ ends: 'failed', setup: s => putBed(s, r, 8, 3, false), check: async s => await lying(s) ? 'asleep by day' : null })),
  sleepNone: nap('night', r => ({ ends: 'failed', setup: async s => { if (r() < 0.5) await putBed(s, r, 8, 3, true) }, check: async s => await lying(s) ? 'in a bed that is taken' : null }))
}

// ---- large quantities (topic 16): 2 to 20 stacks of one item on natural land. Level 5: takes many minutes, so loop.js never draws it.
// A job this long needs new tools on the way; nobody hands any over, and it may not ask for one (silent)
const ASKS_HELP = /\[said\] (I need .*|Can't find .*|I'm a little lost.*)/
const silent = async s => { const m = ASKS_HELP.exec(s.log || ''); return m && `it asked for help: "${m[1]}"` }
const bulk = (block, items, stacks, kits, perBlock, group = 'bulk') => ({
  level: 5, group: `${group}${stacks}`, sec: Math.round(400 + stacks * 64 * perBlock), make: r => { const kit = r.pick(kits); return {
    tool: false, say: [`bring me ${stacks} stack${stacks > 1 ? 's' : ''} of ${block}`], setup: async s => { await s.wild(); if (!kit.length) await s.trees(3); for (const i of kit) await s.give(s.W, i) },
    check: all(got(stacks * 64, ...items), silent)
  } }
})
const BULK = {}
for (const n of [2, 5, 10, 20]) {
  BULK[`stone${n}s`] = bulk('stone', ['cobblestone', 'stone', 'cobbled_deepslate'], n, [['iron_pickaxe'], ['stone_pickaxe'], []], 1.5)
  BULK[`wood${n}s`] = bulk('wood', [LOG], n, [['iron_axe'], ['stone_axe'], []], 4)
}
for (const n of [1, 3, 6]) {
  BULK[`coal${n}s`] = bulk('coal', ['coal'], n, [['iron_pickaxe'], ['stone_pickaxe'], []], 8, 'ore')
  BULK[`iron${n}s`] = bulk('iron', ['raw_iron', 'iron_ingot'], n, [['iron_pickaxe'], ['stone_pickaxe'], []], 12, 'ore')
}
// not a tree within 96 blocks, that is as far as the server sends the land: it has to walk and search for one
const woodSearch = { level: 5, group: 'search', sec: 600, make: r => { const n = r.int(3, 8); return { tool: false, say: [`bring me ${n} wood`], setup: async s => {
  await s.wild(); const [x, y, z] = s.o; const R = 96
  for (let a = -R; a < R; a += 32) for (let b = -R; b < R; b += 32) for (const low of [-32, 0, 32]) for (const what of ['#minecraft:logs', '#minecraft:leaves']) await s.sure(`fill ${x + a} ${y + low} ${z + b} ${x + a + 31} ${y + low + 31} ${z + b + 31} air replace ${what}`) // on the hills and in the valleys too
}, check: all(got(n, LOG), silent) } } }
// tools without a question (topic 15): nothing in the inventory, something that needs a pickaxe
const bare = (level, ore, item, sec, give = []) => ({ level, group: 'bare', sec, make: r => { const n = r.int(1, 3); return { tool: false, say: [`bring me ${n} ${ore}`], setup: async s => {
  await s.wild(); await s.trees(4); const g = await s.ground(r.int(8, 14) * r.pick([-1, 1]), r.int(-10, 10)); await s.fill([g[0], g[1] - 4, g[2]], [g[0] + 1, g[1] - 3, g[2] + 1], ore === 'stone' ? 'stone' : `${ore}_ore`)
  for (const i of give) await s.give(s.W, i)
}, check: all(got(n, ...[].concat(item)), silent) } } })
const BARE = { bareStone: bare(5, 'stone', ['cobblestone', 'stone'], 300), bareIron: bare(5, 'iron', 'raw_iron', 600), bareGold: bare(5, 'gold', 'raw_gold', 1200), bareDiamond: bare(5, 'diamond', 'diamond', 1200) }

// ---- other minerals (topic 17): nothing of it within 34 blocks, a stone pickaxe or nothing. All but lapis need an iron pickaxe first
const mineral = (ore, item, { group = 'minerals', many, before } = {}) => ({ level: 5, group, sec: 1800, make: r => { const o = ores(ore, item, { far: true, kit: r.pick([['stone_pickaxe'], []]), many }).make(r); return { ...o, setup: async s => { if (before) await before(s); await o.setup(s) }, check: all(o.check, silent) } } })
// emeralds: single blocks, only in mountains
const mountains = async s => { const m = /\((\d+) blocks/.exec(await s.rc(`execute positioned ${s.o.join(' ')} run locate biome #minecraft:is_mountain`)); if (!m || m[1] > 500) throw new Error('no mountains within 500 blocks of this place') }
const MINERALS = { diamondFar: mineral('diamond', 'diamond'), goldFar: mineral('gold', 'raw_gold'), redstoneFar: mineral('redstone', 'redstone'), lapisFar: mineral('lapis', 'lapis_lazuli'), emeraldFar: mineral('emerald', 'emerald', { group: 'emeralds', many: [1, 3], before: mountains }) }

// ---- @arm (topic 18): iron armor on, the shield in the off hand, the tools with it; with nothing, or with half of it already
const KIT = ['iron_pickaxe', 'shield', 'iron_chestplate', 'iron_leggings', 'iron_helmet', 'iron_boots', 'iron_sword', 'iron_axe', 'iron_shovel', 'iron_hoe']
const armed = async s => {
  for (const [slot, item] of [['armor.head', 'iron_helmet'], ['armor.chest', 'iron_chestplate'], ['armor.legs', 'iron_leggings'], ['armor.feet', 'iron_boots'], ['weapon.offhand', 'shield']]) if (!await s.passed(`execute if items entity ${s.W} ${slot} minecraft:${item}`)) return `${item} is not on`
  for (const item of KIT) { const n = await s.count(s.W, item); if (n !== 1) return `it has ${n} ${item}` }
  return null
}
const arm = half => ({ level: 5, group: 'arm', sec: 1500, make: r => { const has = half ? KIT.filter(() => r() < 0.5) : []; return { tool: false, say: ['arm yourself'], setup: async s => { await s.wild(); await s.trees(4); for (const i of has) await s.give(s.W, i) }, check: all(armed, silent) } } })
const ARM = { armNothing: arm(false), armHalf: arm(true), coal7s: bulk('coal', ['coal'], 7, [['stone_pickaxe'], []], 10, 'armed') } // coal7s: over 6 stacks, arms itself first

// ---- water between player and bot: swims when the way round takes longer, stays dry when it is about as quick
const across = (say, build, { dry = false, within = 5, ...more } = {}) => ({ level: 3, group: 'swim', sec: 90, make: r => ({
  say: say ? [say] : [], ...(say === 'come here' ? {} : { open: true }),
  setup: async s => {
    await s.arena(); await build(s, r); await s.put(s.P, s.at(-8, 0, 0)); await s.put(s.W, s.at(12, 0, 0))
    for (const o of ['walk_on_water_one_cm', 'walk_under_water_one_cm', 'swim_one_cm']) { await s.rc(`scoreboard objectives add t${o} minecraft.custom:minecraft.${o}`); await s.rc(`scoreboard players set ${s.W} t${o} 0`) }
  },
  check: Object.assign(async s => {
    let bad = await near(within)(s); for (const end = Date.now() + (say === 'come here' ? 0 : 40000); bad && Date.now() < end; bad = await near(within)(s)) await s.sleep(1000)
    let wet = 0; for (const o of ['walk_on_water_one_cm', 'walk_under_water_one_cm', 'swim_one_cm']) wet += (await s.score(s.W, `t${o}`) || 0) / 100
    return bad || (dry && wet > 0.5 ? `${wet.toFixed(1)} blocks through the water, the way round was as short` : null)
  }, { stays: true })
}), ...more })
const side = r => r.pick([-1, 1])
const SWIM = {
  swimFar: across('come here', (s, r) => s.channel('water', side(r) * r.int(24, 34), { x: 0, wide: r.int(3, 5) })),
  swimWide: across('come here', (s, r) => s.channel('water', null, { x: -4, wide: r.int(8, 12) })),
  swimNear: across('come here', (s, r) => s.channel('water', r.int(-2, 1), { x: 0, wide: r.int(3, 6) }), { dry: true }),
  swimGorge: across('come here', (s, r) => s.channel('water', null, { x: 0, wide: r.int(3, 5), low: r.int(2, 5) })),
  swimFollow: across('follow me', (s, r) => s.channel('water', null, { x: 0, wide: r.int(3, 6), low: r.int(2, 8) }), { within: 10 }),
  swimIdle: across(null, (s, r) => s.channel('water', null, { x: 0, wide: r.int(3, 6), low: r.int(2, 8) }), { within: 10 })
}

// it swims in a pool or river, the bank is so many blocks above the water: gets out by itself, steps or not
const bank = (lows, wall) => ({ level: 3, group: 'swim', sec: 90, make: r => { const low = r.pick(lows); return {
  say: ['come here'], setup: async s => {
    await s.arena(); await s.channel('water', null, { x: 0, wide: r.int(4, 6), low }); if (wall !== 'dirt') for (const x of [-1, -2]) await s.fill(s.at(x, -4 - low, -16), s.at(x, -1, 16), wall)
    if (r() < 0.5) await s.give(s.W, 'stone_pickaxe'); await s.put(s.P, s.at(-8, 0, 0)); await s.put(s.W, s.at(2, -2 - low, r.int(-6, 6)))
  }, check: near(5) } } })
Object.assign(SWIM, { bankLow: bank([0, 1], 'dirt'), bankHigh: bank([2, 3, 5], 'dirt'), bankStone: bank([1, 2, 4], 'stone') })

const KINDS = {
  ...SWIM,
  ...BULK, ...BARE, ...MINERALS, ...ARM, woodSearch,
  ...FOOD,
  ...SLEEP,
  mineIron: ores('iron', 'raw_iron'), mineCoal: ores('coal', 'coal'),
  ironFar: ores('iron', 'raw_iron', { far: true, sec: 600 }), coalFar: ores('coal', 'coal', { far: true, sec: 600 }),
  ironNoTool: ores('iron', 'raw_iron', { kit: [], sec: 600 }),
  ...PLACES,
  overEdge,
  ...MANY,
  creeperLand: creeps(1), creeperMany: creeps(3), creeperWater: creeps(1, 'water'), creeperTunnel: creeps(1, 'tunnel'),
  houseCome: inHouse('come'), houseStore: inHouse('store'), houseFetch: inHouse('fetch'),
  giant64: giant(64), giantFew: giant(),
  babies: young(), onlyBabies: young(true), toolRight: tools(true), toolNone: tools(false),
  closeIdle: closeBy('come here'), closeFollow: closeBy('follow me'),
  ...IDLE,
  ...CHOICES,
  ...LIFE,
  // ================================================================ level 1: the most common orders
  come: { level: 1, make: r => { const d = r.int(12, 28); return { say: [r.pick(['come here', 'come to me please', 'can you come here?'])], setup: async s => { await s.wild(); await s.put(s.W, await s.ground(d * (r() < 0.5 ? -1 : 1), r.int(-8, 8))) }, check: near(5) } } },
  give: { level: 1, make: r => { const n = r.int(1, 12); const i = r.pick(['bread', 'torch', 'arrow', 'cobblestone']); return { say: [`give me ${n} ${i}`], setup: async s => { await s.wild(); await s.give(s.W, i, n + r.int(0, 9)) }, check: got(n, i) } } },
  wood: { level: 1, make: r => { const n = r.int(2, 8); return { say: [r.pick([`bring me ${n} wood`, `get me ${n} logs`, `gather ${n} wood`, `i need ${n} logs`])], setup: async s => { await s.wild(); await s.trees(3) }, check: got(n, LOG) } } },
  dirt: { level: 1, make: r => { const n = r.int(3, 12); return { say: [`bring me ${n} dirt`], setup: s => s.wild(), check: got(n, 'dirt') } } },
  follow: { // keeps about 7 blocks away; one that does not follow ends up 20 or more away
    level: 1,
    make: r => ({ say: ['follow me'], open: true, setup: s => s.wild(), during: async s => { await s.sleep(2500); await s.player('walk', { blocks: r.int(24, 32), dir: r.pick(['north', 'south', 'east', 'west']) }); await s.sleep(5000) }, check: near(11) })
  },
  stop: { level: 1, make: r => ({ say: ['bring me 40 dirt'], ends: 'cancelled', setup: s => s.wild(), during: async s => { await s.sleep(r.int(2500, 6000)); await s.chat('!stop') }, check: async s => { const a = await s.pos(s.W); await s.sleep(2500); const b = await s.pos(s.W); return Math.hypot(a[0] - b[0], a[2] - b[2]) < 0.6 ? null : 'still moves after stop' } }) },

  // ================================================================ level 2: one job with something to find or make
  planks: { level: 2, make: r => { const n = r.int(4, 14); return { say: [`bring me ${n} planks`], setup: async s => { await s.wild(); await s.trees(3) }, check: got(n, '#minecraft:planks') } } },
  stone: { level: 2, make: r => { const n = r.int(3, 16); return { say: [r.pick([`bring me ${n} stone`, `get me ${n} cobblestone`])], setup: async s => { await s.wild(); await s.give(s.W, 'stone_pickaxe') }, check: got(n, 'cobblestone', 'cobbled_deepslate', 'stone') } } },
  hunt: { level: 2, make: r => { const [mob, meat] = r.pick([['cow', 'beef'], ['pig', 'porkchop'], ['sheep', 'mutton'], ['chicken', 'chicken']]); const n = r.int(1, 3); return { say: [r.pick([`kill ${n} ${mob}${n > 1 && mob !== 'sheep' ? 's' : ''}`, `bring me ${n} raw ${meat}`])], setup: async s => { await s.wild(); await s.mobs(mob, n + 2, 14); if (r() < 0.5) await s.give(s.W, 'stone_sword') }, check: got(n, meat) } } },
  fight: { level: 2, make: r => { const mob = r.pick(['zombie', 'spider', 'husk']); return { say: [`kill the ${mob}`], hostile: true, setup: async s => { await s.arena(); await s.give(s.W, 'iron_sword'); await s.mobs(mob, 1, 9, 'NoAI:1b,') }, during: s => s.wake(), check: s => s.dead() } } },
  store: { level: 2, make: r => { const n = r.int(4, 30); return { say: [`put ${n} dirt in the chest`], setup: async s => { await s.arena(); await s.give(s.W, 'dirt', n + 5); await s.chest(5, 3) }, check: async s => { const c = await s.inChest('dirt'); return c === n ? null : `chest has ${c} of ${n}` } } } },
  fetch: { level: 2, make: r => { const n = r.int(2, 9); const i = r.pick(['iron_ingot', 'bread', 'coal']); return { say: [`take ${n} ${i.replace('_', ' ')} from the chest`], setup: async s => { await s.arena(); await s.chest(5, 3, { [i]: 20, stick: 5 }) }, check: got(n, i) } } },
  craft: { level: 2, make: r => { const [i, n] = r.pick([['stick', 8], ['torch', 4], ['crafting_table', 1], ['ladder', 3], ['bucket', 1]]); return { say: [`craft ${n} ${i.replace('_', ' ')}${n > 1 && i !== 'torch' ? 's' : n > 1 ? 'es' : ''}`], setup: async s => { await s.arena(); await s.give(s.W, 'oak_planks', 12); if (i === 'torch') await s.give(s.W, 'coal', 2); if (i === 'ladder') await s.give(s.W, 'stick', 7); if (i === 'bucket') await s.give(s.W, 'iron_ingot', 3) }, check: got(n, i) } } },
  collect: { level: 2, make: r => { const n = r.int(3, 9); return { say: ['collect the items lying around'], setup: async s => { await s.arena(); await s.drops('carrot', n) }, check: got(n, 'carrot') } } },

  // ================================================================ level 3: something is in the way, or several things at once
  two: { level: 3, make: r => { const [a, b] = [r.int(2, 5), r.int(3, 6)]; return { say: [`bring me ${a} wood`, `bring me ${b} dirt`], setup: async s => { await s.wild(); await s.trees(3) }, check: all(got(a, LOG), got(b, 'dirt')) } } },
  both: { level: 3, make: r => { const [a, b] = [r.int(2, 5), r.int(3, 6)]; return { say: [`bring me ${a} wood and ${b} stone`], setup: async s => { await s.wild(); await s.trees(3); await s.give(s.W, 'iron_pickaxe') }, check: all(got(a, LOG), got(b, 'cobblestone', 'cobbled_deepslate', 'stone')) } } },
  far: { level: 3, make: r => { const n = r.int(3, 6); return { say: [`bring me ${n} wood`], setup: async s => { await s.wild(); const g = await s.ground(r.int(40, 55), r.int(-10, 10)); await s.put(s.W, g); await s.trees(3, g) }, check: got(n, LOG) } } },
  hut: { level: 3, make: r => { const n = r.int(4, 10); return { say: [r.pick([`bring me ${n} planks`, `bring me ${n} wood`])], setup: async s => { await s.arena(); await s.hut(6, 4); await s.trees(3) }, check: s => got(n, s.text.includes('planks') ? '#minecraft:planks' : LOG)(s) } } },
  river: { level: 3, make: r => ({ say: ['come here'], setup: async s => { await s.arena(); await s.channel(r.pick(['water', 'water', 'lava']), r.int(-9, 9)); await s.put(s.W, s.at(12, 0, 0)) }, check: near(5) }) },
  broad: { level: 3, make: () => ({ say: ['come here'], setup: async s => { await s.arena(); await s.channel('water', null); await s.put(s.W, s.at(12, 0, 0)) }, check: near(5) }) },
  coal: { level: 3, make: r => { const n = r.int(2, 5); return { say: [`bring me ${n} coal`], setup: async s => { await s.arena(); await s.vein('coal_ore', n + 2, -r.int(4, 7)); await s.give(s.W, 'stone_pickaxe') }, check: got(n, 'coal') } } },
  iron: { level: 3, make: r => { const n = r.int(1, 4); return { say: [`mine ${n} iron for me`], tool: true, setup: async s => { await s.arena(); await s.vein('iron_ore', n + 2, -r.int(4, 7)); await s.give(s.W, 'wooden_pickaxe') }, check: got(n, 'raw_iron') } } },
  tool: { level: 3, make: r => { const n = r.int(3, 6); return { say: [`bring me ${n} stone`], tool: true, setup: s => s.arena(), check: got(n, 'cobblestone', 'stone') } } },
  tall: { level: 3, make: r => { const n = r.int(9, 14); return { say: [`bring me ${n} wood`], setup: async s => { await s.arena(); await s.trunk(8, -6, n + 2); await s.give(s.W, 'dirt', 24) }, check: all(got(n, LOG), async s => { const c = await s.above('dirt'); return c ? `${c} step blocks left standing` : null }) } } },
  scratch: { level: 3, make: r => { const i = r.pick(['wooden_pickaxe', 'wooden_axe', 'chest', 'bowl']); return { say: [`make me a ${i.replace('_', ' ')}`], setup: async s => { await s.wild(); await s.trees(4) }, check: got(1, i) } } },
  cancel: { level: 3, make: r => ({ say: ['bring me 40 dirt', 'bring me 2 dirt'], setup: s => s.wild(), during: async s => { await s.sleep(5000); await s.chat(`@cancel ${s.ids[0]}`) }, cancels: 0, check: async s => { const c = await s.count(s.P, 'dirt'); return c >= 2 && c < 12 ? null : `player has ${c}, not about 2` } }) },
  boatIdle: boats([]),
  boatFollow: boats(['follow me']),
  boatOrder: boats(['bring me 3 dirt'], true),
  boat: {
    level: 3,
    make: () => ({
      open: true, say: [], setup: async s => { await s.arena(); await s.pool(4, -3); await s.boat(6, 0) },
      during: async s => { await s.sleep(1000); await s.ride(true) },
      check: async s => { if (!await s.until(() => s.riding(s.W), 12000)) return 'did not get into the boat'; await s.sleep(1500); await s.ride(false); return await s.until(async () => !await s.riding(s.W), 6000) ? null : 'did not leave the boat' }
    })
  },
  pond: { level: 3, make: r => { const n = r.int(2, 5); return { say: [`bring me ${n} wood`], setup: async s => { await s.arena(); await s.trees(3) }, during: async s => { await s.sleep(r.int(2500, 5000)); await s.pondUnder(s.W) }, check: got(n, LOG) } } },
  // a creeper comes while it works (the player is in creative mode: it goes for the bot). It must not be hurt, and still do its job
  creeper: {
    level: 3, hostile: true, sec: 150,
    make: r => {
      const [say, item, n] = r.pick([['dirt', 'dirt', 6], ['dirt', 'dirt', 10], ['wood', LOG, 3]]); let hurt = 0
      return {
        say: [`bring me ${n} ${say}`], hostile: true, setup: async s => { await s.wild(); await s.trees(3); await s.give(s.W, 'stone_sword'); await s.rc(`gamemode creative ${s.P}`) },
        during: async s => { hurt = await s.score(s.W, 'thurt'); await s.sleep(r.int(1000, 3000)); const [x, , z] = (await s.pos(s.W)).map(Math.floor); const p = await s.surface(x + 11, z + r.int(-3, 3)); await s.rc(`summon creeper ${p.join(' ')} {Tags:["${s.tag}","${s.tag}m"],PersistenceRequired:1b}`) },
        check: all(got(n, item), async s => { const h = await s.score(s.W, 'thurt') - hurt; return h > 0 ? `the bot lost ${h / 10} health` : null })
      }
    }
  },
  // one that stands still on the way: around it
  creeperStill: { level: 3, hostile: true, make: () => ({ say: ['come here'], hostile: true, setup: async s => { await s.arena(); await s.put(s.P, s.at(-15, 0, 0)); await s.put(s.W, s.at(15, 0, 0)); await s.mobs('creeper', 1, 0, 'NoAI:1b,') }, check: all(near(5), async s => await s.dead() ? null : 'the creeper is gone') }) },
  // two baby cows next to it, a grown one further away
  baby: { level: 2, make: r => ({ say: [r.pick(['bring me 1 raw beef', 'kill a cow'])], setup: async s => { await s.arena(); await s.mobs('cow', 2, 6, 'Age:-24000,'); await s.mobs('cow', 1, 14); await s.give(s.W, 'stone_sword') }, check: all(got(1, 'beef'), async s => { const m = /Count: (\d+)|count: (\d+)/i.exec(await s.rc(`execute if entity @e[tag=${s.tag}m]`)); return m && Number(m[1] || m[2]) === 2 ? null : 'a baby is dead' }) }) },
  fish: { level: 3, make: () => ({ say: ['kill 1 salmon'], setup: async s => { await s.arena(); await s.pool(5, -3); await s.mobs('salmon', 3, null) }, check: got(1, 'salmon') }) },

  // ================================================================ level 4: long and hard
  stacks: { level: 4, sec: 420, make: () => ({ say: ['bring me a stack of wood'], setup: async s => { await s.wild(); await s.trees(9); await s.give(s.W, 'iron_axe') }, check: got(64, LOG) }) },
  house: { level: 4, sec: 240, make: () => ({ say: ['build me a house'], plan: [{ cmd: 'house', args: {} }], setup: async s => { await s.arena(); await s.give(s.W, 'cobblestone', 64); await s.give(s.W, 'cobblestone', 64); await s.give(s.W, 'oak_door') }, check: async s => { const c = await s.above('cobblestone'); return c >= 60 ? null : `${c} blocks of the house stand` } }) },
  five: { level: 4, sec: 300, make: () => ({ say: ['bring me 2 wood', 'bring me 2 dirt', 'give me 1 bread', 'bring me 1 wood', 'bring me 3 dirt'], setup: async s => { await s.wild(); await s.trees(3); await s.give(s.W, 'bread', 3) }, check: all(got(3, LOG), got(5, 'dirt'), got(1, 'bread')) }) },
  death: { level: 4, sec: 240, make: r => { const n = r.int(4, 8); return { say: [`bring me ${n} dirt`], diesOnce: true, setup: s => s.wild(), during: async s => { await s.sleep(3500); await s.kill(s.W) }, check: got(n, 'dirt') } } },
  night: { level: 4, hostile: true, sec: 240, make: r => { const n = r.int(3, 6); return { say: [`bring me ${n} wood`], hostile: true, setup: async s => { await s.wild(); await s.trees(3); await s.give(s.W, 'stone_sword'); await s.mobs('zombie', 2, 14); await s.mobs('skeleton', 1, 16) }, check: got(n, LOG) } } },
  plan: { level: 4, make: r => { const [a, b] = [r.int(2, 4), r.int(2, 4)]; return { say: ['we need some stuff for the camp fire place'], plan: [{ cmd: 'bring', args: { block: 'wood', count: a } }, { cmd: 'bring', args: { block: 'dirt', count: b } }], setup: async s => { await s.wild(); await s.trees(3) }, check: all(got(a, LOG), got(b, 'dirt')) } } }
}

// what a line of tests/test.md may ask for: "order | check"; an own scene where trees, animals and a pickaxe are there
const WORLD_CHECKS = { near: a => near(Number(a[0] || 5)), has: a => got(Number(a[0]), ...a.slice(1)), dead: () => s => s.dead() }
function fromTask (line) {
  const [say, what = 'near 6', gives = ''] = line.split('|').map(x => x.trim()); const [name, ...args] = what.split(/\s+/)
  if (!WORLD_CHECKS[name]) throw new Error(`tests/test.md: no check "${name}" (${Object.keys(WORLD_CHECKS).join(', ')})`)
  return { level: 0, make: () => ({ say: say.split(' ; '), setup: async s => { await s.wild(); await s.trees(3); for (const m of ['cow', 'sheep']) await s.mobs(m, 3, 16); for (const g of gives.split(',').map(x => x.trim()).filter(Boolean)) { const [i, n] = g.split(/\s+/); await s.give(s.W, i, Number(n || 1)) } }, check: WORLD_CHECKS[name](args) }) }
}

// Sets. train: to work on. score: only to measure, its seeds and results are never used to choose a change
const LONG = 5
const OFFSET = { train: 0, score: 500000, random: 0 }
const hash = text => { let h = 2166136261; for (const c of text) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0; return h }
// Without a seed an order is fixed: words, scene and place of "wood-3" come from its name alone, so that new kinds change no old order
// and two runs can be compared one by one. each: how many of every kind. 37 and the 105 places share no divisor: no place twice in a kind
function fixedSet (name, { size, each = 1 }, names) {
  return Array.from({ length: size || each * names.length }, (_, i) => { const kind = names[i % names.length]; const n = Math.floor(i / names.length) + 1; const id = `${name === 'score' ? 'score-' : ''}${kind}-${n}`; return { id, kind, seed: hash(id), slot: hash(`${name}:${kind}`) % 1e6 + n * 37, fixed: true } })
}
function makeSet (name, { kinds, levels, size, each, seed } = {}) {
  // level 5 takes up to hours: only when asked for by name, also for scoring (--set=score --kinds=bulk2)
  const names = Object.keys(KINDS).filter(k => (kinds || levels || KINDS[k].level < LONG) && (!kinds || kinds.includes(k) || kinds.includes(KINDS[k].group)) && (!levels || levels.includes(KINDS[k].level)))
  if (!names.length) throw new Error('no such kind of order')
  if (seed === undefined) return fixedSet(name, { size, each }, names)
  if (name !== 'score' && seed * 1000 + (size || names.length) > OFFSET.score) throw new Error(`--seed=${seed}: from ${OFFSET.score / 1000} on these are scenes that are only for scoring`)
  return Array.from({ length: size || names.length }, (_, i) => ({ id: `${name}-${seed}-${i + 1}`, kind: names[i % names.length], seed: OFFSET[name] + seed * 1000 + i }))
}
module.exports = { KINDS, makeSet, OFFSET, LONG, rng, fromTask }
