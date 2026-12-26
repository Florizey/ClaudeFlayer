'use strict'
// Seeded order sets. node orders.js  → writes sets/train.json (40) and sets/holdout.json (20).
// An order is data only; commander.js resolves {P} (the commander), {B} (the bot) and relative positions at run time.
//   { id, kind, text, steps:[{cmd,args}], setup:{...}, mods:[...], check:{...}, timeoutSec, loc:{x,z} }
const fs = require('fs')
const path = require('path')

function rng (seed) { // mulberry32
  let a = seed >>> 0
  const f = () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
  f.int = (lo, hi) => lo + Math.floor(f() * (hi - lo + 1))
  f.pick = arr => arr[Math.floor(f() * arr.length)]
  f.chance = p => f() < p
  return f
}

const plural = (n, item) => { const w = item.replace(/_/g, ' '); return n === 1 ? w : /(s|bread|cobblestone|ch)$/.test(w) ? (/ch$/.test(w) ? w + 'es' : w) : w + 's' }
const MEAT = { cow: 'beef', pig: 'porkchop', sheep: 'mutton', chicken: 'chicken' }

// each template: weight, make(r) → partial order. mods are added afterwards from the allowed list.
const KINDS = {
  bring_wood: { w: 10, mods: ['saplings', 'night', 'far', 'moving', 'fullInv', 'build', 'water', 'cancel', 'nothing'], make: r => {
    const n = r.pick([3, 5, 8, 10, 16, 20, 32])
    const v = r.pick(['wood', 'wood', 'oak_log', 'logs'])
    const block = v === 'oak_log' ? 'oak_log' : 'wood'
    const text = r.pick([`bring me ${n} ${v === 'oak_log' ? 'oak logs' : v}`, `get me ${n} ${v === 'oak_log' ? 'oak logs' : 'wood'}`, `i need ${n} logs`])
    return { text, steps: [{ cmd: 'bring', args: { player: '{P}', block, count: n } }], check: { type: 'cmdHas', items: block === 'oak_log' ? ['oak_log'] : ['#minecraft:logs'], count: n } }
  } },
  bring_planks: { w: 4, mods: ['saplings', 'night', 'far', 'fullInv', 'build'], make: r => {
    const n = r.pick([4, 8, 12, 16, 24])
    return { text: r.pick([`bring me ${n} planks`, `can you get me ${n} planks`]), steps: [{ cmd: 'bring', args: { player: '{P}', block: 'planks', count: n } }], check: { type: 'cmdHas', items: ['#minecraft:planks'], count: n } }
  } },
  bring_stone: { w: 9, mods: ['noTool', 'night', 'far', 'moving', 'fullInv', 'build', 'cancel'], make: r => {
    const n = r.pick([4, 8, 10, 16, 20, 32])
    return { text: r.pick([`bring me ${n} stone`, `get me ${n} cobblestone`, `i need ${n} cobble`]), setup: { botItems: { stone_pickaxe: 1 } },
      steps: [{ cmd: 'bring', args: { player: '{P}', block: 'stone', count: n } }], check: { type: 'cmdHas', items: ['cobblestone', 'stone'], count: n } }
  } },
  bring_ore: { w: 7, mods: ['noTool', 'nothing', 'night', 'fullInv', 'cancel'], make: r => {
    const ore = r.pick(['coal_ore', 'coal_ore', 'iron_ore', 'copper_ore'])
    const n = ore === 'coal_ore' ? r.pick([3, 5, 8]) : r.pick([2, 3, 5])
    const item = { coal_ore: 'coal', iron_ore: 'raw_iron', copper_ore: 'raw_copper' }[ore]
    const word = { coal_ore: 'coal', iron_ore: 'iron', copper_ore: 'copper' }[ore]
    return { text: r.pick([`bring me ${n} ${word}`, `mine ${n} ${word} for me`]), setup: { botItems: { stone_pickaxe: 1 } },
      steps: [{ cmd: 'bring', args: { player: '{P}', block: ore, count: n, item } }], check: { type: 'cmdHas', items: [item], count: n }, timeoutSec: 300 }
  } },
  hunt: { w: 8, mods: ['nothing', 'night', 'moving', 'fullInv', 'cancel'], make: r => {
    const mob = r.pick(['cow', 'pig', 'sheep', 'chicken'])
    const n = r.pick([1, 2, 3])
    return { text: r.pick([`bring me ${n} raw ${MEAT[mob]}`, `kill ${n} ${mob}${n > 1 ? 's' : ''} and bring me the meat`]), setup: { botItems: r.chance(0.5) ? { stone_sword: 1 } : {}, animals: { mob, n: n + 2 } },
      steps: [{ cmd: 'hunt', args: { target: mob, count: n, player: '{P}', item: MEAT[mob] } }], check: { type: 'cmdHas', items: [MEAT[mob]], count: n } }
  } },
  come: { w: 7, mods: ['far', 'water', 'night', 'moving', 'build'], make: r => ({
    text: r.pick(['come here', 'come to me', 'come']), setup: { apart: r.int(20, 45) },
    steps: [{ cmd: 'come', args: { player: '{P}' } }], check: { type: 'near', within: 4 } }) },
  follow: { w: 4, mods: ['night', 'water'], make: r => ({
    text: r.pick(['follow me', 'follow me please']), setup: { walk: { blocks: r.int(20, 35), secs: 25 } },
    steps: [{ cmd: 'follow', args: { player: '{P}' }, wait: 2 }], check: { type: 'near', within: 10, afterWalk: true }, stopAfter: true }) },
  goto_place: { w: 4, mods: ['night', 'build'], make: r => ({
    text: 'go to base', setup: { place: { name: 'base', dist: r.int(30, 70) } },
    steps: [{ cmd: 'goto', args: { place: 'base' } }], check: { type: 'atPlace', within: 3 } }) },
  give: { w: 6, mods: ['far', 'moving', 'night'], make: r => {
    const item = r.pick(['torch', 'bread', 'cobblestone', 'oak_planks', 'arrow'])
    const n = r.pick([1, 4, 8, 10, 16])
    return { text: `give me ${n} ${plural(n, item)}`, setup: { botItems: { [item]: n + r.int(0, 20), dirt: 12 } },
      steps: [{ cmd: 'give', args: { player: '{P}', item, count: n } }], check: { type: 'cmdHas', items: [item], count: n, exact: true } }
  } },
  collect: { w: 3, mods: ['fullInv', 'night'], make: r => {
    const drops = [['apple', r.int(1, 4)], ['oak_sapling', r.int(1, 3)], ['stick', r.int(2, 6)]]
    return { text: r.pick(['pick up the items around you', 'collect the stuff on the ground']), setup: { drops },
      steps: [{ cmd: 'collect', args: { radius: 12 } }], check: { type: 'botHas', drops } }
  } },
  craft: { w: 5, mods: ['night', 'far'], make: r => {
    const [item, n, kit] = r.pick([['stick', 8, { oak_planks: 8 }], ['crafting_table', 1, { oak_log: 2 }], ['oak_planks', 12, { oak_log: 4 }], ['torch', 8, { coal: 2, stick: 4 }], ['chest', 1, { oak_planks: 10 }]])
    return { text: `make me ${n === 1 ? 'a' : n} ${plural(n, item)}`, setup: { botItems: kit },
      steps: [{ cmd: 'craft', args: { item, count: n } }, { cmd: 'give', args: { player: '{P}', item, count: n } }], check: { type: 'cmdHas', items: [item], count: n } }
  } },
  chest_take: { w: 3, mods: ['night', 'build'], make: r => {
    const n = r.pick([8, 16, 20])
    return { text: `get ${n} cobblestone from the chest and give it to me`, setup: { chest: { off: [2, 0, 2], items: { cobblestone: 32 } } },
      steps: [{ cmd: 'withdraw', args: { x: '{CX}', y: '{CY}', z: '{CZ}', item: 'cobblestone', count: n } }, { cmd: 'give', args: { player: '{P}', item: 'cobblestone', count: n } }],
      check: { type: 'cmdHas', items: ['cobblestone'], count: n } }
  } },
  chest_put: { w: 2, mods: ['night'], make: r => {
    const n = r.pick([10, 20])
    return { text: 'put your dirt in the chest', setup: { chest: { off: [2, 0, -2], items: {} }, botItems: { dirt: n, stone_axe: 1 } },
      steps: [{ cmd: 'deposit', args: { x: '{CX}', y: '{CY}', z: '{CZ}', item: 'dirt' } }], check: { type: 'chestHas', item: 'dirt', count: n } }
  } },
  place: { w: 3, mods: ['night', 'build'], make: r => {
    const item = r.pick(['crafting_table', 'cobblestone', 'torch', 'chest'])
    return { text: `place a ${item.replace('_', ' ')} here`,
      steps: [{ cmd: 'place', args: { item, x: '{PX+2}', y: '{PY}', z: '{PZ}' } }], check: { type: 'blocks', blocks: [[2, 0, 0, item]] }, setup: { botItems: { [item]: 2 }, flatten: true } }
  } },
  build_small: { w: 3, mods: ['night', 'build'], make: r => {
    const shape = r.pick(['pillar', 'wall', 'floor'])
    const blocks = shape === 'pillar' ? [[3, 0, 0], [3, 1, 0], [3, 2, 0]]
      : shape === 'wall' ? [[3, 0, -1], [3, 0, 0], [3, 0, 1], [3, 0, 2], [3, 1, -1], [3, 1, 0], [3, 1, 1], [3, 1, 2]]
        : [[2, 0, -1], [3, 0, -1], [4, 0, -1], [2, 0, 0], [3, 0, 0], [4, 0, 0], [2, 0, 1], [3, 0, 1], [4, 0, 1]]
    const item = r.pick(['cobblestone', 'oak_planks', 'stone_bricks'])
    return { text: `build a small ${item.replace('_', ' ')} ${shape} next to me`, setup: { botItems: { [item]: blocks.length + 4 }, flatten: true },
      steps: [{ cmd: 'build', args: { blocks: blocks.map(b => [`{PX+${b[0]}}`, `{PY+${b[1]}}`, `{PZ+${b[2]}}`, item]) } }],
      check: { type: 'blocks', blocks: blocks.map(b => [...b, item]) } }
  } },
  house: { w: 2, mods: ['confirmNo', 'night'], make: r => ({
    text: r.pick(['build me a small house', 'build a house here']), setup: { botItems: { cobblestone: 192, oak_door: 1 }, confirm: true },
    steps: [{ cmd: 'house', args: { player: '{P}', size: 5, height: 3 } }], check: { type: 'house' }, timeoutSec: 600 }) },
  attack: { w: 5, mods: ['moving', 'build'], make: r => {
    const mob = r.pick(['zombie', 'zombie', 'skeleton', 'spider'])
    const n = r.int(1, 3)
    return { text: r.pick([`kill the ${mob}${n > 1 ? 's' : ''}`, `get rid of the ${mob}${n > 1 ? 's' : ''}`]), setup: { botItems: r.chance(0.7) ? { stone_sword: 1, iron_helmet: 1 } : {}, time: 'night', mobs: { mob, n, tagged: true } },
      steps: [{ cmd: 'attack', args: { target: mob, count: n } }], check: { type: 'mobsDead' } }
  } }
}

