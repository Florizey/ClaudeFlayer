'use strict'
// Is the order really done? One entry per command in CHECKS; it is designed when the order is planned and kept with the ID of
// the order (orders.json, shown by `progress id=`). Only when every line of check#ID holds, the bot writes "Done".
//   KINDS   how to look: each reads the game itself, never what the command said. begin: what to remember before the work;
//           test: null when it is true, else { text, redo } - redo: steps that get what is still missing
//   CHECKS  command → what must be true afterwards
// A new command needs an entry here; tests/check.js fails without. A new kind of order: the agent sends check=[...] with its
// plan, built from KINDS; it is saved with the plan (plans.json) and used again. Nothing fits? Add a kind here, then `reload`.
const SETTLE_MS = 2500 // the last pickup or block reaches the bot a moment after the work

const num = v => Number(v)
const at = (ctx, p) => ctx.bot.blockAt(new ctx.Vec3(num(p.x), num(p.y), num(p.z)))
const feet = ctx => ctx.bot.entity.position

const KINDS = {
  // the player picked up that many since the order began
  handed: {
    needs: ['player', 'item', 'count'],
    begin: () => ({ since: Date.now() }),
    test: (c, ctx, b, o) => {
      const got = ctx.tally.handed(c.player, ctx.fits(c.item), b.since)
      if (got >= c.count) return null
      const missing = c.count - got; const have = ctx.countItem(c.item)
      const again = o.steps.find(s => ['bring', 'hunt', 'craft', 'withdraw'].includes(s.cmd))
      const give = { cmd: 'give', args: { player: c.player, item: c.item, count: Math.min(missing, have) } }
      const redo = have ? [give] : again && again.cmd !== 'hunt' ? [{ cmd: again.cmd, args: { ...again.args, count: missing } }, ...(again.cmd === 'bring' ? [] : [{ cmd: 'give', args: { ...give.args, count: missing } }])] : undefined
      return { text: `${c.player} got ${got} of ${c.count} ${c.item}`, redo }
    }
  },
  killed: {
    needs: ['mob', 'count'],
    begin: () => ({ since: Date.now() }),
    test: (c, ctx, b) => { const n = ctx.tally.killed(c.mob, b.since); return n >= c.count ? null : { text: `${n} of ${c.count} ${c.mob} killed`, redo: [{ cmd: 'attack', args: { target: c.mob, count: c.count - n, ...(c.baby && { baby: true }) } }] } }
  },
  // that many more in its own inventory
  has: {
    needs: ['item', 'count'],
    begin: (c, ctx) => ({ had: ctx.countItem(c.item) }),
    test: (c, ctx, b) => { const n = ctx.countItem(c.item) - b.had; return n >= c.count ? null : { text: `has ${Math.max(0, n)} of ${c.count} ${c.item}` } }
  },
  // it is out of its inventory, and a chest took it (counted while it was open)
  stored: {
    needs: ['item'],
    begin: () => ({ since: Date.now() }),
    test: (c, ctx, b) => { const n = ctx.tally.stored(c.item === 'all' ? () => true : ctx.fits(c.item), b.since); return n >= (c.count || 1) ? null : { text: `a chest got ${n} of ${c.count || 'the'} ${c.item}` } }
  },
  near: {
    needs: ['within'], // player= or x= z= [y=] or place=
    test: (c, ctx) => {
      const pl = c.player && ctx.bot.players[c.player]; const base = c.base && ctx.memory.bases[c.base]
      const p = c.player ? pl && pl.entity && pl.entity.position : c.base ? base && { x: base.pos[0], y: base.pos[1], z: base.pos[2] } : c.place ? ctx.memory.places[c.place] : c
      if (!p) return { text: `cannot see ${c.player || c.base || c.place}` }
      const me = feet(ctx); const d = Math.hypot(me.x - p.x, p.y == null ? 0 : me.y - p.y, me.z - p.z)
      return d <= c.within ? null : { redo: c.player ? [{ cmd: 'come', args: { player: c.player } }] : undefined, text: `${Math.round(d)} blocks away from ${c.player || c.base || c.place || `${c.x} ${c.z}`}` }
    }
  },
  // food: the player got some (count pieces), and nothing of it is left with the bot. raw: also nothing uncooked it had before
  fed: {
    needs: ['player'],
    begin: (c, ctx) => ({ since: Date.now(), had: ctx.carried() }),
    test: (c, ctx, b) => {
      const { foodsByName } = ctx.bot.registry; const cooked = ctx.opt('food').cooked; const now = ctx.carried()
      const got = ctx.tally.handed(c.player, n => c.raw ? Object.values(cooked).includes(n) : !!foodsByName[n], b.since)
      if (got < (c.count || 1)) return { text: `${c.player} got ${got} of ${c.count || 'the'} food` }
      const raw = ctx.tally.handed(c.player, n => !!cooked[n] && n !== 'potato', b.since)
      if (raw) return { text: `${raw} of it is not cooked` }
      const left = Object.keys(now).filter(n => foodsByName[n] && !c.count && (c.raw ? cooked[n] : now[n] > (b.had[n] || 0)))
      return left.length ? { text: `still has ${left.join(', ')}`, redo: c.raw ? [{ cmd: 'cook', args: { item: 'all', player: c.player } }] : left.map(item => ({ cmd: 'give', args: { player: c.player, item, count: now[item] - (b.had[item] || 0) } })) } : null
    }
  },
  // the blocks stand there; [x, y, z, item]
  blocks: {
    needs: ['blocks'],
    test: (c, ctx) => {
      const gone = c.blocks.filter(([x, y, z, item]) => { const b = at(ctx, { x, y, z }); return !b || (item ? b.name !== item : b.boundingBox === 'empty') })
      return gone.length ? { text: `${gone.length} of ${c.blocks.length} blocks missing`, redo: gone.every(b => b[3]) ? [{ cmd: 'build', args: { blocks: gone } }] : undefined } : null
    }
  },
  // where the house stands is only known once it is built
  house: {
    needs: ['player'],
    begin: (c, ctx) => ({ zones: ctx.memory.zones.length }),
    test: (c, ctx) => {
      const z = ctx.memory.zones[ctx.memory.zones.length - 1]
      if (!z || !z.walls) return { text: 'no house built' }
      const n = z.walls.size - 1; const mid = Math.floor(n / 2); const door = { south: [mid, n], north: [mid, 0], east: [n, mid], west: [0, mid] }[z.walls.doorSide] || []
      let gone = 0; let all = 0
      for (let x = z.min[0]; x <= z.max[0]; x++) {
        for (let zz = z.min[2]; zz <= z.max[2]; zz++) for (let y = z.min[1]; y <= z.max[1]; y++) {
          if (y < z.max[1] && x > z.min[0] && x < z.max[0] && zz > z.min[2] && zz < z.max[2]) continue // inside
          if (y < z.min[1] + 2 && x === z.min[0] + door[0] && zz === z.min[2] + door[1]) continue // the doorway
          all++; const b = at(ctx, { x, y, z: zz }); if (!b || b.boundingBox === 'empty') gone++
        }
      }
      return !gone ? null : { text: `${gone} of ${all} blocks of the house missing`, redo: [{ cmd: 'house', args: { ...z.walls, x: z.min[0], y: z.min[1], z: z.min[2] } }] }
    }
  },
  gone: { needs: ['x', 'y', 'z'], begin: (c, ctx) => ({ name: (at(ctx, c) || {}).name }), test: (c, ctx, b) => { const now = at(ctx, c); return now && now.name === b.name ? { text: `${now.name} is still there` } : null } },
  saved: { needs: ['name'], test: (c, ctx) => ctx.memory.places[c.name] || ctx.memory.zones.some(z => z.name === c.name) ? null : { text: `${c.name} is not saved` } },
  forgotten: { needs: ['name'], test: (c, ctx) => ctx.memory.places[c.name] || ctx.memory.zones.some(z => z.name === c.name) ? { text: `${c.name} is still saved` } : null },
  noted: { needs: ['text'], test: (c, ctx) => ctx.memory.notes.some(n => n.endsWith(c.text)) ? null : { text: 'the note is not saved' } },
  worn: { needs: ['item'], test: (c, ctx) => [ctx.bot.heldItem, ...[5, 6, 7, 8, 45].map(i => ctx.bot.inventory.slots[i])].some(i => i && i.name === c.item) ? null : { text: `${c.item} is not in place` } },
  // iron armor on, shield in the off hand, the tools with it
  armed: { needs: [], test: (c, ctx) => { const no = ctx.unarmed(); if (no.length) return { text: `no ${no.join(', ')}`, redo: [{ cmd: 'arm', args: {} }] }; const s = ctx.bot.inventory.slots; return [5, 6, 7, 8].every(i => s[i]) && s[45] && s[45].name === 'shield' ? null : { text: 'not everything is worn', redo: [{ cmd: 'arm', args: {} }] } } },
  dropped: { needs: ['item'], begin: (c, ctx) => ({ had: c.item === 'all' ? 0 : ctx.countItem(c.item) }), test: (c, ctx, b) => (c.item === 'all' ? ctx.bot.inventory.items().length === 0 : ctx.countItem(c.item) <= b.had - (c.count || b.had)) ? null : { text: `still carries ${c.item}` } },
  riding: { needs: ['yes'], test: (c, ctx) => !!ctx.bot.vehicle === c.yes ? null : { text: c.yes ? 'not in a boat' : 'still in the boat' } },
  outside: { needs: [], test: (c, ctx) => ctx.trapped() ? { text: 'still down there' } : null },
  deeper: { needs: ['blocks'], begin: (c, ctx) => ({ y: feet(ctx).y }), test: (c, ctx, b) => b.y - feet(ctx).y >= c.blocks - 1 ? null : { text: `only ${Math.round(b.y - feet(ctx).y)} blocks down` } },
  // nothing to look at: a look, a few steps, a question
  // it lies in a bed; the night may be over the moment it lay down, then it did
  asleep: { needs: [], begin: () => ({ since: Date.now() }), test: (c, ctx, b) => ctx.bot.isSleeping || ctx.sleptAt >= b.since ? null : { text: 'not in a bed' } },
  nothing: { needs: [], test: () => null }
}

