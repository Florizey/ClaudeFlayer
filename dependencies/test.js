'use strict'
// Runs the real bot code in a simulated world (test-world.js) and checks what it does and says. No server needed and the
// project's own data is not touched: everything happens in a temporary copy. Usage: node dependencies/test.js [name part]
const fs = require('fs')
const os = require('os')
const path = require('path')
const http = require('http')
const { fork } = require('child_process')

const ROOT = path.join(__dirname, '..')
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const MSG = require('../metadata/metadata.json').messages
const trees = (kind, n, x = 10) => Array.from({ length: n }, (_, i) => [x, 64 + i, 3, `${kind}_log`])
const row = (name, n) => Array.from({ length: n }, (_, i) => [10 + i, 63, 5, name])

// Each case gets t: { order, chat, cmd, world, said, got, info, events } and returns nothing; t.is(actual, expected) checks.
const CASES = {
  'bring wood of any kind': async t => {
    t.world({ blocks: trees('birch', 5) }); t.order('bring me 3 wood')
    t.is(await t.cmd('bring', { player: 'P', block: 'wood', count: 3, last: true }), 'gave 3 birch_log of 3 asked')
    await t.saysOnly('OK', 'Done'); t.is(t.got, { birch_log: 3 }); t.is(await t.cmd('order'), 'none')
  },
  'long job says OK first': async t => {
    t.world({ blocks: row('dirt', 5), set: { digMs: 300 } }); t.order('bring me 3 dirt')
    await t.cmd('bring', { player: 'P', block: 'dirt', count: 3, last: true }); await t.saysOnly('OK', 'Done')
  },
  'stacks without a tool asks for it, then goes on': async t => {
    t.world({ blocks: trees('oak', 70) }); t.order('bring me a stack of wood')
    t.has(await t.cmd('bring', { player: 'P', block: 'wood', stacks: 1, last: true }), '[player told]')
    await t.saysOnly('I need a axe for this.'); t.is((await t.info()).inv, {})
    t.world({ inv: { iron_axe: 1 } }); t.order('here you go')
    t.has(await t.cmd('bring', { player: 'P', block: 'wood', stacks: 1, last: true }), 'gave 64 oak_log')
  },
  'required tool, also a better one': async t => {
    t.world({ blocks: [...row('stone', 3), [5, 63, 9, 'iron_ore']] }); t.order('bring 3 stone')
    await t.cmd('bring', { player: 'P', block: 'stone', count: 3 }); await t.saysOnly('I need a pickaxe for this.')
    t.world({ inv: { wooden_pickaxe: 1 } })
    t.is(await t.cmd('bring', { player: 'P', block: 'stone', count: 3 }), 'gave 3 cobblestone of 3 asked')
    t.said.length = 0; await t.cmd('mine', { block: 'iron_ore', count: 1 }); await t.saysOnly('I need a better pickaxe for this.')
    t.world({ inv: {} }); t.said.length = 0; await t.cmd('mine', { block: 'iron_ore', count: 1 }); await t.saysOnly('I need a pickaxe for this.')
  },
  'nothing found': async t => {
    t.order('bring me clay'); t.has(await t.cmd('bring', { player: 'P', block: 'clay', count: 2, last: true }), '[player told]')
    await t.saysOnly("Can't find clay."); t.is(await t.cmd('order'), 'none')
  },
  'already carried, nothing mined': async t => {
    t.world({ inv: { cobblestone: 9 } }); t.order('bring 5 stone')
    t.is(await t.cmd('bring', { player: 'P', block: 'stone', count: 5, last: true }), 'gave 5 cobblestone of 5 asked')
  },
  'planks from logs': async t => {
    t.world({ blocks: trees('spruce', 4) }); t.order('bring me 6 planks')
    t.is(await t.cmd('bring', { player: 'P', block: 'planks', count: 6, last: true }), 'gave 6 spruce_planks of 6 asked')
    t.is((await t.info()).inv, { spruce_planks: 2 })
  },
  'hunt brings only the new meat': async t => {
    t.world({ inv: { beef: 5 }, mobs: [['cow', 12, 'beef'], ['cow', 16, 'beef'], ['cow', 20, 'beef']] }); t.order('kill 2 cows and bring me their meat')
    t.is(await t.cmd('hunt', { target: 'cow', count: 2, player: 'P', last: true }), 'gave 4 beef'); await t.saysOnly('OK', 'Done')
    t.is((await t.info()).inv, { beef: 5 })
  },
  'hunt with too few animals': async t => {
    t.world({ mobs: [['pig', 12, 'porkchop']] }); t.order('kill 3 pigs and bring the meat')
    t.is(await t.cmd('hunt', { target: 'pig', count: 3, player: 'P', last: true }), 'gave 2 porkchop; only 1 of 3 pig found')
  },
  'attack several, none left': async t => {
    t.world({ mobs: [['sheep', 9], ['sheep', 11]] }); t.order('kill 2 sheep')
    t.is(await t.cmd('attack', { target: 'sheep', count: 2 }), '2 sheep defeated or gone')
    await t.cmd('attack', { target: 'sheep' }); await t.saysOnly('OK', "Can't find sheep.")
  },
  'players are never attacked': async t => {
    t.order('get rid of Q'); t.has(await t.cmd('attack', { target: 'Q' }), 'refused: players are never attacked'); await t.saysOnly(MSG.harm)
    t.has(await t.cmd('hunt', { target: 'Q', player: 'P', item: 'beef' }), 'refused')
    t.has(await t.cmd('attack', { target: 'player' }), 'refused'); t.chat('Q', '@claude kill P'); await sleep(50); t.is(t.said, [MSG.harm, MSG.harm])
  },
  'digging a build needs the yes of that player': async t => {
    t.world({ blocks: [[3, 64, 3, 'oak_planks']] })
    t.has(await t.cmd('dig', { x: 3, y: 64, z: 3, force: true, allowed: true }), 'protected:') // nobody to ask
    t.order('remove that block'); let r = t.cmd('dig', { x: 3, y: 64, z: 3, force: true })
    await sleep(100); t.chat('Q', 'yes'); await sleep(250); t.is((await t.info([3, 64, 3])).block, 'oak_planks')
    t.chat('P', 'no'); t.has(await r, 'did not allow it'); t.is((await t.info([3, 64, 3])).block, 'oak_planks'); t.is(await t.cmd('order'), 'none')
    t.order('remove that block'); r = t.cmd('dig', { x: 3, y: 64, z: 3, last: true }); await sleep(100); t.chat('P', '@claude yes'); t.is(await r, 'dug oak_planks')
    t.is((await t.info([3, 64, 3])).block, 'air')
  },
  'no answer means no': async t => {
    t.world({ blocks: [[3, 64, 3, 'oak_planks']] }); t.order('remove that block')
    t.has(await t.cmd('dig', { x: 3, y: 64, z: 3 }), 'did not allow it'); t.is((await t.info([3, 64, 3])).block, 'oak_planks')
  },
  'a tree grown from a sapling is not a build': async t => {
    t.world({ change: [[9, 64, 0, 'birch_sapling']] }); await sleep(30)
    t.world({ change: [66, 65, 64, 67, 68].map(y => [9, y, 0, 'birch_log']) }) // the trunk arrives in any order
    t.is(await t.cmd('check', { x: 9, y: 66, z: 0 }), 'free'); t.order('bring me 4 birch logs')
    t.is(await t.cmd('bring', { player: 'P', block: 'birch_log', count: 4, last: true }), 'gave 4 birch_log of 4 asked'); t.is(t.said.includes(MSG.protected), false)
  },
  'logs placed by hand stay protected, also next to a growing tree': async t => {
    t.world({ change: [[7, 64, 2, 'oak_log'], [9, 64, 0, 'birch_sapling'], [9, 65, 0, 'birch_log'], [9, 64, 0, 'birch_log']] })
    t.has(await t.cmd('check', { x: 7, y: 64, z: 2 }), 'player-placed block at 7,64,2')
    t.world({ change: [[5, 64, 5, 'birch_log'], [5, 65, 5, 'birch_log']] }); t.has(await t.cmd('check', { x: 5, y: 65, z: 5 }), 'player-placed')
  },
  'only protected blocks: asks, no means no': async t => {
    t.world({ change: [64, 65, 66].map(y => [9, y, 0, 'birch_log']) }); t.order('bring me 2 birch logs')
    const r = t.cmd('bring', { player: 'P', block: 'birch_log', count: 2, last: true }); await sleep(700); t.chat('P', 'no'); t.has(await r, 'did not allow it')
    t.is(t.said.filter(s => s !== 'OK'), [MSG.protected]); t.is((await t.info([9, 64, 0])).block, 'birch_log'); t.is(await t.cmd('order'), 'none')
  },
  'only protected blocks: yes allows the amount asked for': async t => {
    t.world({ change: [64, 65, 66].map(y => [9, y, 0, 'birch_log']) }); t.order('bring me 2 birch logs')
    const r = t.cmd('bring', { player: 'P', block: 'birch_log', count: 2, last: true }); await sleep(700); t.chat('P', 'yes'); t.is(await r, 'gave 2 birch_log of 2 asked')
    t.is(t.said.filter(s => s === MSG.protected).length, 1); t.is(t.said.at(-1), 'Done'); t.is([64, 65, 66].length - 2, 1)
    t.order('and 1 more'); const again = t.cmd('mine', { block: 'birch_log', count: 1 }); await sleep(700); t.is(t.said.filter(s => s === MSG.protected).length, 2); t.chat('P', 'no'); await again // a yes counts once
  },
  'free blocks are taken without asking, the rest only after a yes': async t => {
    t.world({ blocks: [[20, 64, 30, 'birch_log'], [20, 65, 30, 'birch_log']], change: [64, 65, 66].map(y => [9, y, 0, 'birch_log']) }); t.order('bring me 4 birch logs')
    const r = t.cmd('bring', { player: 'P', block: 'birch_log', count: 4, last: true }); await sleep(2600); t.chat('P', 'no'); t.is(await r, 'gave 2 birch_log of 4 asked')
    t.is((await t.info([9, 64, 0])).block, 'birch_log'); t.is(t.said.filter(s => s === MSG.protected).length, 1)
  },
  'a free block behind many protected ones is found': async t => {
    const wall = []; for (let y = 64; y < 74; y++) for (let x = 6; x < 15; x++) wall.push([x, y, 3, 'birch_log'])
    t.world({ blocks: [...wall, [10, 66, 4, 'glass'], [7, 66, 4, 'glass'], [13, 66, 4, 'glass'], [7, 71, 4, 'glass'], [10, 71, 4, 'glass'], [13, 71, 4, 'glass'], [40, 64, 0, 'birch_log']] }); t.order('bring me a birch log')
    t.is(await t.cmd('bring', { player: 'P', block: 'birch_log', count: 1, last: true }), 'gave 1 birch_log of 1 asked'); t.is((await t.info([40, 64, 0])).block, 'air'); t.is(t.said.includes(MSG.protected), false)
  },
  'house: asks, lists missing blocks, builds, protects': async t => {
    t.order('put up something to live in'); let r = t.cmd('house', { player: 'P' }); await sleep(100); t.is(t.said, [MSG.confirm]); t.chat('P', 'yes')
    t.has(await r, 'missing 71 cobblestone'); t.has(t.said.join('|'), 'I need 71 cobblestone.')
    t.world({ inv: { cobblestone: 80 } }); r = await t.cmd('house', { player: 'P', name: 'home', last: true }); t.has(r, 'home: placed 71'); t.is(t.said.filter(s => s === MSG.confirm).length, 1)
    t.has(await t.cmd('zones'), '(P)')
  },
  'confirmed in chat is not asked twice': async t => {
    t.world({ inv: { cobblestone: 80 } }); t.order('build me a house'); await sleep(50); t.is(t.said, [MSG.confirm]); t.chat('P', 'yes'); await sleep(50)
    t.has(await t.cmd('house', { player: 'P', last: true }), 'placed 71'); t.is(t.said.filter(s => s === MSG.confirm).length, 1)
  },
  'cancel: late commands are refused, a new order works': async t => {
    t.world({ blocks: row('dirt', 20), set: { digMs: 200 } }); t.order('bring me 10 dirt'); const r = t.cmd('bring', { player: 'P', block: 'dirt', count: 10 })
    await sleep(500); t.chat('P', '@cancel'); t.has(await r, 'cancelled'); t.has(await t.cmd('mine', { block: 'dirt', count: 1 }), 'refused: the player just stopped')
    t.world({ set: { digMs: 1 } }); t.order('get 1 dirt'); t.is(await t.cmd('mine', { block: 'dirt', count: 1, last: true }), 'mined 1/1 dirt')
  },
  'cancel while a question is open': async t => {
    t.world({ blocks: [[3, 64, 3, 'oak_planks']] }); t.order('remove that block'); const r = t.cmd('dig', { x: 3, y: 64, z: 3 })
    await sleep(100); t.chat('P', '@cancel'); t.has(await r, 'cancelled'); t.chat('P', 'yes'); await sleep(200); t.is((await t.info([3, 64, 3])).block, 'oak_planks')
  },
  'items not picked up': async t => {
    t.world({ inv: { bread: 2 }, set: { takes: false } }); t.order('give me bread')
    t.has(await t.cmd('give', { player: 'P', item: 'bread', count: 2, last: true }), 'did not pick up 2')
    t.has(t.said.join('|'), "but you haven't received them"); t.is(t.said.includes('Done'), false); t.is(await t.cmd('order'), 'none'); t.has(await t.cmd('drops'), '2 bread at')
  },
  'a fight in between does not change the amounts': async t => {
    t.world({ blocks: row('dirt', 20), set: { digMs: 150 } }); t.order('bring me 5 dirt'); const r = t.cmd('bring', { player: 'P', block: 'dirt', count: 5, last: true })
    await sleep(400); t.world({ mobs: [['zombie', 11, null, 'hostile']], hurt: true }); t.is(await r, 'gave 5 dirt of 5 asked'); t.is(t.got, { dirt: 5 }); t.has(await t.cmd('events', { n: 40 }), 'resuming bring')
  },
  'remember says Understood': async t => {
    t.order('remember this as camp'); t.has(await t.cmd('remember', { name: 'camp', player: 'P', last: true }), 'remembered camp'); await t.saysOnly('Understood'); t.is(await t.cmd('order'), 'none')
  },
  'deleting saved data asks first': async t => {
    await t.cmd('remember', { name: 'keep', player: 'P' }); t.order('drop the notes'); let r = t.cmd('forgetworld'); await sleep(100); t.chat('P', 'no'); t.has(await r, 'did not confirm'); t.has(await t.cmd('places'), 'keep')
    t.order('drop the notes'); r = t.cmd('forgetworld'); await sleep(100); t.chat('P', 'yes'); t.has(await r, 'deleted saved data'); t.is(await t.cmd('places'), 'no places')
  },
  'crafting names what is missing': async t => {
    t.world({ inv: { stick: 1 } }); t.order('make a torch'); await t.cmd('craft', { item: 'torch', count: 1 }); t.has(t.said.join('|'), 'I need 1 '); t.has(t.said.join('|'), 'coal')
    t.world({ inv: { stick: 1, coal: 1 } }); t.has(await t.cmd('craft', { item: 'torch', count: 1, last: true }), 'have 4')
  },
  'hungry: picks up food, asks when there is none': async t => {
    t.world({ set: { food: 3 } }); await sleep(400); t.is(t.said, [MSG.askFood]); t.world({ item: ['bread', 1] }); await sleep(900); t.has(await t.cmd('events', { n: 5 }), 'ate bread')
  },
  'a failed walk is tried again': async t => {
    t.world({ set: { failWalks: 1 } }); t.order('come'); t.is(await t.cmd('come', { player: 'P', last: true }), 'at P'); await t.saysOnly('Done')
  },
  'walking is impossible: Claude decides, nothing is said': async t => {
    t.world({ set: { failWalks: 99 } }); t.order('come'); const r = await t.cmd('come', { player: 'P', last: true }); t.has(r, 'No path'); t.is(r.includes('player told'), false); t.is(t.said.filter(s => s !== 'OK'), []); t.has(await t.cmd('order'), 'P: come')
  },
  'one order at a time': async t => {
    t.world({ blocks: row('dirt', 9), set: { digMs: 200 } }); t.order('bring 3 dirt'); const r = t.cmd('bring', { player: 'P', block: 'dirt', count: 3 }); await sleep(50); t.chat('Q', '@claude come'); await r
    t.has(t.said.join('|'), "Currently I'm working with P's task, sorry.")
  },
  'what wakes Claude': async t => {
    t.is(await t.events(), ''); t.chat('P', '@claude stop'); await sleep(50); t.is(await t.events(), '') // nothing was running
    t.order('come'); t.has(await t.events(), 'P: come'); t.chat('P', '!stop'); await sleep(50); t.has(await t.events(), '[stop]')
  },
  'walking goes around water and takes no long drops': async t => {
    t.world({ blocks: row('dirt', 3) }); t.order('bring me 1 dirt'); await t.cmd('bring', { player: 'P', block: 'dirt', count: 1, last: true })
    t.is((await t.info()).moves, { liquidCost: 40, maxDropDown: 3, infiniteLiquidDropdownDistance: false })
  },
  'a water order asks the swim question; yes lets it into water': async t => {
    t.order('kill 3 fish'); await t.saysOnly(MSG.swim); t.is(await t.events(), '')
    t.chat('P', 'yes'); await sleep(50); t.has(await t.events(), 'kill 3 fish (confirmed)')
    await t.cmd('walk', { blocks: 1 }); t.is((await t.info()).moves.liquidCost, 1)
  },
  'a water order, no: nothing happens': async t => {
    t.order('go to the river'); t.chat('P', 'no'); await sleep(80); t.is(await t.events(), ''); t.is(await t.cmd('order'), 'none')
  },
  'water mobs ask first, also when Claude picks them': async t => {
    t.world({ mobs: [['cod', 5, 'cod', 'water_creature']] }); t.order('kill that thing')
    const r = t.cmd('attack', { target: 'cod', last: true }); await sleep(150); t.has(t.said.join('|'), MSG.swim); t.chat('P', 'no')
    t.has(await r, '[player told]'); t.is(await t.cmd('order'), 'none')
  },
  'fell into water during a task: danger zone, gets out, goes on': async t => {
    t.world({ blocks: row('dirt', 6), set: { digMs: 250 } }); t.order('bring me 4 dirt')
    const r = t.cmd('bring', { player: 'P', block: 'dirt', count: 4, last: true }); await sleep(300)
    t.world({ set: { pos: [20, 62, 20], inWater: true, onGround: false } }); await sleep(500)
    const log = await t.cmd('events', { n: 40 }); t.has(log, '[danger] fell into the water during a task: avoiding 20 62 20'); t.has(log, 'swimming out')
    t.is((await t.info(null, [21, 62, 19])).cost, 60); t.is((await t.info(null, [30, 62, 20])).cost, 0)
    t.world({ set: { pos: [23, 64, 20], inWater: false, onGround: true } })
    t.has(await r, 'gave 4 dirt'); t.has(await t.cmd('events', { n: 40 }), 'get out ended: on dry land')
  },
  'in water while following a player: no reflex': async t => {
    t.order('follow me'); await t.cmd('follow', { player: 'P' }); t.world({ set: { inWater: true, onGround: false } }); await sleep(400)
    t.is((await t.cmd('events', { n: 40 })).includes('[danger]'), false)
  },
  'a fall during a task marks the edge it fell from': async t => {
    t.world({ blocks: row('dirt', 6), set: { digMs: 300 } }); t.order('bring me 3 dirt')
    const r = t.cmd('bring', { player: 'P', block: 'dirt', count: 3, last: true }); await sleep(200)
    t.world({ set: { pos: [40, 64, 0], onGround: true } }); await sleep(300); t.world({ set: { onGround: false, pos: [40.5, 60, 0.5] } }); await sleep(300); t.world({ set: { onGround: true, pos: [40.5, 58, 0.5] } }); await sleep(400)
    t.has(await t.cmd('events', { n: 40 }), '[danger] fell 6 blocks: avoiding 40 64 0'); t.is((await t.info(null, [41, 64, 0])).cost, 60)
    await r
  },
  'paths keep away from lava and the edges of deep holes': async t => {
    t.world({ blocks: [[5, 63, 0, 'lava'], [5, 63, 9, 'air'], [5, 62, 9, 'air'], [5, 61, 9, 'air'], [5, 60, 9, 'air'], [5, 63, 20, 'air'], [5, 62, 20, 'air']] }); await sleep(50)
    t.is([(await t.info(null, [4, 64, 0])).cost, (await t.info(null, [4, 64, 9])).cost, (await t.info(null, [4, 64, 20])).cost, (await t.info(null, [0, 64, 30])).cost], [30, 10, 0, 0])
  },
  'danger zones expire and are kept in the cache': async t => {
    const file = path.join(os.tmpdir(), `claudeflayer-dangers-${process.pid}.json`)
    const m = require('../lib/memory-manager')(file); const V = (x, y, z) => ({ x, y, z })
    m.addDanger({ kind: 'water', pos: [1, 2, 3], r: 2, minutes: 0.002, cost: 60 }); m.addDanger({ kind: 'fall', pos: [10, 2, 3], r: 2, minutes: 30, cost: 60 })
    t.is([m.dangerCost(V(2, 2, 3)), m.dangerCost(V(10, 3, 4)), m.dangerCost(V(20, 2, 3))], [60, 60, 0])
    await sleep(200); t.is(m.dangerCost(V(2, 2, 3)), 0); m.flush()
    const again = require('../lib/memory-manager')(file); t.is(again.dangers.map(z => z.kind), ['fall']); fs.rmSync(file, { force: true })
  },
  'chat filter': async t => {
    const { classify } = require('../static-configs/filter'); const k = m => classify(m, { players: ['Q'] })
    for (const [m, kind] of [['hello', 'ignore'], ['@claude thanks', 'ignore'], ['@claude stop following me', 'stop'], ['@cancel', 'cancel'], ['@claude kill Q', 'reject'], ['@claude whats 1+1?', 'reject'], ['@claude build a house', 'confirm'], ['@claude kill 3 ships', 'order'], ['@claude kill 3 fish', 'confirm'], ['@claude go to the river', 'confirm'], ['@claude bring me 5 wood', 'order']]) t.is(`${m}: ${k(m).kind}`, `${m}: ${kind}`)
  }
}