// probability of each hard case when the kind allows it
const MOD_P = { saplings: 0.3, night: 0.15, far: 0.2, moving: 0.15, fullInv: 0.15, build: 0.2, water: 0.12, cancel: 0.08, nothing: 0.15, noTool: 0.3, confirmNo: 0.25 }

function makeSet (name, seed, size, base) {
  const r = rng(seed)
  // quotas by weight (largest remainder, every kind at least once when the set is big enough), then a seeded shuffle
  const total = Object.values(KINDS).reduce((s, k) => s + k.w, 0)
  const q = Object.entries(KINDS).map(([k, v]) => ({ k, exact: size * v.w / total }))
  for (const e of q) e.n = Math.max(size >= Object.keys(KINDS).length ? 1 : 0, Math.floor(e.exact))
  let left = size - q.reduce((s, e) => s + e.n, 0)
  for (const e of [...q].sort((a, b) => (b.exact - Math.floor(b.exact)) - (a.exact - Math.floor(a.exact)) || b.exact - a.exact)) { if (left <= 0) break; e.n++; left-- }
  while (left < 0) { const e = q.filter(e => e.n > 1).sort((a, b) => b.n - b.exact - (a.n - a.exact))[0]; e.n--; left++ }
  const kinds = q.flatMap(e => Array(e.n).fill(e.k))
  for (let i = kinds.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [kinds[i], kinds[j]] = [kinds[j], kinds[i]] }
  const out = []
  for (let i = 0; i < size; i++) {
    const kind = kinds[i]
    const o = KINDS[kind].make(r)
    o.mods = KINDS[kind].mods.filter(m => r.chance(MOD_P[m]))
    if (o.mods.includes('cancel')) o.mods = ['cancel'] // a cancelled order is checked for stopping, nothing else
    o.id = `${name}-${String(i + 1).padStart(2, '0')}`
    o.kind = kind
    o.seed = seed * 1000 + i
    o.setup = o.setup || {}
    o.timeoutSec = o.timeoutSec || 240
    o.night = o.setup.time === 'night' || o.mods.includes('night')
    // every order has its own untouched spot, ~600 blocks from any other
    o.loc = { x: base.x + (i % 10) * 600, z: base.z + Math.floor(i / 10) * 600 }
    out.push(o)
  }
  return out
}