// ctx is only used to translate words: "wood" → '*_log', "stone" → 'cobblestone'
const CHECKS = {
  bring: (a, ctx) => ({ is: 'handed', player: a.player, item: a.item || ctx.itemOf(a.block), count: num(a.count ?? 1) }),
  give: a => ({ is: 'handed', player: a.player, item: a.item, count: num(a.count ?? 1) }),
  hunt: (a, ctx) => a.items ? { is: 'handed', player: a.player, item: a.item || ctx.opt('combat').meat[a.target], count: num(a.items) } : [{ is: 'killed', mob: a.target, count: num(a.count ?? 1) }, { is: 'handed', player: a.player, item: a.item || (ctx.opt('combat').drops[a.target] || ['*']).join('|'), count: 1 }],
  food: a => ({ is: 'fed', player: a.player, count: a.count && num(a.count) }),
  cook: (a, ctx) => { const { cooked } = ctx.opt('food'); const item = cooked[a.item] || a.item; return a.count && item && item !== 'all' ? { is: a.player ? 'handed' : 'has', player: a.player, item, count: num(a.count) } : a.player ? { is: 'fed', player: a.player, raw: !item || item === 'all' } : { is: 'nothing' } },
  attack: a => ({ is: 'killed', mob: a.target, count: num(a.count ?? 1), ...(a.baby && { baby: true }) }),
  collect: a => a.player ? { is: 'handed', player: a.player, item: a.item || '*', count: 1 } : { is: 'has', item: a.item || '*', count: 1 },
  mine: (a, ctx) => ({ is: 'has', item: a.item || ctx.itemOf(a.block), count: num(a.count ?? 1) }),
  craft: a => ({ is: 'has', item: a.item, count: num(a.count ?? 1) }),
  withdraw: a => ({ is: 'has', item: a.item, count: num(a.count ?? 1) }),
  deposit: a => ({ is: 'stored', item: a.item, count: a.count && num(a.count) }),
  drop: a => ({ is: 'dropped', item: a.item, count: a.count && num(a.count) }),
  equip: a => ({ is: 'worn', item: a.item }),
  arm: a => a.before ? { is: 'nothing' } : { is: 'armed' }, // before a large order: its pickaxe may be worn out by the end
  come: a => ({ is: 'near', player: a.player, within: 5 }),
  goto: (a, ctx) => ({ is: 'near', within: (a.range || 1) + 3, ...(a.place && /\b(base|home)\b/i.test(a.place) && !ctx.memory.places[a.place] ? { base: a.player || ctx.orderPlayer(), within: 10 } : a.place ? { place: a.place } : a.player ? { player: a.player, within: 7 } : { x: num(a.x), y: a.y === undefined ? undefined : num(a.y), z: num(a.z) }) }),
  place: a => ({ is: 'blocks', blocks: [[num(a.x), num(a.y), num(a.z), a.item]] }),
  build: a => ({ is: 'blocks', blocks: a.blocks.map(b => [num(b[0]), num(b[1]), num(b[2]), b[3] || a.item]) }),
  house: a => ({ is: 'house', player: a.player }),
  dig: a => ({ is: 'gone', x: num(a.x), y: num(a.y), z: num(a.z) }),
  remember: a => ({ is: 'saved', name: a.name }),
  protect: a => ({ is: 'saved', name: a.name }),
  forget: a => ({ is: 'forgotten', name: a.name }),
  note: a => ({ is: 'noted', text: a.text }),
  board: () => ({ is: 'riding', yes: true }),
  leave: () => ({ is: 'riding', yes: false }),
  sleep: () => ({ is: 'asleep' }),
  climb: () => ({ is: 'outside' }),
  stairs: a => ({ is: 'deeper', blocks: num(a.depth ?? 3) }),
  ...Object.fromEntries(['follow', 'walk', 'look', 'use', 'press', 'say', 'idle', 'state', 'nearby', 'inventory', 'drops', 'places', 'notes', 'zones', 'check', 'findblock', 'findsite', 'block', 'tool', 'worlds', 'forgetworld'].map(c => [c, () => ({ is: 'nothing' })]))
}