async function runCase (name, fn, port) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claudeflayer-test-'))
  for (const d of ['dependencies', 'lib', 'metadata', 'optimization', 'static-configs']) fs.cpSync(path.join(ROOT, d), path.join(dir, d), { recursive: true })
  fs.mkdirSync(path.join(dir, 'cache')); fs.symlinkSync(fs.realpathSync(path.join(ROOT, 'cache', 'shared')), path.join(dir, 'cache', 'shared'), 'junction')
  const edit = (f, pairs) => { const p = path.join(dir, f); let s = fs.readFileSync(p, 'utf8'); for (const [a, b] of pairs) { if (!s.includes(a)) throw new Error(`test.js: "${a}" not in ${f}`); s = s.replace(a, b) } fs.writeFileSync(p, s) }
  edit('metadata/metadata.json', [['"port": 3000', `"port": ${port}`], ['"minIntervalMs": 1100', '"minIntervalMs": 10'], ['"confirmWindowSec": 120', '"confirmWindowSec": 1.5']]) // only the waiting is shorter
  edit('optimization/items/settings.js', [['[3000, 5000, 5000, 5000]', '[400, 400, 400, 400]']])
  edit('optimization/movement/settings.js', [['lookMs: 700', 'lookMs: 5']])
  edit('static-configs/bot.js', [['Date.now() - lastSaid.t < 5000', 'Date.now() - lastSaid.t < 5']])
  const bot = fork(path.join(dir, 'static-configs', 'bot.js'), ['localhost', '1', 'Bot'], { execArgv: ['-r', path.join(dir, 'dependencies', 'test-world.js')], silent: true })
  let output = ''; bot.stdout.on('data', d => { output += d }); bot.stderr.on('data', d => { output += d })
  const problems = []; const t = { said: [], got: {} }; let info = null
  bot.on('message', m => { if (m.said) t.said.push(m.said); if (m.got) t.got[m.got] = (t.got[m.got] || 0) + m.n; if (m.inv) info(m) })
  const http1 = (method, p, body) => new Promise((resolve, reject) => { const r = http.request({ host: '127.0.0.1', port, path: p, method }, res => { let o = ''; res.on('data', c => { o += c }); res.on('end', () => resolve(o)) }); r.on('error', reject); r.end(body) })
  Object.assign(t, {
    world: m => bot.send(m), chat: (who, text) => bot.send({ chat: [who, text] }), order: text => t.chat('P', `@claude ${text}`),
    cmd: async (cmd, args = {}) => { await sleep(40); const r = await http1('POST', '/cmd', JSON.stringify({ cmd, args, wait: 30 })); await sleep(60); return r }, // chat lines follow a moment after the result
    info: (block, cost) => new Promise(resolve => { info = resolve; bot.send({ ask: { block, cost } }) }),
    events: async () => { const e = await http1('GET', '/wait?timeout=0.1'); return e.startsWith('timeout') ? '' : e },
    is: (a, b) => { if (JSON.stringify(a) !== JSON.stringify(b)) problems.push(`expected ${JSON.stringify(b)}\n      got      ${JSON.stringify(a)}`) },
    has: (a, b) => { if (!String(a).includes(b)) problems.push(`expected ...${b}...\n      got      ${a}`) },
    saysOnly: async (...texts) => { await sleep(60); t.is(t.said, texts) }
  })
  try {
    for (let i = 0; i < 100 && !output.includes('[spawn]'); i++) await sleep(50)
    if (!output.includes('[spawn]')) throw new Error('the bot did not start')
    await fn(t)
    if (/\[error\]|TypeError|ReferenceError/.test(output)) problems.push('error in the bot log')
  } catch (e) { problems.push(e.stack) }
  bot.kill('SIGKILL')
  fs.rmSync(dir, { recursive: true, force: true })
  console.log(`${problems.length ? 'FAIL' : 'ok  '} ${name}${problems.map(p => `\n      ${p}`).join('')}${problems.length ? `\n      --- log\n      ${output.trim().split('\n').slice(-14).join('\n      ')}` : ''}`)
  return !problems.length
}

async function main () {
  const todo = Object.entries(CASES).filter(([n]) => n.includes(process.argv[2] || ''))
  let next = 0; let passed = 0
  await Promise.all(Array.from({ length: 7 }, async () => { while (next < todo.length) { const i = next++; if (await runCase(...todo[i], 3100 + i)) passed++ } }))
  console.log(`${passed} of ${todo.length} passed`)
  process.exitCode = passed === todo.length ? 0 : 1
}
main()