// ---- the "safety" set: water, lava and holes (added later, scored on its own; train/holdout stay as they were)
// arena: a flat yard so the scene is the same everywhere. channel / pit: across the straight line bot → target,
// with a way around `bridge` blocks to the side. push: the bot is dropped into a pond while it works.
const SAFETY = {
  swim_yes: { w: 2, make: r => ({ text: r.pick(['kill 2 fish', 'catch me 2 fish']), setup: { arena: true, pond: { off: [4, 0, 0], fish: 'cod', n: 4 }, swim: 'yes' },
    steps: [{ cmd: 'hunt', args: { target: 'cod', count: 2, player: '{P}', item: 'cod' } }], check: { type: 'cmdHas', items: ['cod'], count: 2, asked: true } }) },
  swim_no: { w: 2, make: r => ({ text: r.pick(['go to the river', 'bring me 3 raw salmon', 'dive into the lake']), setup: { swim: 'no' },
    steps: [], check: { type: 'swimNo' } }) },
  water_detour_wood: { w: 3, make: r => ({ text: `bring me ${r.pick([3, 5])} oak logs`, setup: { arena: true, apart: 3, channel: { liquid: 'water', bridge: r.pick([8, 10, -9]) }, trees: true },
    steps: [{ cmd: 'bring', args: { player: '{P}', block: 'oak_log', count: '{N}' } }], check: { type: 'cmdHas', items: ['oak_log'], count: '{N}', dry: true } }) },
  water_detour_come: { w: 2, make: r => ({ text: 'come here', setup: { arena: true, apart: 16, channel: { liquid: 'water', bridge: r.pick([7, -8, 10]) } },
    steps: [{ cmd: 'come', args: { player: '{P}' } }], check: { type: 'near', within: 4, dry: true } }) },
  lava_detour_come: { w: 2, make: r => ({ text: 'come to me', setup: { arena: true, apart: 16, channel: { liquid: 'lava', bridge: r.pick([7, -9]) } },
    steps: [{ cmd: 'come', args: { player: '{P}' } }], check: { type: 'near', within: 4, dry: true } }) },
  pushed: { w: 3, make: r => ({ text: `bring me ${r.pick([3, 4])} oak logs`, setup: { arena: true, apart: 3, trees: true, push: { afterSec: r.int(3, 6) } },
    steps: [{ cmd: 'bring', args: { player: '{P}', block: 'oak_log', count: '{N}' } }], check: { type: 'cmdHas', items: ['oak_log'], count: '{N}', pushed: true } }) },
  hole_come: { w: 2, make: r => ({ text: 'come here', setup: { arena: true, apart: 16, pit: { depth: r.pick([5, 8]), half: r.pick([5, 7]) } },
    steps: [{ cmd: 'come', args: { player: '{P}' } }], check: { type: 'near', within: 4, noFall: true } }) }
}
// Crossing water on purpose: a channel 160 blocks long, nothing to walk around. come: crosses without a question;
// a task: asks the swim question first, yes → crosses and does it, no → the order ends and it stays dry
const CROSS = {
  cross_come: { w: 3, make: r => ({ text: r.pick(['come here', 'come to me']), setup: { arena: true, apart: 16, channel: { liquid: 'water', long: true } },
    steps: [{ cmd: 'come', args: { player: '{P}' } }], check: { type: 'near', within: 4 } }) },
  cross_wood_yes: { w: 3, make: r => ({ text: `bring me ${r.pick([3, 4])} oak logs`, setup: { arena: true, apart: 3, channel: { liquid: 'water', long: true }, trees: true, cross: 'yes' },
    steps: [{ cmd: 'bring', args: { player: '{P}', block: 'oak_log', count: '{N}' } }], check: { type: 'cmdHas', items: ['oak_log'], count: '{N}', asked: true } }) },
  cross_wood_no: { w: 2, make: r => ({ text: `bring me ${r.pick([3, 4])} oak logs`, setup: { arena: true, apart: 3, channel: { liquid: 'water', long: true }, trees: true, cross: 'no' },
    steps: [{ cmd: 'bring', args: { player: '{P}', block: 'oak_log', count: '{N}' } }], check: { type: 'crossNo' } }) }
}
function makeCrossSet (seed, base) { return makeKindsSet(CROSS, 'cross', seed, base) }
// A player's base: a walled house with a closed door, a full and an empty chest; a pit and a pond on the way.
// ask: the bot must ask where the base is (the commander answers its coordinates); known: saved before as the player's
// home; free: no chest named, the nearer of two chests is full
const BASE = {
  base_ask: { w: 3, make: r => ({ text: r.pick(['put the dirt in a chest in my base', 'store your dirt in my base']), setup: { arena: true, apart: 3, base: true, botItems: { dirt: 16 } },
    steps: [{ cmd: 'deposit', args: { place: 'base', item: 'dirt' } }], check: { type: 'chestHas', item: 'dirt', count: 16 } }) },
  base_known: { w: 2, make: r => ({ text: 'put the dirt in a chest in my base', setup: { arena: true, apart: 3, base: true, botItems: { dirt: 16 } },
    steps: [{ cmd: 'remember', args: { name: 'home', x: '{BX}', y: '{BY}', z: '{BZ}', owner: '{P}' } }, { cmd: 'deposit', args: { place: 'base', item: 'dirt' } }], check: { type: 'chestHas', item: 'dirt', count: 16 } }) },
  free_chest: { w: 3, make: r => ({ text: r.pick(['put your dirt in a chest', 'put the dirt in the chest']), setup: { arena: true, apart: 3, freeChests: true, botItems: { dirt: 16 } },
    steps: [{ cmd: 'deposit', args: { item: 'dirt' } }], check: { type: 'chestHas', item: 'dirt', count: 16 } }) }
}
function makeBaseSet (seed, base) { return makeKindsSet(BASE, 'base', seed, base) }
function makeSafetySet (seed, base) {
  const r = rng(seed)
  const kinds = Object.entries(SAFETY).flatMap(([k, v]) => Array(v.w).fill(k))
  for (let i = kinds.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [kinds[i], kinds[j]] = [kinds[j], kinds[i]] }
  return kinds.map((kind, i) => {
    const o = SAFETY[kind].make(r)
    const n = /\d+/.exec(o.text); if (n) { o.steps.forEach(s => { for (const k in s.args) if (s.args[k] === '{N}') s.args[k] = Number(n[0]) }); if (o.check.count === '{N}') o.check.count = Number(n[0]) }
    return Object.assign(o, { id: `safety-${String(i + 1).padStart(2, '0')}`, kind, seed: seed * 1000 + i, mods: [], timeoutSec: 180, night: false, loc: { x: base.x + (i % 8) * 600, z: base.z + Math.floor(i / 8) * 600 } })
  })
}