// in: steps of a plan → out: its check, a list of { is, ... }. What a later step uses up or walks away from is not looked at
function design (ctx, steps) {
  const out = []
  steps.forEach((s, i) => {
    const later = steps.slice(i + 1).map(x => x.cmd)
    for (const c of [].concat(CHECKS[s.cmd] ? CHECKS[s.cmd](s.args, ctx) : [])) {
      if (c.is === 'nothing') continue
      if (['has', 'worn'].includes(c.is) && later.some(x => /^(give|deposit|drop|place|build|house|craft|bring|equip)$/.test(x))) continue
      if (['near', 'riding', 'outside', 'deeper'].includes(c.is) && later.length) continue
      const same = c.is === 'handed' && out.find(o => o.is === 'handed' && o.player === c.player && o.item === c.item)
      if (same) same.count += c.count; else out.push(c)
    }
  })
  return out
}
// a check the agent wrote: every line must be a kind, complete
function valid (list) {
  if (!Array.isArray(list)) throw new Error('check must be a list: [{"is":"handed","player":"..","item":"*_log","count":3}]')
  for (const c of list) {
    const k = KINDS[c && c.is]
    if (!k) throw new Error(`check: no kind "${c && c.is}". Kinds: ${Object.entries(KINDS).map(([n, x]) => `${n}(${x.needs.join(' ')})`).join(', ')}`)
    const missing = k.needs.filter(n => c[n] === undefined)
    if (missing.length) throw new Error(`check: ${c.is} needs ${missing.join(', ')}`)
  }
  return list
}
const text = ({ is, ...c }) => `${is} ${Object.entries(c).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}=${Array.isArray(v) ? `${v.length} blocks` : v}`).join(' ')}`.trim()

// before the work: what the world looks like. Kept on the order, never in the cache
function begin (ctx, o) { o.before = o.check.map(c => KINDS[c.is].begin ? KINDS[c.is].begin(c, ctx) : {}) }
// after the work → null: all true, else the first thing that is not
async function test (ctx, o) {
  let bad = null
  for (const end = Date.now() + SETTLE_MS; ;) {
    bad = null
    for (let i = 0; i < o.check.length && !bad; i++) bad = KINDS[o.check[i].is].test(o.check[i], ctx, o.before[i], o)
    if (!bad || Date.now() > end || o.ended) break
    await ctx.sleep(200)
  }
  ctx.log('check', `check#${o.id} ${bad ? 'not passed' : 'passed'}${o.check.length ? '' : ' (nothing to check)'}`)
  return bad && { ...bad, text: `check#${o.id} not passed: ${bad.text}` }
}

// Counts what the server announces: who picked up what, which mobs died after the bot hit them, what chests took.
function createTally (ctx) {
  const MAX = 500
  const pickups = []; const kills = []; const stores = []; const hits = new Map()
  const add = (list, x) => { list.push({ t: Date.now(), ...x }); if (list.length > MAX) list.shift() }
  const sum = (list, since, ok) => list.filter(x => x.t >= since && ok(x)).reduce((n, x) => n + x.count, 0)
  return {
    onPickup: (who, item, count) => add(pickups, { who, item, count }),
    onHit: e => { hits.set(e.id, Date.now()); if (hits.size > MAX) hits.delete(hits.keys().next().value) },
    onDead: e => { if (Date.now() - (hits.get(e.id) || 0) < 20000) { hits.delete(e.id); add(kills, { mob: e.name, count: 1 }) } },
    onStore: (item, count) => add(stores, { item, count }),
    handed: (who, fits, since) => sum(pickups, since, x => x.who === who && fits(x.item)),
    killed: (mob, since) => sum(kills, since, x => x.mob === mob),
    stored: (fits, since) => sum(stores, since, x => fits(x.item))
  }
}

module.exports = { KINDS, CHECKS, design, valid, text, begin, test, createTally }