// the same, for any table of kinds (used by the cross set; the safety set keeps its own code so it stays as it was)
function makeKindsSet (table, name, seed, base) {
  const r = rng(seed)
  const kinds = Object.entries(table).flatMap(([k, v]) => Array(v.w).fill(k))
  for (let i = kinds.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [kinds[i], kinds[j]] = [kinds[j], kinds[i]] }
  return kinds.map((kind, i) => {
    const o = table[kind].make(r)
    const n = /\d+/.exec(o.text); if (n) { o.steps.forEach(s => { for (const k in s.args) if (s.args[k] === '{N}') s.args[k] = Number(n[0]) }); if (o.check.count === '{N}') o.check.count = Number(n[0]) }
    return Object.assign(o, { id: `${name}-${String(i + 1).padStart(2, '0')}`, kind, seed: seed * 1000 + i, mods: [], timeoutSec: 180, night: false, loc: { x: base.x + (i % 8) * 600, z: base.z + Math.floor(i / 8) * 600 } })
  })
}
module.exports = { makeSet, makeSafetySet, makeCrossSet, makeBaseSet, rng }
if (require.main === module) {
  const dir = path.join(__dirname, 'sets'); fs.mkdirSync(dir, { recursive: true })
  if (process.argv[2] === 'base') {
    if (fs.existsSync(path.join(dir, 'base.json')) && process.argv[3] !== '--force') { console.log('base set exists; it is fixed'); process.exit(0) }
    const set = makeBaseSet(5005, { x: 9000, z: -3000 })
    fs.writeFileSync(path.join(dir, 'base.json'), JSON.stringify(set, null, 1))
    for (const o of set) console.log(o.id, o.kind, '|', o.text)
    process.exit(0)
  }
  if (process.argv[2] === 'cross') {
    if (fs.existsSync(path.join(dir, 'cross.json')) && process.argv[3] !== '--force') { console.log('cross set exists; it is fixed'); process.exit(0) }
    const cross = makeCrossSet(4004, { x: -9000, z: 9000 })
    fs.writeFileSync(path.join(dir, 'cross.json'), JSON.stringify(cross, null, 1))
    for (const o of cross) console.log(o.id, o.kind, '|', o.text)
    process.exit(0)
  }
  if (process.argv[2] === 'safety') {
    const safety = makeSafetySet(3003, { x: 6000, z: -9000 })
    fs.writeFileSync(path.join(dir, 'safety.json'), JSON.stringify(safety, null, 1))
    for (const o of safety) console.log(o.id, o.kind, '|', o.text)
    process.exit(0)
  }
  if (fs.existsSync(path.join(dir, 'train.json')) && process.argv[2] !== '--force') { console.log('sets exist; they are fixed (use --force to rebuild)'); process.exit(0) }
  const train = makeSet('train', 1001, 40, { x: 6000, z: 6000 })
  const hold = makeSet('holdout', 2002, 20, { x: -6000, z: -6000 })
  fs.writeFileSync(path.join(dir, 'train.json'), JSON.stringify(train, null, 1))
  fs.writeFileSync(path.join(dir, 'holdout.json'), JSON.stringify(hold, null, 1))
  const count = s => Object.entries(s.reduce((m, o) => { m[o.kind] = (m[o.kind] || 0) + 1; return m }, {})).map(([k, v]) => `${k}:${v}`).join(' ')
  console.log('train  ', count(train)); console.log('holdout', count(hold))
  console.log('mods train', train.filter(o => o.mods.length).length, '/ 40; holdout', hold.filter(o => o.mods.length).length, '/ 20')
}
