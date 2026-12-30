'use strict'
// Runs the real bot code in a simulated world (test-world.js) and checks what it does and says. No server needed and the
// project's own data is not touched: everything happens in a temporary copy. Usage: node tests/test.js [name part]
// Faster, side by side: TEST_PORT=3100 node tests/test.js --part=1/3   TEST_PORT=3600 ... --part=2/3   TEST_PORT=4100 ... --part=3/3
const fs = require('fs')
const os = require('os')
const path = require('path')
const http = require('http')
const { fork } = require('child_process')

const ROOT = path.join(__dirname, '..')
const PORT = Number(process.env.TEST_PORT) || 3100 // two runs at the same time need different ports
const TASKS = new Set(['bring', 'mine', 'dig', 'give', 'collect', 'craft', 'deposit', 'withdraw', 'place', 'build', 'house', 'attack', 'hunt', 'goto', 'come', 'follow', 'climb', 'stairs', 'walk', 'remember', 'forgetworld', 'board', 'leave'])
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const MSG = require('../src/config/metadata.json').messages
const trees = (kind, n, x = 10) => Array.from({ length: n }, (_, i) => [x, 64 + i, 3, `${kind}_log`])
const row = (name, n) => Array.from({ length: n }, (_, i) => [10 + i, 63, 5, name])

// Each case gets t: { order, chat, cmd, world, said, got, info, events } and returns nothing; t.is(actual, expected) checks.
const cell = []; for (let x = -1; x <= 1; x++) for (let y = 63; y <= 66; y++) for (let z = -1; z <= 1; z++) if (x || z || y === 63 || y === 66) cell.push([x, y, z, 'bedrock']) // shut in where it starts: no way out at all
const rock = []; for (let x = 18; x <= 24; x++) for (let y = 68; y <= 72; y++) for (let z = 18; z <= 22; z++) rock.push([x, y, z, 'stone']) // around the two pools under a ceiling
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
  'a stack of wood without an axe: by hand, without a question': async t => {
    t.world({ blocks: Array.from({ length: 70 }, (_, i) => [10 + i % 10, 64, 3 + Math.floor(i / 10), 'oak_log']) }); t.ask('bring me a stack of wood'); await sleep(500)
    await t.idle(60000); t.is(t.got.oak_log, 64); await t.saysOnly('OK', 'Done'); t.is(await t.events(), '')
  },
  'nothing found': async t => {
    t.order('bring me clay'); t.has(await t.cmd('bring', { player: 'P', block: 'clay', count: 2, last: true }), 'no clay_ball to bring')
    await t.saysOnly('OK', "Can't find clay."); t.is(await t.cmd('order'), 'none')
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
    t.world({ inv: { beef: 5 }, mobs: [['cow', 12, 'beef'], ['cow', 16, 'beef'], ['cow', 20, 'beef']] }); t.order('bring me the meat of 2 cows')
    t.is(await t.cmd('hunt', { target: 'cow', count: 2, player: 'P', last: true }), 'gave 4 beef'); await t.saysOnly('OK', 'Done')
    t.is((await t.info()).inv, { beef: 5 })
  },
  'a mob it cannot get to is left for another one': async t => {
    t.world({ reset: true, inv: { stone_sword: 1 }, mobs: [['cow', 8, 'beef', true], ['cow', 20, 'beef']] }); t.order('kill a cow') // the near one is fenced in
    t.has(await t.cmd('attack', { target: 'cow', count: 1, last: true }), '1 cow defeated'); t.has(await t.cmd('events', { n: 30 }), 'could not get to the cow')
    t.world({ reset: true, inv: { stone_sword: 1 }, mobs: [['cow', 8, 'beef', true]] }); t.order('kill another cow')
    t.has(await t.cmd('attack', { target: 'cow', count: 1, last: true }), 'could not get to any cow')
  },
  'hunt with too few animals': async t => {
    t.world({ mobs: [['pig', 12, 'porkchop']] }); t.order('bring me the meat of 3 pigs')
    t.is(await t.cmd('hunt', { target: 'pig', count: 3, player: 'P', last: true }), 'gave 2 porkchop; no more pig found after 1')
  },
  'attack several, none left': async t => {
    t.world({ mobs: [['sheep', 9], ['sheep', 11]] }); t.order('kill 2 sheep')
    t.is(await t.cmd('attack', { target: 'sheep', count: 2 }), '2 sheep defeated or gone')
    t.said.length = 0; t.order('kill one more sheep'); await t.cmd('attack', { target: 'sheep' }); await t.idle(); await t.saysOnly('OK', "Can't find sheep.")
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
    await t.asked('protected'); t.chat('Q', 'yes'); await sleep(250); t.is((await t.info([3, 64, 3])).block, 'oak_planks')
    t.chat('P', 'no'); t.has(await r, 'did not allow it'); t.is((await t.info([3, 64, 3])).block, 'oak_planks'); t.is(await t.cmd('order'), 'none')
    t.order('remove that block'); r = t.cmd('dig', { x: 3, y: 64, z: 3, last: true }); await t.asked('protected', 2); t.chat('P', '@claude yes'); t.is(await r, 'dug oak_planks')
    t.is((await t.info([3, 64, 3])).block, 'air')
  },
  'no answer cancels the order': async t => {
    t.world({ blocks: [[3, 64, 3, 'oak_planks']] }); t.order('remove that block')
    t.has(await t.cmd('dig', { x: 3, y: 64, z: 3 }), 'no answer'); t.is((await t.info([3, 64, 3])).block, 'oak_planks')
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
    const r = t.cmd('bring', { player: 'P', block: 'birch_log', count: 2, last: true }); await t.asked('protected'); t.chat('P', 'no'); t.has(await r, 'did not allow it')
    t.is(t.said.filter(s => s !== 'OK'), [MSG.protected]); t.is((await t.info([9, 64, 0])).block, 'birch_log'); t.is(await t.cmd('order'), 'none')
  },
  'only protected blocks: yes allows the amount asked for': async t => {
    t.world({ change: [64, 65, 66].map(y => [9, y, 0, 'birch_log']) }); t.order('bring me 2 birch logs')
    const r = t.cmd('bring', { player: 'P', block: 'birch_log', count: 2, last: true }); await t.asked('protected'); t.chat('P', 'yes'); t.is(await r, 'gave 2 birch_log of 2 asked')
    t.is(t.said.filter(s => s === MSG.protected).length, 1); t.is(t.said.at(-1), 'Done'); t.is([64, 65, 66].length - 2, 1)
    t.order('and 1 more'); const again = t.cmd('mine', { block: 'birch_log', count: 1 }); await t.asked('protected', 2); t.is(t.said.filter(s => s === MSG.protected).length, 2); t.chat('P', 'no'); await again // a yes counts once
  },
  'free blocks are taken without asking, the rest only after a yes': async t => {
    t.world({ blocks: [[20, 64, 30, 'birch_log'], [20, 65, 30, 'birch_log']], change: [64, 65, 66].map(y => [9, y, 0, 'birch_log']) }); t.order('bring me 4 birch logs')
    const r = t.cmd('bring', { player: 'P', block: 'birch_log', count: 4, last: true }); await t.asked('protected')
    t.chat('P', 'no'); t.is(await r, 'gave 2 birch_log of 4 asked')
    t.is((await t.info([9, 64, 0])).block, 'birch_log'); t.is(t.said.filter(s => s === MSG.protected).length, 1)
  },
  'a free block behind many protected ones is found': async t => {
    const wall = []; for (let y = 64; y < 74; y++) for (let x = 6; x < 15; x++) wall.push([x, y, 3, 'birch_log'])
    t.world({ blocks: [...wall, [10, 66, 4, 'glass'], [7, 66, 4, 'glass'], [13, 66, 4, 'glass'], [7, 71, 4, 'glass'], [10, 71, 4, 'glass'], [13, 71, 4, 'glass'], [40, 64, 0, 'birch_log']] }); t.order('bring me a birch log')
    t.is(await t.cmd('bring', { player: 'P', block: 'birch_log', count: 1, last: true }), 'gave 1 birch_log of 1 asked'); t.is((await t.info([40, 64, 0])).block, 'air'); t.is(t.said.includes(MSG.protected), false)
  },
  'house: asks, lists missing blocks, builds, protects': async t => {
    t.order('put up something to live in'); let r = t.cmd('house', { player: 'P' }); await t.asked('confirm'); t.is(t.said, [MSG.confirm]); t.chat('P', 'yes')
    t.has(await r, 'missing 71 cobblestone'); t.has(t.said.join('|'), 'I need 71 cobblestone.')
    t.world({ inv: { cobblestone: 80 } }); r = await t.cmd('house', { player: 'P', name: 'home', last: true }); t.has(r, 'home: placed 71'); t.is(t.said.filter(s => s === MSG.confirm).length, 1)
    t.has(await t.cmd('zones'), '(P)')
  },
  'confirmed in chat is not asked twice': async t => {
    t.world({ inv: { cobblestone: 80 } }); t.order('build me a house'); await t.asked('confirm'); t.is(t.said, [MSG.confirm]); t.chat('P', 'yes'); await sleep(50)
    t.has(await t.cmd('house', { player: 'P', last: true }), 'placed 71'); t.is(t.said.filter(s => s === MSG.confirm).length, 1)
  },
  'cancel: late commands are refused, a new order works': async t => {
    t.world({ blocks: row('dirt', 20), set: { digMs: 200 } }); t.order('bring me 10 dirt'); const r = t.cmd('bring', { player: 'P', block: 'dirt', count: 10 })
    await sleep(500); t.chat('P', '@cancel'); t.has(await r, 'cancelled'); t.has(await t.cmd('mine', { block: 'dirt', count: 1 }), 'refused: the player just stopped')
    t.world({ set: { digMs: 1 } }); t.order('get 1 dirt'); t.is(await t.cmd('mine', { block: 'dirt', count: 1, last: true }), 'mined 1/1 dirt')
  },
  'cancel while a question is open': async t => {
    t.world({ blocks: [[3, 64, 3, 'oak_planks']] }); t.order('remove that block'); const r = t.cmd('dig', { x: 3, y: 64, z: 3 })
    await t.asked('protected'); t.chat('P', '@cancel'); t.has(await r, 'cancelled'); t.chat('P', 'yes'); await sleep(200); t.is((await t.info([3, 64, 3])).block, 'oak_planks')
  },
  'items not picked up': async t => {
    t.world({ inv: { bread: 2 }, set: { takes: false } }); t.order('give me bread')
    t.has(await t.cmd('give', { player: 'P', item: 'bread', count: 2, last: true }), 'did not pick up 2')
    t.has(t.said.join('|'), "but you haven't received them"); t.is(t.said.includes('Done'), false); t.is(await t.cmd('order'), 'none'); t.has(await t.cmd('drops'), '2 bread at')
  },
  'a fight in between does not change the amounts': async t => {
    t.world({ blocks: row('dirt', 20), set: { digMs: 150 } }); t.order('bring me 5 dirt'); const r = t.cmd('bring', { player: 'P', block: 'dirt', count: 5, last: true })
    await sleep(400); t.world({ mobs: [['zombie', 11]], hurt: true }); t.is(await r, 'gave 5 dirt of 5 asked'); t.is(t.got, { dirt: 5 }); t.has(await t.cmd('events', { n: 40 }), 'resuming bring')
  },
  'remember says Understood': async t => {
    t.order('remember this as camp'); t.has(await t.cmd('remember', { name: 'camp', player: 'P', last: true }), 'remembered camp'); await t.saysOnly('Understood'); t.is(await t.cmd('order'), 'none')
  },
  'deleting saved data asks first': async t => {
    await t.cmd('remember', { name: 'keep', player: 'P' }); t.order('drop the notes'); let r = t.cmd('forgetworld'); await t.asked('confirm'); t.chat('P', 'no'); t.has(await r, 'did not confirm'); t.has(await t.cmd('places'), 'keep')
    t.order('drop the notes'); r = t.cmd('forgetworld'); await t.asked('confirm', 2); t.chat('P', 'yes'); t.has(await r, 'deleted saved data'); t.is(await t.cmd('places'), 'no places')
  },
  'a build with blocks it could not place is not "Done"': async t => {
    t.world({ inv: { cobblestone: 3 }, blocks: [[3, 64, 0, 'stone']] }); t.order('build a small wall next to me'); t.said.length = 0
    t.has(await t.cmd('build', { blocks: [[2, 64, 0], [3, 64, 0], [4, 64, 0]], item: 'cobblestone', last: true }), 'failed 1')
    await sleep(100); t.is(t.said.includes(MSG.done), false); t.has(t.said.join('|'), 'I could only get 2 of 3')
  },
  'a build with coordinates that are not numbers is refused': async t => {
    t.world({ inv: { cobblestone: 2 } }); t.order('build a small floor')
    t.has(await t.cmd('build', { blocks: [[2, 64, 0], [3, 64, '{PZ+-1}']], item: 'cobblestone', last: true }), 'with numbers')
  },
  'a block in an unloaded chunk on the path does not crash the bot': async t => {
    t.world({ set: { unloadedDig: true } }); t.order('come here'); await t.cmd('come', { player: 'P' }).catch(() => {}); await sleep(100)
    t.is(await t.cmd('order'), 'none') // still answering
  },
  'no sword sweep when a player stands next to the target': async t => {
    t.world({ reset: true, inv: { stone_sword: 1, stone_axe: 1 }, mobs: [['zombie', 6]] }); t.order('kill the zombie') // P stands at x=5
    await t.cmd('attack', { target: 'zombie', last: true }); t.is((await t.info()).hits.includes('stone_sword'), false)
    t.world({ reset: true, inv: { stone_sword: 1 }, mobs: [['zombie', 6]] }); t.ask('kill the zombie'); await t.idle(); t.is((await t.info()).hits, ['hand'])
    t.world({ reset: true, inv: { stone_sword: 1 }, mobs: [['zombie', 20]] }); t.ask('kill the zombie') // nobody near it: the sword
    await t.idle(); t.is((await t.info()).hits, ['stone_sword'])
  },
  'a craft whose result stayed in the crafting grid is done again': async t => {
    t.world({ inv: { coal: 2, stick: 4 }, set: { stuckCraft: 1 } }); t.order('make me 8 torches')
    t.has(await t.cmd('craft', { item: 'torch', count: 8 }), 'have 8'); t.is((await t.info()).inv.coal || 0, 0)
  },
  'no chest named: the nearest one with room; a full one is left for the next': async t => {
    t.world({ reset: true, inv: { dirt: 5, stone_pickaxe: 1 }, blocks: [[2, 64, 0, 'chest'], [4, 64, 0, 'chest']], set: { fullChests: [[2, 64, 0]] } }); t.order('put the dirt in a chest')
    t.has(await t.cmd('deposit', { item: 'dirt', last: true }), 'deposited 5 dirt'); t.is((await t.info()).chests, { '4,64,0': { dirt: 5 } })
    t.world({ reset: true, inv: { dirt: 5 }, blocks: [[2, 64, 0, 'chest']], set: { fullChests: [[2, 64, 0]] } }); t.order('put the dirt in a chest')
    t.has(await t.cmd('deposit', { item: 'dirt', last: true }), 'chests are full')
  },
  'my base: asks where it is once, saves it and uses it after': async t => {
    t.world({ reset: true, inv: { dirt: 5 }, blocks: [[12, 64, 0, 'chest'], [11, 64, 3, 'oak_door']] }); t.order('put the items to a chest in my base'); t.said.length = 0
    const r = t.cmd('deposit', { item: 'dirt', place: 'base', last: true })
    for (let i = 0; i < 20 && !t.said.includes(MSG.whereBase); i++) await sleep(100)
    t.has(t.said.join('|'), MSG.whereBase); t.chat('P', '10 64 0')
    t.has(await r, 'deposited 5 dirt'); t.is((await t.info()).chests, { '12,64,0': { dirt: 5 } })
    t.has(await t.cmd('places'), 'base of P: 10,64,0 - 1 chest, 1 door')
    t.world({ inv: { dirt: 2 } }); t.order('put the dirt in a chest in my base'); t.said.length = 0
    t.has(await t.cmd('deposit', { item: 'dirt', place: 'my base', last: true }), 'deposited 2 dirt'); t.is(t.said.includes(MSG.whereBase), false)
  },
  'my base: no answer ends the order; a saved house of the player is used without asking': async t => {
    t.world({ reset: true, inv: { dirt: 5 } }); t.order('go to my base'); t.said.length = 0
    await t.cmd('goto', { place: 'base', last: true }).catch(() => {}); await sleep(200)
    t.has(t.said.join('|'), MSG.noAnswer); t.is(await t.cmd('order'), 'none')
    await t.cmd('remember', { name: 'P house', x: 30, y: 64, z: 0, owner: 'P' }); t.order('go to my base'); t.said.length = 0
    t.has(await t.cmd('goto', { place: 'base', player: 'P', last: true }), 'at the base of P'); t.is(t.said.includes(MSG.whereBase), false)
  },
  'something missing that cannot be dug: the agent hears it, the chat does not': async t => {
    t.world({ inv: { oak_planks: 6, crafting_table: 1 } }); t.order('make a bookshelf'); t.has(await t.cmd('craft', { item: 'bookshelf', count: 1 }), 'missing 3 book'); await sleep(700); t.is(t.said.filter(m => /need/i.test(m)), [])
    t.has(await t.events(), '[problem] #1 P: make a bookshelf'); t.world({ inv: { oak_planks: 6, book: 3, crafting_table: 1 } }); t.has(await t.cmd('craft', { item: 'bookshelf', count: 1 }), 'have 1'); t.is(t.said.at(-1), 'Done')
  },
  'an axe from nothing: wood, planks, sticks and table by itself, only OK and Done in the chat': async t => {
    t.world({ blocks: trees('birch', 5) }); t.order('craft an axe for you')
    t.has(await t.cmd('craft', { item: 'wooden_axe', last: true }), 'crafted wooden_axe; have 1'); await t.saysOnly('OK', 'Done')
    const inv = (await t.info()).inv; t.is([inv.wooden_axe, inv.crafting_table], [1, 1]) // the table is taken along
    t.is(await t.cmd('findblock', { block: 'crafting_table' }), 'no crafting_table within 80')
  },
  'a table that stands there is used and left; a kind of wood is kept': async t => {
    t.world({ inv: { oak_log: 9 }, blocks: [[4, 64, 0, 'crafting_table'], ...trees('oak', 2, 6), ...trees('birch', 5)] }); t.order('craft a birch door')
    t.has(await t.cmd('craft', { item: 'birch_door', count: 1, last: true }), 'crafted birch_door'); t.is((await t.info([4, 64, 0])).block, 'crafting_table')
    t.is((await t.info()).inv.oak_log, 9)
  },
  'diamond things: the player is asked first, once': async t => {
    t.order('craft a diamond sword'); await sleep(150); await t.saysOnly(MSG.confirm); t.is(await t.events(), '')
    t.chat('P', 'yes'); await sleep(50); t.has(await t.events(), '(confirmed)'); t.world({ inv: { diamond: 2, oak_log: 2 } })
    t.has(await t.cmd('craft', { item: 'diamond_sword', last: true }), 'crafted diamond_sword'); t.is(t.said.filter(m => m === MSG.confirm).length, 1); t.is(t.said.filter(m => /need/i.test(m)), [])
    t.order('craft your best sword'); t.said.length = 0; const r = t.cmd('craft', { item: 'diamond_sword', last: true }); await sleep(200)
    t.has(t.said.join('|'), MSG.confirm); t.chat('P', 'no'); t.has(await r, 'did not confirm')
  },
  'count is items, not recipe runs: 8 torches use 2 coal and 2 sticks': async t => {
    t.world({ inv: { stick: 2, coal: 2 } }); t.order('make me 8 torches'); t.has(await t.cmd('craft', { item: 'torch', count: 8, last: true }), 'have 8')
    t.world({ inv: { stick: 2, coal: 1 }, blocks: [...trees('oak', 4), [6, 64, 9, 'coal_ore']] }); t.ask('make me 8 torches'); await t.idle(); t.is(t.got, { torch: 8 }) // the coal for the rest is dug, with a pickaxe it makes for it
  },
  'hungry: picks up food, asks when there is none': async t => {
    t.world({ set: { food: 3 } }); await sleep(400); t.is(t.said, [MSG.askFood]); t.world({ item: ['bread', 1] }); await sleep(900); t.has(await t.cmd('events', { n: 5 }), 'ate bread')
  },
  'a failed walk is tried again': async t => {
    t.world({ set: { failWalks: 1 } }); t.order('come'); t.is(await t.cmd('come', { player: 'P', last: true }), 'at P'); await t.saysOnly('OK', 'Done')
  },
  'walking is impossible: Claude decides, nothing is said': async t => {
    t.world({ blocks: cell, set: { failWalks: 99 } }); t.order('come'); const r = await t.cmd('come', { player: 'P', last: true }); t.has(r, 'No path'); t.is(r.includes('player told'), false); t.is(t.said.filter(s => s !== 'OK'), []); t.has(await t.cmd('order'), 'P: come')
  },
  'orders wait in a queue, one after the other, whoever gave them': async t => {
    t.world({ blocks: [...row('dirt', 9), ...trees('oak', 3)], set: { digMs: 150 } }); t.ask('bring me 3 dirt'); await sleep(100); t.chat('Q', '@claude come here'); t.ask('bring me 2 wood'); await sleep(150)
    t.is((await t.cmd('queue')).split('\n').map(l => l.split(' ').slice(0, 2).join(' ')), ['#1 running', '#2 planned', '#3 planned']) // the next ones are planned while the first runs
    await t.idle(); t.is(t.got, { dirt: 3, oak_log: 2 }); t.is(t.said.filter(s => s !== 'OK').sort(), ['Done', 'Done', 'Done', 'your order is queued', 'your order is queued']); t.is(await t.events(), '')
  },
  'what wakes Claude': async t => {
    t.is(await t.events(), ''); t.chat('P', '@claude stop'); await sleep(50); t.is(await t.events(), '') // nothing was running
    t.order('come'); await sleep(50); t.has(await t.events(), 'P: come'); t.chat('P', '!stop'); await sleep(50); t.has(await t.events(), '[stop]')
  },
  'walking stays out of water when the way round is as quick, and takes no long drops': async t => {
    t.world({ blocks: row('dirt', 3) }); t.order('bring me 1 dirt'); await t.cmd('bring', { player: 'P', block: 'dirt', count: 1, last: true })
    t.is((await t.info()).moves, { liquidCost: 2, maxDropDown: 3, infiniteLiquidDropdownDistance: false })
  },
  'a water order asks the swim question; yes lets it into water': async t => {
    t.order('kill 3 fish'); await t.asked('swim'); await t.saysOnly(MSG.swim); t.is(await t.events(), '')
    t.chat('P', 'yes'); await sleep(50); t.has(await t.events(), '(confirmed)')
    const r = t.cmd('look', { player: 'P' }); await r; await t.cmd('plan', { id: 1, steps: [{ cmd: 'follow' }] }); await sleep(300); t.is((await t.info()).moves.liquidCost, 1)
  },
  'a water order, no: nothing happens': async t => {
    t.order('go to the river'); await t.asked('swim'); t.chat('P', 'no'); await sleep(80); t.is(await t.events(), ''); t.is(await t.cmd('order'), 'none')
  },
  'water mobs ask first, also when Claude picks them': async t => {
    t.world({ mobs: [['cod', 5, 'cod', 'water_creature']] }); t.order('kill that thing')
    const r = t.cmd('attack', { target: 'cod', last: true }); await sleep(150); t.has(t.said.join('|'), MSG.swim); t.chat('P', 'no')
    t.has(await r, 'did not want'); t.is(await t.cmd('order'), 'none')
  },
  'fell into water during a task: danger zone, gets out, goes on': async t => {
    t.world({ blocks: row('dirt', 6), set: { digMs: 2000 } }); t.order('bring me 4 dirt')
    const r = t.cmd('bring', { player: 'P', block: 'dirt', count: 4, last: true }); await t.digging()
    t.world({ set: { pos: [20, 62, 20], inWater: true, onGround: false } }); await sleep(500)
    const log = await t.cmd('events', { n: 40 }); t.has(log, '[danger] fell into the water during a task: avoiding 20 62 20'); t.has(log, 'swimming out')
    t.is((await t.info(null, [21, 62, 19])).cost, 60); t.is((await t.info(null, [30, 62, 20])).cost, 0)
    t.world({ set: { pos: [23, 64, 20], inWater: false, onGround: true } })
    t.has(await r, 'gave 4 dirt'); t.has(await t.cmd('events', { n: 40 }), 'get out ended: on dry land')
  },
  'mining takes the dry block, not the one under water': async t => {
    t.world({ inv: { stone_pickaxe: 1 }, blocks: [[2, 62, 0, 'stone'], [2, 63, 0, 'water'], [12, 62, 0, 'stone']] }); t.order('get 1 stone')
    t.is(await t.cmd('mine', { block: 'stone', count: 1, last: true }), 'mined 1/1 stone')
    t.is((await t.info([2, 62, 0])).block, 'stone'); t.is((await t.info([12, 62, 0])).block, 'air')
  },
  'only blocks under water: asks the swim question before any work; no ends the order': async t => {
    const world = { reset: true, inv: { stone_pickaxe: 1 }, blocks: [[2, 62, 0, 'stone'], [2, 63, 0, 'water']] }
    t.world(world); t.order('get 1 stone')
    const r = t.cmd('mine', { block: 'stone', count: 1, last: true })
    for (let i = 0; i < 10 && !t.said.includes(MSG.swim); i++) await sleep(100)
    t.has(t.said.join('|'), MSG.swim); t.is((await t.cmd('events', { n: 40 })).includes('looking further'), false); t.chat('P', 'no')
    t.has(await r, 'did not want'); t.is((await t.info([2, 62, 0])).block, 'stone'); t.is(await t.cmd('order'), 'none')
    t.world(world); t.order('get 1 stone')
    t.said.length = 0; const y = t.cmd('mine', { block: 'stone', count: 1, last: true })
    for (let i = 0; i < 10 && !t.said.includes(MSG.swim); i++) await sleep(100) // answers only once asked
    t.has(t.said.join('|'), MSG.swim); t.chat('P', 'yes')
    // yes allows swimming, but stone is dug by staircase, and that never opens a block water would flood in (skills.js staircases)
    t.has(await y, 'no unprotected stone'); t.is((await t.info([2, 62, 0])).block, 'stone'); t.is(t.said.filter(m => m === MSG.swim).length, 1)
  },
  'the rest lies under water: not asked in the middle of the work, left alone': async t => {
    t.world({ blocks: [[10, 63, 5, 'clay'], [2, 62, 0, 'clay'], [2, 63, 0, 'water']] }); t.order('get 2 clay')
    t.has(await t.cmd('mine', { block: 'clay', count: 2, last: true }), 'mined 1/2 clay')
    t.is(t.said.includes(MSG.swim), false); t.is((await t.info([2, 62, 0])).block, 'clay')
  },
  'cannot surface by jumping (under a ledge): swims out to dry land instead': async t => {
    t.world({ blocks: [[3, 63, 0, 'dirt']], set: { pos: [0, 55, 0], inWater: true, onGround: false, oxygen: 6 } }); await sleep(3500)
    const log = await t.cmd('events', { n: 40 }); t.has(log, 'low air (6)'); t.has(log, 'could not surface'); t.has(log, 'swimming out')
    t.world({ set: { pos: [3, 64, 0], inWater: false, onGround: true, oxygen: 20 } }); await sleep(500)
    t.has(await t.cmd('events', { n: 40 }), 'get out ended: on dry land')
  },
  'swimming out of deep water: low air comes first (surfaces, then goes on)': async t => {
    t.world({ blocks: row('dirt', 6), set: { digMs: 300 } }); t.order('bring me 4 dirt')
    const r = t.cmd('bring', { player: 'P', block: 'dirt', count: 4, last: true }); await sleep(300)
    t.world({ set: { pos: [20, 58, 20], inWater: true, onGround: false } }); await sleep(400)
    t.world({ set: { oxygen: 5 } }); await sleep(400)
    t.has(await t.cmd('events', { n: 40 }), 'low air (5) while swimming out: surfacing first')
    t.world({ set: { oxygen: 20 } }); await sleep(400); t.has(await t.cmd('events', { n: 40 }), 'breathing again, swimming on')
    t.world({ set: { pos: [23, 64, 20], inWater: false, onGround: true } }); t.has(await r, 'gave 4 dirt')
  },
  'low air in a cave, kelp around: kelp is water too, cave air is air': async t => {
    const pool = [...rock, [20, 70, 20, 'water'], [20, 71, 20, 'water'], [20, 72, 20, 'stone'], [21, 70, 20, 'water'], [21, 71, 20, 'water'], [21, 72, 20, 'stone'], [22, 70, 20, 'kelp_plant'], [22, 71, 20, 'kelp'], [22, 72, 20, 'cave_air']]
    t.world({ reset: true, blocks: [...row('dirt', 6), ...pool], set: { digMs: 2000 } }); t.order('bring me 4 dirt')
    const r = t.cmd('bring', { player: 'P', block: 'dirt', count: 4, last: true }); await t.digging()
    t.world({ set: { pos: [20, 70, 20], inWater: true, onGround: false } }); await sleep(400)
    t.world({ set: { oxygen: 5 } }); await sleep(3200)
    t.has(await t.cmd('events', { n: 40 }), 'swimming 3 blocks to the air')
    t.world({ set: { oxygen: 20, pos: [23, 64, 20], inWater: false, onGround: true } }); t.has(await r, 'gave 4 dirt')
  },
  'low air under a block (leaves, an overhang): swims to water open to the sky': async t => {
    const pool = [...rock, [20, 70, 20, 'water'], [20, 71, 20, 'water'], [20, 72, 20, 'stone'], [21, 70, 20, 'water'], [21, 71, 20, 'water'], [21, 72, 20, 'stone'], [22, 70, 20, 'water'], [22, 71, 20, 'water'], [22, 72, 20, 'air']]
    t.world({ blocks: [...row('dirt', 6), ...pool], set: { digMs: 2000 } }); t.order('bring me 4 dirt')
    const r = t.cmd('bring', { player: 'P', block: 'dirt', count: 4, last: true }); await t.digging()
    t.world({ set: { pos: [20, 70, 20], inWater: true, onGround: false } }); await sleep(400)
    t.world({ set: { oxygen: 5 } }); await sleep(3200)
    t.has(await t.cmd('events', { n: 40 }), 'swimming 3 blocks to the air')
    t.world({ set: { oxygen: 20, pos: [23, 64, 20], inWater: false, onGround: true } }); t.has(await r, 'gave 4 dirt')
  },
  'a block in an unloaded chunk (no position) costs nothing and crashes nothing': async t => {
    t.order('come here'); await t.cmd('come', { player: 'P' }); t.is((await t.info(null, 'unloaded')).cost, 0)
  },
  'fell into a pond during a task: the whole pond is avoided, not one spot': async t => {
    const pond = []; for (let x = 20; x <= 26; x++) for (let z = 20; z <= 26; z++) pond.push([x, 62, z, 'water'])
    t.world({ blocks: [...row('dirt', 6), ...pond], set: { digMs: 2000 } }); t.order('bring me 4 dirt')
    const r = t.cmd('bring', { player: 'P', block: 'dirt', count: 4, last: true }); await t.digging()
    t.world({ set: { pos: [20, 63, 20], inWater: true, onGround: false } }); await sleep(500)
    t.has(await t.cmd('events', { n: 40 }), 'avoiding the water around 23 63 23 (radius 7)')
    t.is((await t.info(null, [26, 63, 26])).cost, 3) // the far side of the same pond
    t.is((await t.info(null, [23, 64, 29])).cost, 0) // dry land next to it: the way around stays open
    t.world({ set: { pos: [28, 64, 23], inWater: false, onGround: true } }); t.has(await r, 'gave 4 dirt')
  },
  'the way of a task leads through water: crossed without a question, also when it plans again halfway': async t => {
    const river = [[5, 62, 0, 'water'], [5, 63, 0, 'water'], [6, 62, 0, 'water'], [6, 63, 0, 'water']]
    t.world({ blocks: [...row('dirt', 6), ...river], set: { digMs: 1200 } }); t.order('bring me 2 dirt')
    const r = t.cmd('bring', { player: 'P', block: 'dirt', count: 2, last: true }); await sleep(100)
    t.world({ path: [[4, 64, 0], [5, 63, 0], [6, 63, 0], [7, 64, 0]] }); await sleep(100)
    t.world({ set: { pos: [5, 63, 0], inWater: true, onGround: false }, path: [] }); await sleep(600)
    t.world({ set: { pos: [7, 64, 0], inWater: false, onGround: true } }); t.has(await r, 'gave 2 dirt')
    const log = await t.cmd('events', { n: 40 }); t.is([t.said.includes(MSG.swim), log.includes('[danger]'), log.includes('[reflex]')], [false, false, false])
  },
  'a crossing that costs its air ends: out to dry land, not down again': async t => {
    t.world({ blocks: [...row('dirt', 6), [5, 62, 0, 'water'], [5, 63, 0, 'water']], set: { digMs: 1200 } }); t.order('bring me 2 dirt')
    const r = t.cmd('bring', { player: 'P', block: 'dirt', count: 2, last: true }); await sleep(100)
    t.world({ path: [[4, 64, 0], [5, 63, 0], [6, 64, 0]] }); await sleep(100)
    t.world({ set: { pos: [5, 62, 0], inWater: true, onGround: false, oxygen: 6 }, path: [] }); await sleep(500)
    t.world({ set: { oxygen: 20 } }); await sleep(500)
    const log = await t.cmd('events', { n: 40 }); t.is([log.includes('low air (6)'), log.includes('swimming out')], [true, true])
    t.world({ set: { pos: [7, 64, 0], inWater: false, onGround: true } }); t.has(await r, 'gave 2 dirt')
  },
  'after a crossing, falling in is handled again': async t => {
    t.world({ blocks: [...row('dirt', 6), [5, 63, 0, 'water']], set: { digMs: 3000 } }); t.order('bring me 2 dirt')
    const r = t.cmd('bring', { player: 'P', block: 'dirt', count: 2, last: true }); await sleep(100)
    t.world({ path: [[4, 64, 0], [5, 63, 0], [6, 64, 0]] }); t.world({ set: { pos: [5, 63, 0], inWater: true, onGround: false } }); await sleep(400)
    t.world({ set: { pos: [7, 64, 0], inWater: false, onGround: true }, path: [[8, 64, 0]] }); await sleep(400)
    t.world({ set: { pos: [20, 62, 20], inWater: true, onGround: false } }); await sleep(500)
    t.has(await t.cmd('events', { n: 40 }), 'fell into the water during a task')
    t.world({ set: { digMs: 1, pos: [23, 64, 20], inWater: false, onGround: true } }); await r
  },
  'in the water already (it fell in): its way out is no reason to ask': async t => {
    t.world({ blocks: [...row('dirt', 6), [5, 63, 0, 'water']], set: { digMs: 2000 } }); t.order('bring me 2 dirt'); t.said.length = 0
    const r = t.cmd('bring', { player: 'P', block: 'dirt', count: 2, last: true }); await sleep(100)
    t.world({ set: { pos: [5, 63, 0], inWater: true, onGround: false }, path: [[5, 63, 0], [6, 64, 0]] }); await sleep(500)
    t.is(t.said.includes(MSG.swim), false); t.world({ set: { pos: [7, 64, 0], inWater: false, onGround: true } }); await r
  },
  'come: the way across water is taken without a question': async t => {
    t.world({ blocks: [[5, 63, 0, 'water']] }); t.order('come here'); t.said.length = 0
    const r = t.cmd('come', { player: 'P' }); t.world({ path: [[4, 64, 0], [5, 63, 0], [6, 64, 0]] }); await sleep(300)
    t.is(t.said.includes(MSG.swim), false); await r
  },
  'idle in the water (an order ended there): it gets out': async t => {
    t.world({ reset: true }); await sleep(100)
    t.world({ set: { pos: [20, 62, 20], inWater: true, onGround: false } }); await sleep(900)
    t.has(await t.cmd('events', { n: 30 }), 'in the water while idle'); t.world({ set: { pos: [23, 64, 20], inWater: false, onGround: true } })
  },
  'in water while following a player: no reflex': async t => {
    t.order('follow me'); await t.cmd('follow', { player: 'P' }); t.world({ set: { inWater: true, onGround: false } }); await sleep(400)
    t.is((await t.cmd('events', { n: 40 })).includes('[danger]'), false)
  },
  'a fall during a task marks the edge it fell from': async t => {
    const pit = []; for (let y = 58; y <= 63; y++) pit.push([40, y, 0, 'air'])
    t.world({ blocks: [...row('dirt', 6), ...pit], set: { digMs: 2000 } }); t.order('bring me 3 dirt')
    const r = t.cmd('bring', { player: 'P', block: 'dirt', count: 3, last: true }); await t.digging()
    t.world({ set: { pos: [40, 64, 0], onGround: true } }); await sleep(300); t.world({ set: { onGround: false, pos: [40.5, 60, 0.5] } }); await sleep(300); t.world({ set: { onGround: true, pos: [40.5, 58, 0.5] } }); await sleep(400)
    t.has(await t.cmd('events', { n: 40 }), '[danger] fell 6 blocks: avoiding 40 64 0'); t.is((await t.info(null, [41, 64, 0])).cost >= 60, true) // the edge itself costs a little too
    await r
  },
  'paths keep away from lava and the edges of deep holes': async t => {
    t.world({ blocks: [[5, 63, 0, 'lava'], [5, 63, 9, 'air'], [5, 62, 9, 'air'], [5, 61, 9, 'air'], [5, 60, 9, 'air'], [5, 63, 20, 'air'], [5, 62, 20, 'air']] }); await sleep(50)
    t.is([(await t.info(null, [4, 64, 0])).cost, (await t.info(null, [4, 64, 9])).cost, (await t.info(null, [4, 64, 20])).cost, (await t.info(null, [0, 64, 30])).cost], [30, 10, 0, 0])
  },
  'danger zones expire and are kept in the cache': async t => {
    const file = path.join(os.tmpdir(), `claudeflayer-dangers-${process.pid}.json`)
    const m = require('../src/bot/memory').createMemory(file); const V = (x, y, z) => ({ x, y, z })
    m.addDanger({ kind: 'water', pos: [1, 2, 3], r: 2, minutes: 0.002, cost: 60 }); m.addDanger({ kind: 'fall', pos: [10, 2, 3], r: 2, minutes: 30, cost: 60 })
    t.is([m.dangerCost(V(2, 2, 3)), m.dangerCost(V(10, 3, 4)), m.dangerCost(V(20, 2, 3))], [60, 60, 0])
    await sleep(200); t.is(m.dangerCost(V(2, 2, 3)), 0); m.flush()
    const again = require('../src/bot/memory').createMemory(file); t.is(again.dangers.map(z => z.kind), ['fall']); fs.rmSync(file, { force: true })
  },
  'chat filter': async t => {
    const { classify } = require('../src/filter/policies'); const k = m => classify(m, { players: ['Q'] })
    for (const [m, kind] of [['hello', 'ignore'], ['@claude thanks', 'talk'], ['@claude ok', 'ignore'], ['@claude stop following me', 'stop'], ['@cancel', 'cancel'], ['@claude kill Q', 'reject'], ['@claude whats 1+1?', 'reject'], ['@claude build a house', 'confirm'], ['@claude kill 3 ships', 'order'], ['@claude kill 3 fish', 'confirm'], ['@claude go to the river', 'confirm'], ['@claude bring me 5 wood', 'order']]) t.is(`${m}: ${k(m).kind}`, `${m}: ${kind}`)
  }
}

// The same short tour with the game data of every version the bot supports
const { choose, OLDEST, NEWEST } = require('../src/connection/engine')
const { testedVersions } = require('mineflayer')
const VERSIONS = testedVersions.slice(testedVersions.indexOf(OLDEST), testedVersions.indexOf(NEWEST) + 1)
for (const mc of VERSIONS) {
  CASES[`Minecraft ${mc}`] = Object.assign(async t => {
    const rawIron = !!require('prismarine-registry')(mc).itemsByName.raw_iron
    t.world({ blocks: [...trees('birch', 3), ...trees('birch', 3, 13), ...trees('birch', 3, 16), [5, 63, 9, 'iron_ore'], ...row('stone', 6)], mobs: [['cow', 12, 'beef']] }); t.order('bring me things')
    t.is(await t.cmd('bring', { player: 'P', block: 'wood', count: 1 }), 'gave 1 birch_log of 1 asked')
    t.is(await t.cmd('bring', { player: 'P', block: 'planks', count: 4 }), 'gave 4 birch_planks of 4 asked')
    t.is(await t.cmd('bring', { player: 'P', block: 'iron_ore', count: 1 }), `gave 1 ${rawIron ? 'raw_iron' : 'iron_ore'} of 1 asked`) // with nothing: makes a wooden and a stone pickaxe for it
    t.is(await t.cmd('bring', { player: 'P', block: 'stone', count: 1 }), 'gave 1 cobblestone of 1 asked')
    t.is(await t.cmd('hunt', { target: 'cow', count: 1, player: 'P' }), 'gave 2 beef')
    t.world({ mobs: [['zombie', 7]], hurt: true }); await sleep(100); t.has(await t.cmd('events', { n: 9 }), 'fighting zombie')
  }, { mc })
}
CASES['greetings and messages out of context'] = async t => {
  const says = async (text, reply) => { t.said.length = 0; t.chat('P', `@claude ${text}`); await sleep(300); await t.saysOnly(...(reply ? [reply] : [])); t.is(await t.cmd('order'), 'none') }
  await says('Hello Bot!', 'Hello P :3'); await says('who is the president', "I don't know")
  await says('translate this', 'Sorry, your message is out of context'); await says('lol')
  for (const [text, reply] of [['you smell nice', 'Sorry, your message is out of context'], ['what is the capital of France', "I don't know"]]) { // judged by Claude
    t.said.length = 0; t.order(text); await sleep(200); await t.cmd('say', { msg: 'unknown' }); await t.saysOnly(reply); t.is(await t.cmd('order'), 'none')
  }
  const { classify } = require('../src/filter/policies'); const kind = s => classify('@claude ' + s, { botName: 'Jarvis' }).kind
  t.is(['hello', 'Hello Jarvi', 'hey Jarvis :3', 'good morning', 'hi there'].map(kind), Array(5).fill('greet'))
  t.is(['hello, bring me wood', 'hey come here', 'hi jarvis bring 3 dirt', 'hide'].map(kind), Array(4).fill('order'))
  t.world({ blocks: row('dirt', 5), set: { digMs: 300 } }); t.order('bring me 3 dirt'); t.said.length = 0 // a greeting does not disturb an order
  const job = t.cmd('bring', { player: 'P', block: 'dirt', count: 3, last: true }); await sleep(400); t.chat('Q', '@claude hi')
  t.is(await job, 'gave 3 dirt of 3 asked'); await sleep(1500); t.is(t.said.includes('Hello Q :3'), true)
}
CASES['small talk is short and playful'] = async t => {
  const talk = require('../src/filter/chat'); const lines = talk.lines().map(l => l.replace('{bot}', 'Bot'))
  for (const q of ['how are you?', 'explain me game theory']) { t.said.length = 0; t.chat('P', `@claude ${q}`); await sleep(1300); t.is([t.said.length, lines.includes(t.said[0]), await t.cmd('order')], [1, true, 'none']) }
  t.said.length = 0; t.order('why is the sky blue'); await sleep(200); await t.cmd('say', { msg: 'unknown' }); await sleep(1200); t.is([t.said.length, lines.includes(t.said[0]), await t.cmd('order')], [1, true, 'none'])
  t.said.length = 0; t.order('do you snore'); await sleep(200); t.has(await t.cmd('reply', { text: 'one two three four five six' }), '6 words'); t.is(await t.cmd('reply', { text: 'Only in stereo' }), 'sent'); await sleep(1200); t.is([t.said, await t.cmd('order')], [['Only in stereo'], 'none'])
  const { classify } = require('../src/filter/policies'); const kinds = l => l.map(s => classify('@claude ' + s, { botName: 'Jarvis', players: ['Q'] }).kind)
  const chat = ['are you AI?', 'are you an ai or human', 'how old are you?', "what's your name", 'hello jarvis, how are you?', 'how are you jarvis', 'tell me a joke', 'thanks!', 'good bot', 'you are a bot', "you're so dumb", 'who made you', 'do my homework', 'what is the meaning of life']
  t.is(kinds(chat), chat.map(() => 'talk'))
  const orders = ['how do I craft a table', 'are you able to bring wood', 'what is your position', 'how many cows are there', 'can you bring me a book', 'explain redstone', 'good, now bring wood', 'thanks, now bring me 3 dirt', 'where are you', 'do you have wood']
  t.is(kinds(orders), orders.map(() => 'order')); t.is(kinds(['kill Q', 'stop', 'cancel', 'build a house']), ['reject', 'stop', 'cancel', 'confirm'])
}
CASES['progress questions get facts'] = async t => {
  t.world({ blocks: row('dirt', 9), set: { digMs: 500 } }); t.order('bring me 6 dirt'); const job = t.cmd('bring', { player: 'P', block: 'dirt', count: 6, last: true })
  await sleep(1500); t.chat('P', "@claude how's it going?"); await sleep(1300); t.is(t.said.filter(s => /^Progress: \d\/6 dirt\.$/.test(s)).length, 1)
  t.chat('Q', '@claude are you done yet?'); t.is(await job, 'gave 6 dirt of 6 asked'); await sleep(1500); t.is(t.said.filter(s => /^(Progress|Delivering)/.test(s)).length, 2)
  t.is([t.said.at(-1), await t.cmd('order')], ['Done', 'none']); t.said.length = 0
  t.chat('P', '@claude what are you doing?'); await sleep(1300); await t.saysOnly('No active order. Ready for the next one.')
  const { progress } = require('../src/filter/chat'); const ask = (s, w) => progress(s, { busy: () => w, waitingOrders: () => 0, job: () => null })
  t.is(['status', 'how long?', 'are you done', 'any progress?', 'how much is left'].map(s => ask(s, true)), Array(5).fill('Still working on it.'))
  t.is(['how are you', 'done', 'ready', 'bring 3 dirt', 'how is the house built'].map(s => ask(s, true)), Array(5).fill(null)); t.is(ask("how's it going", false), null)
  t.order('fly to the moon'); await sleep(200); t.said.length = 0; await t.cmd('say', { msg: 'cant' }); await sleep(1200); t.is([MSG.cant.includes(t.said[0]), await t.cmd('order')], [true, 'none'])
}
CASES['questions during an order are answered, the order goes on'] = async t => {
  t.world({ inv: { stone_axe: 1 }, blocks: row('dirt', 9), set: { digMs: 700 } }); t.order('bring me 7 dirt'); const job = t.cmd('bring', { player: 'P', block: 'dirt', count: 7, last: true })
  await sleep(1500); await t.events(); t.said.length = 0
  const ask = async (q, re, who = 'P') => { t.said.length = 0; t.chat(who, `@claude ${q}`); await sleep(120); t.is([q, t.said.length, re.test(t.said[0])], [q, 1, true]) }
  await ask('How many have you collected so far?', /^Collected [1-6] of 7 dirt/)
  await ask("What's your healthbar", /^Health: 20\/20\.$/); await ask('where are you?', /^I'm at -?\d+ \d+ -?\d+\.$/, 'Q'); await ask('do you have an axe?', /^Yes, 1 stone_axe\.$/)
  t.said.length = 0; await t.events(); t.chat('P', '@claude why is the grass so green here?'); await sleep(150); t.has(await t.events(), 'P: why is the grass'); t.is(t.said, [])
  t.is(await t.cmd('answer', { text: 'It is a warm biome.' }), 'sent'); t.is(t.said, ['It is a warm biome.']); t.has(await t.cmd('order'), 'bring me 7 dirt')
  t.chat('P', '@claude what is the capital of France'); await sleep(100); t.is(await t.cmd('say', { msg: 'unknown' }), 'sent')
  t.is(await job, 'gave 7 dirt of 7 asked'); await sleep(100); t.is([t.said.at(-1), t.said.includes(MSG.cant[0]), await t.cmd('order')], ['Done', false, 'none'])
}
CASES['questions and orders are told apart'] = async t => {
  const { classify } = require('../src/filter/policies'); const q = s => !!classify('@claude ' + s, { botName: 'Jarvis' }).question
  const yes = ['how many logs have you collected?', "what's your healthbar", 'how many fish did you catch', 'tell me your health', 'can you tell me where you are', 'is the house finished', 'have you found diamonds?', 'which axe do you use']
  const no = ['can you bring me wood?', 'bring me 3 dirt', 'could you craft an axe?', 'how about you bring me wood', "why don't you come here", 'show me a tree', 'do it again', 'craft a diamond sword', 'mine some iron?']
  t.is(yes.filter(s => !q(s)), []); t.is(no.filter(q), [])
  const { facts } = require('../src/filter/chat'); const registry = require('prismarine-registry')('1.21.11')
  const inv = { spruce_log: 40, oak_log: 2, stone_axe: 1, bread: 3 }
  const bot = { registry, health: 13.2, food: 17, heldItem: { name: 'stone_axe' }, inventory: { items: () => Object.entries(inv).map(([name, count]) => ({ name, count })) } }
  const job = { args: { count: 128, giveArgs: null, mineArgs: { block: 'spruce_log', item: 'spruce_log', before: 10, count: 118, done: 34 } } }
  const f = (s, j = null) => facts(s, { bot, pos: '1,64,-3', job: j })
  t.is(['How many logs have you collected?', 'how many have you collected so far?', 'how much wood did you gather'].map(s => f(s, job)), Array(3).fill('Collected 40 of 128 spruce_log, 4 more to pick up.'))
  t.is(['how many logs do you have', 'how much hp do you have', 'health?', 'whats your health bar', 'how many hearts do you have left', 'how hungry are you', 'your coords', 'what do you have', 'what are you holding', 'do you have a pickaxe', 'got any food?', 'how many cobblestone do you have'].map(s => f(s)),
    ['I have 40 spruce_log, 2 oak_log.', 'Health: 14/20.', 'Health: 14/20.', 'Health: 14/20.', 'Health: 14/20.', 'Food: 17/20.', "I'm at 1 64 -3.", 'Carrying 40 spruce_log, 3 bread, 2 oak_log, 1 stone_axe.', 'Holding stone_axe.', 'No, no pickaxe.', 'Yes, 3 bread.', 'I have no cobblestone.'])
  t.is(['bring me 3 logs', 'how many cows are there', 'where are you from', 'how do i get more health', 'where is my base', 'get food', 'inventory chest', 'how are you'].map(s => f(s, job)), Array(8).fill(null))
}
CASES['a sixth order asks first: no drops it, yes puts it in the queue'] = async t => {
  const full = 'queue is filled with 5 orders already, are you sure?'
  t.world({ blocks: row('dirt', 30), set: { digMs: 300 } }); for (let i = 0; i < 5; i++) t.ask('bring me 2 dirt'); await sleep(200); t.is(t.said.includes(full), false)
  t.ask('bring me 3 dirt'); await sleep(200); t.is(t.said.at(-1), full); t.chat('P', 'no'); await sleep(150); t.is((await t.cmd('queue')).split('\n').length <= 5, true); t.is((await t.cmd('progress', { id: 6 })).includes('declined'), true)
  t.world({ set: { digMs: 1 } }); await t.idle(); t.is(t.got, { dirt: 10 })
  t.world({ set: { digMs: 300 } }); t.said.length = 0; for (let i = 0; i < 5; i++) t.ask('bring me 1 dirt'); await sleep(150); t.ask('bring me 3 dirt'); await sleep(200); t.is(t.said.at(-1), full); t.chat('P', '@claude yes'); await sleep(150); t.has(await t.cmd('queue'), 'bring me 3 dirt'); t.is(t.said.at(-1), 'your order is queued')
  t.world({ set: { digMs: 1 } }); await t.idle(); t.is(t.got, { dirt: 18 })
}
CASES['an order that starts at once is not queued: nothing to do, or it only follows'] = async t => {
  t.ask('follow me'); await sleep(300); t.world({ blocks: row('dirt', 3) }); t.ask('bring me 1 dirt'); await sleep(300); await t.idle(); t.is(t.said.includes('your order is queued'), false); t.is(t.got, { dirt: 1 })
}
CASES['a new order nobody confirms is dropped'] = async t => {
  t.world({ blocks: row('dirt', 12), set: { digMs: 500 } }); t.ask('bring me 4 dirt'); await sleep(300); t.order('build a castle'); await sleep(1900)
  t.is(t.said.filter(s => [MSG.confirm, MSG.noConfirmation].includes(s)), [MSG.confirm, MSG.noConfirmation]); await t.idle(); t.is(t.got, { dirt: 4 }); t.is(t.said.at(-1), 'Done') // the running one is not touched
}
CASES['no confirmation in time cancels the task'] = async t => {
  const n = m => t.said.filter(s => s === MSG[m]).length
  t.order('build a house'); await sleep(2200); await t.saysOnly(MSG.confirm, MSG.noConfirmation); t.is(await t.cmd('order'), 'none') // asked by the filter
  t.said.length = 0; await sleep(3200); t.order('look at that'); await sleep(100); await t.events(); await t.cmd('say', { msg: 'confirm' }); await sleep(2200); t.is([n('noConfirmation'), await t.cmd('order')], [1, 'none']) // asked by Claude
  t.has(await t.cmd('events', { n: 5 }), 'declined: no confirmation')
  t.said.length = 0; await sleep(3200); t.world({ blocks: [[3, 64, 3, 'oak_planks']] }); t.order('remove that block'); t.has(await t.cmd('dig', { x: 3, y: 64, z: 3, last: true }), 'no answer') // asked by a command
  await sleep(200); t.is([t.said, (await t.info([3, 64, 3])).block, await t.cmd('order')], [[MSG.protected, MSG.noConfirmation], 'oak_planks', 'none'])
}
CASES['reach from the ground is that of the game'] = async t => {
  const { Vec3 } = require('vec3'); const reg = require('prismarine-registry')('1.21.11'); const Chunk = require('prismarine-chunk')(reg)
  const world = new (require('prismarine-world')(reg))(() => new Chunk({ minY: -64, worldHeight: 384 })).sync
  for (const x of [0, -1]) for (const z of [0, -1]) await world.async?.getColumn(x, z)
  const set = (x, y, z, n) => world.setBlockStateId(new Vec3(x, y, z), reg.blocksByName[n].defaultState)
  for (let x = 0; x < 14; x++) for (let z = 0; z < 14; z++) set(x, 63, z, 'grass_block')
  for (let y = 64; y < 71; y++) set(6, y, 6, 'birch_log')
  const { goals } = require('mineflayer-pathfinder'); const { digGoal } = require('../src/bot/movement'); const spots = []
  for (let y = 64; y < 71; y++) { // a trunk is cut from below; how many logs can be reached standing on the ground?
    const g = digGoal(goals, new Vec3(6, y, 6), world); let n = 0
    for (let x = 0; x < 13; x++) for (let z = 0; z < 13; z++) if (world.getBlock(new Vec3(x, 64, z)).name === 'air' && g.isEnd(new Vec3(x, 64, z))) n++
    spots.push(n > 0); set(6, y, 6, 'air')
  }
  t.is(spots, [true, true, true, true, true, true, false])
  set(6, 65, 6, 'stone'); for (const [x, y, z] of [[5, 65, 6], [7, 65, 6], [6, 65, 5], [6, 65, 7], [6, 64, 6], [6, 66, 6]]) set(x, y, z, 'dirt') // walled in: not in view
  const g = digGoal(goals, new Vec3(6, 65, 6), world); t.is([[3, 6], [6, 3], [8, 8]].some(([x, z]) => g.isEnd(new Vec3(x, 64, z))), false)
}
CASES['a giant tree: up inside the trunk, only as high as needed, or all of it'] = async t => {
  const trunk = high => Array.from({ length: high * 4 }, (_, i) => [10 + (i % 2), 64 + Math.floor(i / 4), 3 + (Math.floor(i / 2) % 2), 'spruce_log'])
  const left = async high => { const per = []; for (let y = 64; y < 64 + high; y++) { let n = 0; for (const [x, z] of [[10, 3], [11, 3], [10, 4], [11, 4]]) if ((await t.info([x, y, z])).block === 'spruce_log') n++; per.push(n) } return per }
  t.world({ blocks: trunk(20) }); t.order('get 12 wood'); t.is(await t.cmd('mine', { block: 'wood', count: 12 }), 'mined 12/12 spruce_log')
  const some = await left(20); t.is([some.reduce((a, b) => a + b), some.every(n => n > 0), (await t.info()).at.split(',')[1]], [68, true, '64']) // the stairs carry the rest, and it is down again
  t.world({ reset: true, blocks: trunk(14) }); t.order('get 50 wood'); t.has(await t.cmd('mine', { block: 'wood', count: 50 }), 'mined 5')
  t.is([(await left(14)).reduce((a, b) => a + b), (await t.info()).at.split(',')[1]], [0, '64'])
}
CASES['any wood: an unreachable tree does not decide the kind'] = async t => {
  t.world({ blocks: [[3, 64, 3, 'jungle_log'], ...trees('birch', 3)], set: { failWalks: 1 } }); t.order('bring me 2 logs of any type')
  t.is(await t.cmd('bring', { player: 'P', block: 'wood', count: 2, last: true }), 'gave 2 birch_log of 2 asked')
}
CASES['lost drops are replaced, for any block'] = async t => {
  t.world({ blocks: [...row('dirt', 12), ...Array.from({ length: 9 }, (_, i) => [10 + i, 63, 8, 'stone'])], set: { loseDrops: 2 }, inv: { stone_pickaxe: 1 } }); t.order('bring me 5 dirt')
  t.is(await t.cmd('bring', { player: 'P', block: 'dirt', count: 5, last: true }), 'gave 5 dirt of 5 asked'); await sleep(50); t.is(t.said.at(-1), 'Done')
  t.world({ set: { loseDrops: 1 } }); t.order('bring me 4 stone'); t.is(await t.cmd('bring', { player: 'P', block: 'stone', count: 4, last: true }), 'gave 4 cobblestone of 4 asked')
  t.world({ set: { loseDrops: 1 } }); t.order('get 3 stone'); t.is(await t.cmd('mine', { block: 'stone', count: 3 }), 'mined 3/3 stone'); t.is((await t.info()).inv, { stone_pickaxe: 1, cobblestone: 3 }); await t.cmd('free')
  t.world({ reset: true, blocks: row('sand', 12), set: { loseDrops: 99 } }); t.order('bring 3 sand') // creative mode: nothing ever drops, so it must not dig on and on
  t.has(await t.cmd('bring', { player: 'P', block: 'sand', count: 3, last: true }), 'no sand to bring'); t.is((await t.info([13, 63, 5])).block, 'sand')
}
const spread = (name, n, gap = 3) => Array.from({ length: n }, (_, i) => [10 + i * gap, 63, 5, name])
const count = (list, what) => list.filter(x => x === what).length
CASES['digs six, picks all of them up, then goes on'] = async t => {
  t.world({ blocks: spread('dirt', 12), set: { realDrops: true } }); t.order('bring me 10 dirt')
  t.is(await t.cmd('bring', { player: 'P', block: 'dirt', count: 10, last: true }), 'gave 10 dirt of 10 asked')
  const { trace } = await t.info(); t.is(trace.filter(x => /^(dig|pick)$/.test(x)), [...Array(6).fill('dig'), ...Array(6).fill('pick'), ...Array(4).fill('dig'), ...Array(4).fill('pick')])
}
CASES['drops picked up on the way are not looked for again'] = async t => {
  t.world({ blocks: row('dirt', 12), set: { realDrops: true, digMs: 450 } }); t.order('bring me 6 dirt')
  t.is(await t.cmd('bring', { player: 'P', block: 'dirt', count: 6, last: true }), 'gave 6 dirt of 6 asked'); t.is(count((await t.info()).trace, 'dig'), 6)
}
CASES['drops that fell far down are found on the ground'] = async t => {
  t.world({ blocks: Array.from({ length: 5 }, (_, i) => [10 + i * 3, 69, 5, 'dirt']), set: { realDrops: true } }); t.order('bring me 5 dirt') // 5 lower: further than pickupRadius
  t.is(await t.cmd('bring', { player: 'P', block: 'dirt', count: 5, last: true }), 'gave 5 dirt of 5 asked')
}
CASES['drops far behind are fetched too'] = async t => {
  t.world({ blocks: spread('dirt', 5, 15), set: { realDrops: true } }); t.order('bring me 5 dirt')
  t.is(await t.cmd('bring', { player: 'P', block: 'dirt', count: 5, last: true }), 'gave 5 dirt of 5 asked')
}
CASES['fewer blocks than asked: what was dug is still collected'] = async t => {
  t.world({ blocks: spread('dirt', 3), set: { realDrops: true } }); t.order('bring me 8 dirt')
  t.has(await t.cmd('bring', { player: 'P', block: 'dirt', count: 8, last: true }), 'gave 3 dirt'); t.is(t.got, { dirt: 3 })
}
CASES['lost drops are replaced after collecting'] = async t => {
  t.world({ blocks: spread('dirt', 9), set: { realDrops: true, loseDrops: 2 } }); t.order('bring me 5 dirt')
  t.is(await t.cmd('bring', { player: 'P', block: 'dirt', count: 5, last: true }), 'gave 5 dirt of 5 asked'); t.is(count((await t.info()).trace, 'dig'), 7)
}
CASES['a fight in between does not lose the drops'] = async t => {
  t.world({ blocks: spread('dirt', 9), set: { realDrops: true, digMs: 200 } }); t.order('bring me 6 dirt')
  const r = t.cmd('bring', { player: 'P', block: 'dirt', count: 6, last: true }); await sleep(700); t.world({ mobs: [['zombie', 14]], hurt: true })
  t.is(await r, 'gave 6 dirt of 6 asked'); t.is((await t.info()).inv, {})
}
CASES['a drop it cannot get to is skipped and replaced'] = async t => {
  t.world({ blocks: spread('dirt', 9), set: { realDrops: true, hangAt: 13 } }); t.order('bring me 5 dirt')
  t.is(await t.cmd('bring', { player: 'P', block: 'dirt', count: 5, last: true }), 'gave 5 dirt of 5 asked'); t.is(count((await t.info()).trace, 'dig'), 6)
  t.has(await t.cmd('events', { n: 40 }), 'could not get the drop at 13,63,5')
}
CASES['every stack is thrown at the face of the player'] = async t => {
  t.world({ inv: { dirt: 150 } }); t.order('give me 150 dirt'); t.is(await t.cmd('give', { player: 'P', item: 'dirt', count: 150, last: true }), 'gave 150 dirt'); t.is((await t.info()).throws, ['face from 3', 'face from 3', 'face from 3'])
}
CASES['dirt used for climbing out is replaced'] = async t => {
  t.world({ blocks: row('dirt', 12), set: { climbCost: 1 } }); t.order('bring me 5 dirt')
  t.is(await t.cmd('bring', { player: 'P', block: 'dirt', count: 5, last: true }), 'gave 5 dirt of 5 asked'); t.is(t.got, { dirt: 5 })
}
// one block to the side per step, at most one up or down
const isStairs = path => path.every((k, i) => { if (!i) return true; const [a, b] = [path[i - 1], k].map(s => s.split(',').map(Number)); return Math.abs(a[0] - b[0]) + Math.abs(a[2] - b[2]) <= 1 && Math.abs(a[1] - b[1]) <= 1 })
CASES['underground: a staircase at least 3 down, back the same way, nothing under its feet'] = async t => {
  t.world({ at: [0.5, 64, 0.5], blocks: Array.from({ length: 12 }, (_, i) => [4 + i % 4, 60 + Math.floor(i / 4), 2, 'stone']), inv: { stone_pickaxe: 1 } }); t.order('get 6 stone')
  t.is(await t.cmd('mine', { block: 'stone', count: 6 }), 'mined 6/6 stone')
  const { path, under, at } = await t.info(); t.is([isStairs(path), under, at], [true, 0, '0,64,0'])
  const cells = path.filter((k, i) => k !== path[i - 1]); const down = ['0,64,0', ...cells.slice(0, cells.findIndex(k => k.split(',')[1] === '61') + 1)]
  t.is(down.length > 3, true); t.is(cells.slice(-down.length).reverse(), down)
}
CASES['ore nowhere to be seen: digs down to its height and a tunnel until some shows, and comes back up'] = async t => {
  const ores = []; for (let x = -100; x <= 100; x++) for (let z = -100; z <= 100; z++) if ((x + z) % 7 === 0) ores.push([x, x % 2 ? 52 : 54, z, 'iron_ore']) // some in the floor of the tunnel: those stay
  t.world({ inv: { iron_pickaxe: 1, oak_log: 3 }, blocks: ores }); t.ask('bring me 3 iron'); await t.idle(45000)
  const log = await t.cmd('events', { n: 60 }); t.has(log, 'digging for it at height 53'); t.has(log, 'gave 3 raw_iron of 3 asked'); t.is((await t.info()).at.split(',')[1], '64')
  t.world({ inv: { iron_pickaxe: 1, oak_log: 3 }, blocks: ores.map(([x, y, z]) => [x, y, z, 'dirt']), pos: [0, 64, 0] }); t.ask('bring me 2 iron'); await t.idle(45000); t.has(await t.cmd('events', { n: 30 }), 'no unprotected iron_ore'); t.is((await t.info()).at.split(',')[1], '64') // none at all: gives up, up again
}
CASES['ore nowhere to be seen: digs down to its height and a tunnel until some shows, and comes back up'].tuning = [['onlySeen: 0', 'onlySeen: 12'], ['iron_ore: 16', 'iron_ore: 53'], ['blocks: 320', 'blocks: 48']]
CASES['fallen into a hole: a staircase up, no blocks used'] = async t => {
  const hole = []; for (let y = 56; y < 64; y++) for (let x = 0; x < 3; x++) for (let z = 0; z < 3; z++) hole.push([x, y, z, 'air'])
  t.world({ at: [1.5, 56, 1.5], blocks: hole, inv: { dirt: 20 } }); t.is(String(await t.cmd('climb')).slice(0, 5), 'up at')
  const { path, under, at, inv } = await t.info(); t.is([isStairs(path), under, at.split(',')[1], inv.dirt >= 20], [true, 0, '64', true])
}
CASES['the pickaxe breaks underground, with wood and stone in the bag: a new one right there; a craft without an answer is done again'] = async t => {
  t.world({ at: [0.5, 64, 0.5], blocks: Array.from({ length: 72 }, (_, i) => [4 + i % 8, 59 + Math.floor(i / 8) % 3, 1 + Math.floor(i / 24), 'stone']), inv: { stone_pickaxe: 1, oak_log: 3, cobblestone: 6 }, set: { breakAfter: 14, deafCraft: 1 } }); t.order('get 20 stone')
  t.is(await t.cmd('mine', { block: 'stone', count: 20 }), 'mined 20/20 stone'); const log = await t.cmd('events', { n: 40 }); t.has(log, 'making a stone_pickaxe'); t.has(log, 'did not fire'); t.is(log.split('going back up').length, 2)
}
CASES['the pickaxe breaks above where it went in: makes the new one at the table beside it, does not climb out first'] = async t => {
  const cave = []; for (let x = 0; x <= 2; x++) for (let z = 0; z <= 2; z++) for (let y = 40; y <= 42; y++) cave.push([x, y, z, 'air'])
  t.world({ at: [1.5, 40, 1.5], blocks: [...cave, ...Array.from({ length: 24 }, (_, i) => [9 + i % 4, 46 + Math.floor(i / 12), Math.floor(i / 4) % 3, 'stone'])], inv: { stone_pickaxe: 1, oak_log: 3, cobblestone: 6 }, set: { breakAfter: 8 } }); t.order('get 16 stone')
  t.is(await t.cmd('mine', { block: 'stone', count: 16 }), 'mined 16/16 stone'); const log = await t.cmd('events', { n: 60 }); t.has(log, 'making a stone_pickaxe'); t.is(log.split('going back up').length, 2)
}
CASES['no tool for the rest and no wood anywhere: the player gets what it has'] = async t => {
  t.world({ at: [0.5, 64, 0.5], blocks: Array.from({ length: 24 }, (_, i) => [4 + i % 8, 64, 1 + Math.floor(i / 8), 'stone']), inv: { stone_pickaxe: 1 }, set: { breakAfter: 5 } }); t.ask('bring me 20 stone'); await t.idle(30000)
  const log = await t.cmd('events', { n: 60 }); t.has(log, 'needs a'); t.is(/gave [1-9]\d* cobblestone of 20 asked/.test(log), true)
}
CASES['hungry: food it cannot get is tried once, then it asks; once it lies somewhere else, it is fetched'] = async t => {
  t.world({ set: { noFollow: true, food: 3 }, item: ['bread', 1, [6, 0, 0]] }); t.is(await t.until(() => t.said.includes(MSG.askFood)), true); await sleep(1500)
  t.is((await t.cmd('events', { n: 40 })).split('picking up food').length, 2)
  t.world({ set: { noFollow: false }, mobTo: ['item', [4.5, 64, 0.5]] }); t.is(await t.until(async () => (await t.cmd('events', { n: 40 })).includes('ate bread')), true)
}
CASES['hungry: food it cannot get is tried once, then it asks; once it lies somewhere else, it is fetched'].tuning = [['fetchTimeoutMs: 8000', 'fetchTimeoutMs: 600']]
CASES['a staircase never stands on pointed dripstone'] = async t => {
  const tips = []; for (let x = -12; x <= 12; x++) for (let z = -12; z <= 12; z++) if (z !== 2) tips.push([x, 61, z, 'pointed_dripstone'])
  t.world({ at: [0.5, 64, 0.5], blocks: [...tips, ...Array.from({ length: 4 }, (_, i) => [6 + i, 58, 2, 'stone'])], inv: { stone_pickaxe: 1 } }); t.order('get 2 stone')
  t.is(await t.cmd('mine', { block: 'stone', count: 2 }), 'mined 2/2 stone'); const { path } = await t.info(); t.is(path.filter(k => { const [, y, z] = k.split(',').map(Number); return y === 62 && z !== 2 }), [])
}
CASES['the pickaxe breaks on the way down to an ore: a new one at once, never on with the bare hand'] = async t => {
  const rock = []; for (let x = -2; x <= 14; x++) for (let z = -2; z <= 4; z++) for (let y = 50; y <= 63; y++) rock.push([x, y, z, x === 12 && y === 52 && z === 1 ? 'iron_ore' : 'stone'])
  t.world({ at: [0.5, 64, 0.5], blocks: rock, inv: { stone_pickaxe: 1, oak_log: 3, cobblestone: 6 }, set: { breakAfter: 8 } }); t.order('get 1 iron')
  t.has(await t.cmd('bring', { player: 'P', block: 'iron_ore', count: 1, last: true }), 'gave 1 raw_iron'); t.is((await t.info()).trace.filter(x => x === 'bare hand').length, 0)
}
CASES['stairs are never dug under sand with a lake on it: all of it would come down'] = async t => {
  const lake = []; for (let x = 2; x <= 14; x++) for (let z = -8; z <= 8; z++) lake.push([x, 63, z, 'water'], [x, 62, z, 'sand'], [x, 61, z, 'sand'], [x, 60, z, 'stone'], [x, 59, z, 'stone'])
  t.world({ at: [-3.5, 64, 0.5], blocks: lake, inv: { stone_pickaxe: 1, dirt: 10 } }); t.order('get 4 stone'); await t.cmd('bring', { player: 'P', block: 'stone', count: 4, last: true })
  for (const x of [3, 5, 7]) t.is((await t.info([x, 62, 0])).block, 'sand'); for (const x of [2, 3, 4, 5, 6, 7, 8]) t.is((await t.info([x, 60, 0])).block, 'stone')
}
CASES['no way is planned along the bottom of a lake: it floats'] = async t => {
  t.world({ blocks: [[6, 63, 3, 'water'], [6, 62, 3, 'water'], [6, 61, 3, 'water'], [6, 60, 3, 'water']] }); t.order('come here'); await t.cmd('come', { player: 'P' })
  t.is((await t.info(null, [6, 61, 3])).cost >= 100, true); t.is((await t.info(null, [6, 62, 3])).cost < 100, true); t.is((await t.info(null, [6, 63, 3])).cost < 100, true)
}
CASES['the pickaxe breaks underground: comes back up and makes a new one; no wood anywhere: says so, asks for nothing'] = async t => {
  const stones = Array.from({ length: 24 }, (_, i) => [4 + i % 8, 59 + Math.floor(i / 8), 2, 'stone'])
  t.world({ at: [0.5, 64, 0.5], blocks: stones, inv: { stone_pickaxe: 1 }, set: { breakAfter: 14 } }); t.order('get 20 stone')
  t.has(await t.cmd('mine', { block: 'stone', count: 20 }), 'stone needs a stone_pickaxe'); t.is([(await t.info()).at.split(',')[1], t.said.at(-1)], ['64', "Can't find wood."])
}
CASES['the pickaxe breaks underground: comes back up and makes a new one; no wood anywhere: says so, asks for nothing'].tuning = [['far: { steps: 5', 'far: { steps: 2']]
const FAST = [['secMs: 1000', 'secMs: 1'], ['lateMs: 15000', 'lateMs: 800']]
CASES['gold with nothing in the inventory: makes every tool on the way, melts iron, without a word'] = async t => {
  t.world({ blocks: [...trees('oak', 10), ...row('stone', 30), ...Array.from({ length: 4 }, (_, i) => [5 + i, 64, 12, 'iron_ore']), [5, 64, 14, 'gold_ore'], [6, 64, 14, 'gold_ore']] })
  t.ask('bring me 2 gold'); await t.idle(60000); t.is(t.got, { raw_gold: 2 }); await t.saysOnly('OK', 'Done'); t.is(await t.events(), '')
  const has = await t.cmd('inventory'); t.has(has, 'iron_pickaxe')
}
CASES['gold with nothing in the inventory: makes every tool on the way, melts iron, without a word'].tuning = FAST
// A house of oak with a cellar, walked through with the real physics library: door at x 4, hatch and ladder at x 8, cellar floor at y 60
const houseWalk = async (from, to, more = []) => {
  const registry = require('prismarine-registry')('1.21.11'); const { Vec3 } = require('vec3'); const { Physics, PlayerState } = require('prismarine-physics'); require('../src/connection/engine')
  const Chunk = require('prismarine-chunk')(registry); const chunk = new Chunk({ minY: 0, worldHeight: 128 })
  const state = (name, props = {}) => { const b = registry.blocksByName[name]; let id = 0; for (const q of b.states) { const values = q.type === 'bool' ? ['true', 'false'] : q.values || [...Array(q.num_values).keys()].map(String); const i = q.name in props ? values.indexOf(String(props[q.name])) : q.name === 'half' || q.name === 'type' ? values.indexOf('lower') + values.indexOf('bottom') + 1 : q.type === 'bool' ? 1 : 0; id = id * q.num_values + i } return b.minStateId + id }
  const set = (x, y, z, name, props) => chunk.setBlockStateId(new Vec3(x, y, z), state(name, props))
  for (let x = 0; x < 16; x++) for (let z = 0; z < 16; z++) for (let y = 55; y < 64; y++) set(x, y, z, 'stone')
  for (let x = 4; x <= 10; x++) for (let z = 2; z <= 8; z++) for (let y = 64; y < 68; y++) if (x === 4 || x === 10 || z === 2 || z === 8 || y === 67) set(x, y, z, 'oak_planks')
  for (let x = 5; x <= 8; x++) for (let z = 4; z <= 6; z++) for (let y = 60; y < 63; y++) set(x, y, z, 'air')
  for (const half of ['lower', 'upper']) set(4, half === 'lower' ? 64 : 65, 5, 'oak_door', { facing: 'east', half, open: false })
  for (let y = 60; y < 63; y++) set(8, y, 5, 'ladder', { facing: 'west' }); set(8, 63, 5, 'oak_trapdoor', { facing: 'west', half: 'top', open: false })
  for (const b of more) set(...b)
  const blockAt = p => { const q = p.floored(); if (q.x < 0 || q.z < 0 || q.x > 15 || q.z > 15 || q.y < 0 || q.y > 127) return null; const b = chunk.getBlock(q); b.position = q; return b }
  const world = { getBlock: blockAt }; const physics = Physics(registry, world); const control = {}; const used = []
  const at = v => new Vec3(...v); const bot = { registry, entity: { position: at(from).offset(0.5, 0, 0.5), velocity: new Vec3(0, 0, 0), yaw: 0, pitch: 0, onGround: true, effects: {}, attributes: {}, height: 1.8 }, version: '1.21.11', inventory: { slots: [] }, jumpTicks: 0, jumpQueued: false, fireworkRocketDuration: 0, game: { gameMode: 'survival' }, blockAt,
    findBlocks: ({ point, matching, maxDistance }) => { const out = []; for (let x = 0; x < 16; x++) for (let z = 0; z < 16; z++) for (let y = 55; y < 70; y++) { const q = new Vec3(x, y, z); if (q.distanceTo(point) <= maxDistance && matching.includes(chunk.getBlockType(q))) out.push(q) } return out },
    setControlState: (k, on) => { control[k] = on }, clearControlStates: () => { for (const k in control) control[k] = false }, lookAt: async p => { const d = p.minus(bot.entity.position.offset(0, 1.62, 0)); bot.entity.yaw = Math.atan2(-d.x, -d.z) },
    activateBlock: async b => { const q = b.getProperties(); const open = String(q.open) !== 'true'; used.push(b.name + (open ? ' open' : ' closed')); const base = /_door$/.test(b.name) ? [b.position.offset(0, q.half === 'upper' ? -1 : 0, 0), b.position.offset(0, q.half === 'upper' ? 0 : 1, 0)] : [b.position]; for (const c of base) { const w = blockAt(c).getProperties(); set(c.x, c.y, c.z, b.name, { ...w, open }) } } }
  const tick = () => { const e = bot.entity; const k = { forward: !!control.forward, back: false, left: false, right: false, jump: !!control.jump, sprint: false, sneak: !!control.sneak }; physics.simulatePlayer(new PlayerState(bot, k), world).apply(bot) }
  const ctx = { goals: { GoalBlock: class { constructor (...a) { Object.assign(this, { p: at(a) }) } } }, Vec3, log () {}, check () {}, stopMotion () {}, memo: (k, f) => f(), sleep: async ms => { for (let i = 0; i < ms / 50; i++) tick(); if (ms) await new Promise(resolve => setImmediate(resolve)) } }
  const { settings, buildings } = require('../src/bot/movement'); const goal = at(to)
  const house = buildings(ctx, { B: () => bot, S: () => settings, walkUnlessStalled: async g => { bot.entity.position = g.p.offset(0.5, 0, 0.5); return true } })
  const there = await house.go({ isEnd: p => p.equals(goal) }, goal, { cancelled: false })
  return { there, at: String(bot.entity.position.floored()), used }
}
CASES['buildings: through a door, down a hatch and up again, everything closed behind it'] = async t => {
  const way = ['oak_door open', 'oak_door closed', 'oak_trapdoor open', 'oak_trapdoor closed']
  t.is(await houseWalk([1, 64, 5], [5, 60, 5]), { there: true, at: '(5, 60, 5)', used: way })
  t.is(await houseWalk([5, 60, 5], [1, 64, 5]), { there: true, at: '(1, 64, 5)', used: [...way.slice(2), ...way.slice(0, 2)] })
  const iron = ['lower', 'upper'].map((half, i) => [4, 64 + i, 5, 'iron_door', { facing: 'east', half, open: false }])
  t.is((await houseWalk([1, 64, 5], [6, 64, 5], iron)).used, []) // an iron door does not open by hand: leaves it alone
}
CASES['physics: never walks into a block it is pressed against'] = async t => {
  const AABB = require('prismarine-physics/lib/aabb'); require('../src/connection/engine').fixPhysics(AABB)
  const bad = []
  for (let b = -300; b <= 300; b++) for (const [axis, dir] of [['X', 1], ['X', -1], ['Z', 1], ['Z', -1]]) {
    const box = (lo, hi, y0, y1) => axis === 'X' ? new AABB(lo, y0, 0, hi, y1, 1) : new AABB(0, y0, lo, 1, y1, hi)
    const wall = dir > 0 ? box(b, b + 1, 0, 1) : box(b - 1, b, 0, 1); const me = b - dir * 0.3
    if (Math.abs(wall['computeOffset' + axis](box(me - 0.3, me + 0.3, 0.42, 2.22), dir * 0.1)) > 1e-6) bad.push(axis + dir + '@' + b)
  }
  const free = new AABB(5, 0, 0, 6, 1, 1).computeOffsetX(new AABB(4, 0, 0, 4.6, 1, 1), 0.1); t.is([bad, free], [[], 0.1])
}
// On a block 20 above the ground: it leans out over the edge to put a block there, then the goal changes. The real physics library
const leanOut = async (fix, then) => {
  const registry = require('prismarine-registry')('1.21.11'); const { Vec3 } = require('vec3'); const { Physics, PlayerState } = require('prismarine-physics'); const { edgeFix } = require('../src/connection/engine')
  const stone = registry.blocksByName.stone; const air = registry.blocksByName.air
  const blockAt = p => { const q = p.floored(); const full = q.y < 44 || (q.y === 63 && q.x === 0 && (q.z === 0 || q.z === 1)); return { ...(full ? stone : air), type: (full ? stone : air).id, position: q, shapes: full ? [[0, 0, 0, 1, 1, 1]] : [], boundingBox: full ? 'block' : 'empty', getProperties: () => ({}) } }
  const world = { getBlock: blockAt }; const goals = []; const goal = { name: 'goal' }
  const bot = { registry, blockAt, physics: Physics(registry, world), pathfinder: { goal, setGoal: (g, dynamic) => goals.push([g.name, dynamic]) }, entity: { position: new Vec3(0.5, 64, 0.5), velocity: new Vec3(0, 0, 0), yaw: 0, pitch: 0, onGround: true, effects: {}, attributes: {}, height: 1.8 }, version: '1.21.11', inventory: { slots: [] }, jumpTicks: 0, jumpQueued: false, fireworkRocketDuration: 0, game: { gameMode: 'survival' } }
  if (fix) edgeFix(bot)
  const walk = async (keys, ticks) => { for (let i = 0; i < ticks; i++) { await new Promise(resolve => setImmediate(resolve)); if (goals.length) keys = {}; bot.physics.simulatePlayer(new PlayerState(bot, { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false, ...keys }), world).apply(bot) } } // a goal that is set again: the old way is dropped
  await walk({ forward: true, sneak: true }, 60); const out = bot.entity.position.z; await walk(then, 40) // yaw 0: towards smaller z
  return { leaned: out < 0, y: Math.round(bot.entity.position.y), firm: bot.entity.position.z > 0, yaw: bot.entity.yaw, goals }
}
CASES['leaning out over a deep edge it does not let go of the sneak key: back onto its block, and a new way from there'] = async t => {
  t.is((await leanOut(false, { forward: true })).y < 60, true) // without the fix it falls
  for (const then of [{ forward: true }, {}, { forward: true, sprint: true }]) { const r = await leanOut(true, then); t.is([r.leaned, r.y, r.firm, r.goals], [true, 64, true, [['goal', false]]]) }
  t.is(await leanOut(true, { forward: true, sneak: true }), { leaned: true, y: 64, firm: false, yaw: 0, goals: [] }) // still putting the block: nobody interferes
}
CASES['sneaking holds it at an edge, also with a wall beside it: the library took that for ground, and it fell'] = async t => {
  const registry = require('prismarine-registry')('1.21.11'); const { Vec3 } = require('vec3'); const { Physics, PlayerState } = require('prismarine-physics'); const { edgeFix } = require('../src/connection/engine')
  const stone = registry.blocksByName.stone; const air = registry.blocksByName.air; const wall = ['1,64,0', '1,64,-1', '1,64,-2'] // along its side and on over the edge, with nothing below
  const blockAt = p => { const q = p.floored(); const b = q.y < 44 || `${q.x},${q.y},${q.z}` === '0,63,0' || wall.includes(`${q.x},${q.y},${q.z}`) ? stone : air; return { ...b, type: b.id, position: q, shapes: b === stone ? [[0, 0, 0, 1, 1, 1]] : [], getProperties: () => ({}) } }
  const falls = fix => { // sneaks around at random, 200 times 15 seconds; the same steps every time
    let n = 0; let seed = 7; const random = () => (seed = seed * 16807 % 2147483647) / 2147483647; const world = { getBlock: blockAt }
    for (let run = 0; run < 200; run++) {
      const bot = { registry, blockAt, physics: Physics(registry, world), pathfinder: { goal: null, setGoal () {} }, entity: { position: new Vec3(0.5, 64, 0.5), velocity: new Vec3(0, 0, 0), yaw: 0, pitch: 0, onGround: true, effects: {}, attributes: {}, height: 1.8 }, version: '1.21.11', inventory: { slots: [] }, jumpTicks: 0, jumpQueued: false, fireworkRocketDuration: 0, game: { gameMode: 'survival' } }
      if (fix) edgeFix(bot)
      let forward = true
      for (let i = 0; i < 300 && bot.entity.position.y > 63.9; i++) { if (i % 12 === 0) { bot.entity.yaw = random() * 6.28; forward = random() < 0.5 } bot.physics.simulatePlayer(new PlayerState(bot, { forward, back: !forward, left: false, right: false, jump: false, sprint: false, sneak: true }), world).apply(bot) }
      if (bot.entity.position.y <= 63.9) n++
    }
    return n
  }
  t.is(falls(false) > 20, true); t.is(falls(true), 0)
}
CASES['never digs next to lava or into a build'] = async t => {
  t.world({ at: [0.5, 64, 0.5], blocks: [[5, 60, 0, 'stone'], [6, 60, 0, 'lava'], [-9, 60, 0, 'stone'], [-9, 60, 2, 'oak_planks'], [0, 60, 14, 'stone']], inv: { stone_pickaxe: 1 } }); t.order('get 1 stone')
  t.is(await t.cmd('mine', { block: 'stone', count: 1 }), 'mined 1/1 stone'); t.is([(await t.info([5, 60, 0])).block, (await t.info([-9, 60, 0])).block, (await t.info([0, 60, 14])).block], ['stone', 'stone', 'air'])
}
CASES['a walk that never ends is started again, then done by hand, but not for ever'] = async t => {
  t.world({ set: { hangAt: 30, hangs: 1 } }); t.is(await t.cmd('goto', { x: 30, y: 64, z: 0 }), 'at 30,64,0: 30,64,0'); t.is((await t.cmd('events', { n: 20 })).includes('digging and swimming'), false)
  t.world({ set: { hangAt: 50, hangs: 99 } }); t.has(await t.cmd('goto', { x: 50, y: 64, z: 0 }), 'at 50,64,0'); t.has(await t.cmd('events', { n: 20 }), 'digging and swimming where needed')
  t.world({ blocks: cell, set: { pos: [0.5, 64, 0.5], hangAt: 20, hangs: 99 } }); t.has(await t.cmd('goto', { x: 20, y: 64, z: 0 }), 'stuck, could not get away') // no way at all: gives up
}
CASES['collecting skips what it cannot get to'] = async t => {
  t.world({ set: { hangAt: 4 }, item: ['dirt', 1] }); t.has(await t.cmd('collect'), 'collected 0 drops, 1 out of reach')
  t.world({ set: { hangAt: null } }); t.has(await t.cmd('collect'), 'collected 1 drops') // asked again: tried again
}
CASES['lost drops never cost more of a player build'] = async t => {
  t.world({ change: [64, 65, 66, 67].map(y => [9, y, 0, 'birch_log']), set: { loseDrops: 1 } }); t.order('bring me 2 birch logs')
  const r = t.cmd('bring', { player: 'P', block: 'birch_log', count: 2, last: true }); for (let i = 0; i < 80 && !t.said.includes(MSG.protected); i++) await sleep(50)
  t.chat('P', 'yes'); t.is(await r, 'gave 1 birch_log of 2 asked'); await sleep(50); t.is(t.said.at(-1), 'I could only get 1 of 2.'); t.is((await t.info([9, 66, 0])).block, 'birch_log')
}
CASES['a block out of reach is tried again after cutting'] = async t => {
  t.world({ blocks: [[3, 64, 3, 'birch_log'], [10, 64, 3, 'birch_log']], set: { failWalks: 1 } }); t.order('bring me 2 wood')
  t.is(await t.cmd('bring', { player: 'P', block: 'wood', count: 2, last: true }), 'gave 2 birch_log of 2 asked')
}
CASES['fewer than asked is not called done'] = async t => {
  t.world({ blocks: trees('birch', 3) }); t.order('bring me 5 wood')
  t.has(await t.cmd('bring', { player: 'P', block: 'wood', count: 5, last: true }), 'gave 3 birch_log of 5'); await sleep(100)
  t.is([t.said.at(-1), t.said.includes('Done'), await t.cmd('order')], ['I could only get 3 of 5.', false, 'none'])
}
// Real Minecraft handshakes with a small server of each version
CASES['server version is recognised'] = async t => {
  const { createServer } = require('minecraft-protocol'); const { detect } = require('../src/connection/engine')
  let next = PORT + 200
  const ask = async (version, claim) => {
    const port = ++next
    const s = createServer({ host: '127.0.0.1', port, version, 'online-mode': false, beforePing: r => { if (claim) r.version = claim; return r } }); await new Promise(resolve => s.once('listening', resolve))
    try { return (await detect({ host: '127.0.0.1', port })).version } catch (e) { return `${e.unsupported ? 'UNSUPPORTED ' : ''}${e.message}` } finally { s.close() }
  }
  t.is(await Promise.all(VERSIONS.map(v => ask(v))), VERSIONS)
  t.has(await ask('1.21.11', { name: '99.1', protocol: 5000 }), 'UNSUPPORTED The server runs Minecraft 99.1, which is newer'); t.has(await ask('1.12.2'), 'which is older')
  t.has(await ask('26.1'), 'UNSUPPORTED The server runs Minecraft 26.1, which is newer than the bot supports. The bot supports 1.16.5 to 1.21.11') // Mineflayer could, the bot does not
  t.has(await ask('1.21.11', { name: '26w10a', protocol: 0x40000123 }), 'test version'); t.has(await detect({ host: '127.0.0.1', port: PORT + 199 }).catch(e => e.code || e.message), 'ECONNREFUSED')
  t.is(choose({ name: 'Paper 1.21.7', protocol: 772 }).version, '1.21.7'); t.is(choose({ name: 'My Server', protocol: 772 }).version, '1.21.8')
}

// a large oak: trunk, sideways branches, wild leaves
const largeOak = (x, z, how = '') => [...Array.from({ length: 6 }, (_, i) => [x, 64 + i, z, 'oak_log']), [x + 1, 67, z, 'oak_log:x'], [x + 2, 68, z, 'oak_log:x'], [x, 68, z + 1, 'oak_log:z'],
  ...[[3, 68, 0], [2, 69, 0], [2, 68, 1], [0, 68, 2], [0, 69, 1], [1, 68, 1], [0, 71, 0], [1, 70, 0], [-1, 70, 0]].map(([a, y, c]) => [x + a, y, z + c, 'oak_leaves' + how])]
CASES['in a pool with a high edge: digs a step out of it, does not swim at the wall'] = async t => {
  t.world({ reset: true, blocks: [...row('dirt', 6), [20, 62, 20, 'water'], [20, 63, 20, 'air']], set: { digMs: 2000 } }); t.order('bring me 4 dirt')
  const r = t.cmd('bring', { player: 'P', block: 'dirt', count: 4, last: true }); await t.digging()
  t.world({ set: { pool: true, digMs: 5, pos: [20.5, 62, 20.5], inWater: true, onGround: false } })
  for (let i = 0; i < 60 && !(await t.cmd('events', { n: 60 })).includes('get out ended'); i++) await sleep(100)
  const log = await t.cmd('events', { n: 60 }); t.has(log, 'digging steps out of it'); t.has(log, 'get out ended: on dry land'); t.is(log.includes('by hand'), false)
  const sides = []; for (const [x, z] of [[21, 20], [19, 20], [20, 21], [20, 19]]) sides.push((await t.info([x, 63, z])).block)
  t.is(sides.filter(b => b === 'air').length, 1); t.has(await r, 'gave 4 dirt')
}
CASES['under water with a ceiling above: starts from where it is, not from inside the ceiling'] = async t => {
  t.world({ reset: true, blocks: [...row('dirt', 6), [20, 59, 20, 'water'], [20, 60, 20, 'water']], set: { digMs: 2000 } }); t.order('bring me 4 dirt')
  const r = t.cmd('bring', { player: 'P', block: 'dirt', count: 4, last: true }); await t.digging()
  t.world({ set: { pool: true, digMs: 5, pos: [20.5, 59, 20.5], inWater: true, onGround: false } })
  await t.until(async () => (await t.cmd('events', { n: 80 })).includes('get out ended'), 20000)
  const log = await t.cmd('events', { n: 80 }); t.has(log, 'digging steps out of it'); t.is(/could not step to 2[01],6[2-4],/.test(log), false); t.has(await r, 'gave 4 dirt')
}
CASES['in a hole with water behind every wall: digs out all the same'] = async t => {
  const behind = [[22, 20], [18, 20], [20, 22], [20, 18]].map(([x, z]) => [x, 63, z, 'water'])
  t.world({ reset: true, blocks: [...row('dirt', 6), [20, 62, 20, 'water'], [20, 63, 20, 'air'], ...behind], set: { digMs: 2000 } }); t.order('bring me 4 dirt')
  const r = t.cmd('bring', { player: 'P', block: 'dirt', count: 4, last: true }); await t.digging()
  t.world({ set: { pool: true, digMs: 5, pos: [20.5, 62, 20.5], inWater: true, onGround: false } })
  for (let i = 0; i < 80 && !(await t.cmd('events', { n: 60 })).includes('get out ended'); i++) await sleep(100)
  t.has(await t.cmd('events', { n: 60 }), 'get out ended: on dry land'); t.has(await r, 'gave 4 dirt')
}
CASES['in the water while it thinks: treads water, and a hop is no breath'] = async t => {
  t.world({ reset: true, blocks: [...row('dirt', 6), [20, 62, 20, 'water'], [20, 63, 20, 'air']], set: { digMs: 2000 } }); t.order('bring me 4 dirt')
  const r = t.cmd('bring', { player: 'P', block: 'dirt', count: 4, last: true }); await t.digging()
  t.world({ set: { pool: true, digMs: 600, pos: [20.5, 62, 20.5], inWater: true, onGround: false } }); await sleep(600)
  const jump = async () => { const k = (await t.info()).keys.filter(x => x[0] === 'jump').pop(); return !!k && k[1] }
  t.is(await jump(), true) // no way yet
  await sleep(1900); t.world({ set: { oxygen: 5 } }); await sleep(900); t.has(await t.cmd('events', { n: 40 }), 'surfacing first'); t.is(await jump(), true) // the digging it broke off let go of the key
  t.world({ set: { inWater: false } }); await sleep(400); t.is((await t.cmd('events', { n: 40 })).includes('breathing again'), false)
  t.world({ set: { inWater: true, oxygen: 20 } }); t.has(await r, 'gave 4 dirt')
}
CASES['wood: the supports of a mine far below are no trees'] = async t => {
  t.world({ reset: true, blocks: [[3, 45, 3, 'oak_log'], [3, 46, 3, 'oak_log'], ...trees('birch', 3, 24)] }); t.ask('bring me 5 wood'); await sleep(1500)
  t.is((await t.cmd('events', { n: 60 })).includes('cannot get oak_log'), false); t.is((await t.info([3, 45, 3])).block, 'oak_log'); t.is((await t.info([24, 64, 3])).block, 'air')
}
CASES['a tree out of reach: the search does not go back to every log of it'] = async t => {
  t.world({ reset: true, blocks: trees('birch', 5, 24), set: { failWalks: 200 } }); t.ask('bring me 2 wood'); await sleep(2500)
  const log = await t.cmd('events', { n: 80 }); t.has(log, 'cannot get birch_log'); t.has(log, 'looking further'); t.is(log.includes('there was some at 24'), false)
}
CASES['a large oak with sideways branches is a tree: all of it is cut, then the next one'] = async t => {
  t.world({ blocks: [...largeOak(8, 6), ...largeOak(8, 12)] }); t.has(await t.cmd('check', { x: 8, y: 66, z: 6 }), 'free'); t.order('bring me 12 wood')
  t.is(await t.cmd('mine', { block: 'wood', count: 12 }), 'mined 12/12 oak_log')
  t.is(await t.cmd('findblock', { block: 'oak_log', count: 30 }).then(r => [r.split(' ').length, r.split(' ').every(p => /,1[23]$/.test(p))]), [6, true])
}
CASES['sideways logs that are no tree stay protected'] = async t => {
  const wall = Array.from({ length: 6 }, (_, i) => [6 + i, 64, 6, 'oak_log:x'])
  t.world({ blocks: [...wall, ...Array.from({ length: 6 }, (_, i) => [6 + i, 65, 7, 'oak_leaves'])] }); t.has(await t.cmd('check', { x: 8, y: 64, z: 6 }), 'near oak_log') // a wall under a tree
  t.world({ blocks: largeOak(20, 6, ':placed') }); t.has(await t.cmd('check', { x: 20, y: 66, z: 6 }), 'near oak_log') // leaves placed by hand
  const gate = [20, 24].flatMap(x => [64, 65, 66].map(y => [x, y, 20, 'oak_log'])); t.world({ blocks: [...gate, ...[20, 21, 22, 23, 24].flatMap(x => [[x, 67, 20, 'oak_log:x'], [x, 68, 20, 'oak_leaves'], [x, 67, 21, 'oak_leaves']])] })
  t.has(await t.cmd('check', { x: 20, y: 65, z: 20 }), 'near oak_log') // a beam on two posts
  t.world({ blocks: [...largeOak(8, 30), [8, 66, 32, 'oak_planks']] }); t.has(await t.cmd('check', { x: 8, y: 66, z: 30 }), 'near oak_planks') // a tree next to a house
}
CASES['one tree at a time, also when another log is nearer'] = async t => {
  t.world({ blocks: [...trees('oak', 6, 6), [6, 64, 5, 'oak_log'], [8, 66, 3, 'oak_log'], [8, 65, 3, 'oak_log'], [8, 64, 3, 'oak_log']] }); t.order('get wood')
  t.is(await t.cmd('mine', { block: 'wood', count: 6 }), 'mined 6/6 oak_log'); t.is((await t.cmd('findblock', { block: 'oak_log', count: 9 })).split(' ').sort(), ['6,64,5', '8,64,3', '8,65,3', '8,66,3'])
}
CASES['before it leaves for another tree it picks up what lies at this one: it walked all the way back for it'] = async t => {
  t.world({ blocks: [...trees('oak', 2, 6), [6, 66, 4, 'oak_log'], [6, 66, 5, 'oak_log'], [6, 66, 6, 'oak_log'], ...trees('oak', 3, 28)], set: { realDrops: true } }); t.order('get wood') // the logs of a branch fall down away from it
  const done = t.cmd('mine', { block: 'wood', count: 7 }); let had = null; const x = i => Number(i.at.split(',')[0])
  await t.until(async () => { const i = await t.info(); if (x(i) >= 17) had = i.inv.oak_log || 0; return had !== null }); t.is(had, 5)
  t.is(await done, 'mined 7/7 oak_log'); t.is((await t.info()).inv, { oak_log: 7 })
}
CASES['a log out of reach is tried again, and does not end the job'] = async t => {
  t.world({ blocks: trees('birch', 5), set: { failWalks: 2 } }); t.order('get wood') // the first two logs cannot be reached at first
  t.is(await t.cmd('mine', { block: 'wood', count: 5 }), 'mined 5/5 birch_log')
}
CASES['a log the server puts back is hit again'] = async t => {
  t.world({ blocks: trees('birch', 3), set: { refuse: 2 } }); t.order('get wood')
  t.is(await t.cmd('mine', { block: 'wood', count: 3 }), 'mined 3/3 birch_log'); const i = await t.info([10, 64, 3]); t.is([i.inv, i.block, i.trace.filter(x => x === 'refused').length], [{ birch_log: 3 }, 'air', 2])
}
CASES['a log that never breaks is not counted'] = async t => {
  t.world({ blocks: trees('birch', 1), set: { refuse: 99 } }); t.order('get wood')
  const r = await t.cmd('mine', { block: 'wood', count: 1 }); t.has(r, 'no unprotected'); t.is((await t.info()).inv, {}); t.has(await t.cmd('check', { x: 10, y: 64, z: 3 }), 'free')
}
CASES['an interrupted dig goes on'] = async t => {
  t.world({ blocks: trees('birch', 3), set: { abort: 2 } }); t.order('get wood'); t.is(await t.cmd('mine', { block: 'wood', count: 3 }), 'mined 3/3 birch_log')
}

// ================================================================ the pipeline: IDs, plans, checks, repairs, cache
CASES['simple orders run without the agent, with an ID and a check'] = async t => {
  t.world({ blocks: trees('birch', 5) }); t.ask('bring me 3 wood please'); await t.idle(); await t.saysOnly('OK', 'Done'); t.is([t.got, await t.events()], [{ birch_log: 3 }, ''])
  const p = await t.cmd('progress', { id: 1 }); t.has(p, '#1 done'); t.has(p, 'plan (code): bring(block=wood count=3)'); t.has(p, 'check#1: handed player=P item=*_log count=3')
}
CASES['a plan of the agent runs as a whole; the same words need no agent the second time'] = async t => {
  t.world({ blocks: [...trees('oak', 6), ...row('dirt', 6)] }); t.order('some building stuff'); await sleep(60); const e = await t.events(); t.has(e, '[instruction] #1 P: some building stuff'); t.has(e, '# state of the bot'); t.has(e, 'hp 20')
  t.has(await t.cmd('plan', { id: 1, steps: [{ cmd: 'bring', args: { block: 'wood', count: 2 } }, { cmd: 'bring', args: { block: 'dirt', count: 2 } }] }), '#1 planned: 2 steps'); await t.idle()
  t.is([t.got, t.said, await t.events()], [{ oak_log: 2, dirt: 2 }, ['OK', 'Done'], '']); t.order('Some building stuff'); await t.idle(); t.is([t.got, await t.events()], [{ oak_log: 4, dirt: 4 }, '']); t.has(await t.cmd('progress', { id: 2 }), 'plan (cache)')
}
CASES['a wrong plan is refused with the reason, the order stays open'] = async t => {
  t.order('some stuff'); await sleep(60); t.has(await t.cmd('plan', { id: 1, steps: [{ cmd: 'fly' }] }), 'step 1: "fly" is no command for a plan'); t.has(await t.cmd('plan', { id: 1, steps: [{ cmd: 'bring', args: {} }] }), 'bring needs block')
  t.has(await t.cmd('plan', { id: 9, steps: [{ cmd: 'come' }] }), 'no open order 9'); t.has(await t.cmd('plan', { id: 1, steps: [{ cmd: 'come' }], check: [{ is: 'magic' }] }), 'no kind "magic"'); t.has(await t.cmd('queue'), '#1 planning')
}
CASES['the check finds what the command did not: no Done before it is true'] = async t => {
  t.world({ inv: { bread: 1 } }); t.order('look at me but really give bread'); await sleep(60); await t.events()
  await t.cmd('plan', { id: 1, steps: [{ cmd: 'look', args: { player: 'P' } }], check: [{ is: 'handed', player: 'P', item: 'bread', count: 1 }] }); await t.idle()
  t.is([t.got, t.said.at(-1)], [{ bread: 1 }, 'Done']); t.has(await t.cmd('events', { n: 40 }), 'check#1 not passed'); t.has(await t.cmd('events', { n: 40 }), 'repair 1: give') // repaired by code
}
CASES['a problem goes back to the agent, a new plan finishes the order'] = async t => {
  t.world({ blocks: cell, set: { failWalks: 99 } }); t.ask('come here'); for (let i = 0; i < 60 && !(await t.cmd('queue')).includes('problem'); i++) await sleep(50); const e = await t.events(); t.has(e, '[problem] #1 P: come here | step 1/1 come(): No path to the goal!'); t.is(t.said.includes('Done'), false)
  t.world({ set: { failWalks: 0 } }); await t.cmd('plan', { id: 1, steps: [{ cmd: 'come' }] }); await t.idle(); t.is(t.said.at(-1), 'Done')
}
CASES['the agent does not answer: the player is told'] = async t => { t.order('some stuff'); await t.idle(6000); t.is([MSG.cant.includes(t.said.at(-1)), await t.cmd('queue')], [true, 'none']) }
CASES['the agent asks for a yes itself'] = async t => {
  t.order('some huge thing'); await sleep(60); await t.events(); t.has(await t.cmd('say', { id: 1, msg: 'confirm' }), 'after a yes'); await t.saysOnly(MSG.confirm); t.is(await t.events(), ''); t.chat('P', 'yes'); await sleep(150); t.has(await t.events(), '(confirmed)')
}
CASES['cancel one order by its ID, the others go on'] = async t => {
  t.world({ blocks: row('dirt', 9), set: { digMs: 200 } }); t.ask('bring me 2 dirt'); t.ask('bring me 5 dirt'); t.ask('bring me 1 dirt'); await sleep(150); t.chat('P', '@cancel 2'); await t.idle(); t.is(t.got, { dirt: 3 }); t.has(await t.cmd('progress', { id: 2 }), 'cancelled')
}
CASES['stop empties the queue'] = async t => {
  t.world({ blocks: row('dirt', 9), set: { digMs: 300 } }); for (let i = 0; i < 3; i++) t.ask('bring me 2 dirt'); await sleep(200); t.chat('P', '!stop'); await sleep(100); t.is(await t.cmd('queue'), 'none'); await sleep(900); t.is(t.got, {})
}
CASES['IDs grow on, also after a restart'] = async t => {
  const { createOrderLog } = require('../src/bot/memory'); const f = path.join(os.tmpdir(), `claudeflayer-orders-${process.pid}.json`)
  const a = createOrderLog(f); t.is([a.nextId(), a.nextId()], [1, 2]); a.put({ id: 2, text: 'x' }); a.flush(); const b = createOrderLog(f); t.is([b.nextId(), b.get(2).text], [3, 'x']); fs.rmSync(f)
}
CASES['the plan cache has limits and forgets'] = async t => {
  const { createPlanCache, createMemo, LIMITS } = require('../src/bot/memory'); const f = path.join(os.tmpdir(), `claudeflayer-plans-${process.pid}.json`)
  const c = createPlanCache(f, 'v1'); const come = p => ({ steps: [{ cmd: 'come', args: { player: p } }], check: [] })
  c.put('Come, now!', 'P', come('P')); t.is(c.get('come now', 'Q').steps[0].args.player, 'Q'); t.is(c.put('dig there', 'P', { steps: [{ cmd: 'dig', args: { x: 1, y: 2, z: 3 } }], check: [] }), false) // made for one moment
  for (let i = 0; i < LIMITS.plans + 20; i++) c.put(`order ${i} of many`, 'P', come('P')); t.is(c.size(), LIMITS.plans); c.flush(); t.is([createPlanCache(f, 'v1').size(), createPlanCache(f, 'v2').size()], [LIMITS.plans, 0]) // v2: the commands changed
  const m = createMemo(2); let made = 0; const make = () => ++made; m('a', make); m('a', make); m('b', make); m('c', make); m('a', make); t.is(made, 4); fs.rmSync(f)
}
CASES['follow: plans again after a few steps of the player, not in the middle of digging'] = async t => {
  const { Vec3 } = require('vec3'); const { followGoal } = require('../src/bot/movement'); const { goals } = require('mineflayer-pathfinder')
  let mining = false; const player = { position: new Vec3(6, 64, 0) }
  const bot = { entity: { position: new Vec3(0, 64, 0) }, pathfinder: { isMining: () => mining, isBuilding: () => false } }
  const g = followGoal(goals, bot, player, 7, 3); const at = x => { player.position = new Vec3(x, 64, 0); return g.hasChanged() }
  t.is([at(6.9), at(9), at(10), at(12)], [false, false, true, false]) // near enough · too little · set off · just planned
  mining = true; t.is(at(20), false); mining = false; t.is([g.hasChanged(), g.x], [true, 20])
}
CASES['follow: frees its head before it sets off'] = async t => {
  t.world({ blocks: [[0, 65, 0, 'oak_leaves']], set: { pos: [0.5, 64, 0.5] } }); t.ask('follow me'); await sleep(400); t.is((await t.info([0, 65, 0])).block, 'air')
}
CASES['step blocks: into the column before it builds up there; back after one to the side, whatever its height'] = async t => {
  const { Vec3 } = require('vec3'); const bot = new (require('events'))(); bot.entity = { position: new Vec3(1.5, 71, 0.5) }
  require('../src/connection/engine').towerFix(bot); const node = (x, y, place = []) => ({ x, y, z: 0, toBreak: [], toPlace: place })
  const up = { x: 2, y: 71, z: 0, dx: 0, dy: 1, dz: 0, jump: true }
  let path = [node(2, 73, [up])]; bot.emit('path_update', { path }); t.is([path.length, path[0].x, path[0].y, path[0].z, path[0].toPlace.length], [2, 2.5, 72, 0.5, 0])
  bot.entity.position = new Vec3(2.4, 72, 0.6); path = [node(2, 73, [up])]; bot.emit('path_update', { path }); t.is(path.length, 1) // is in it
  const aside = { x: 2, y: 71, z: 0, dx: 1, dy: 0, dz: 0, returnPos: new Vec3(2, 72, 0) }; path = [node(3, 72, [aside])]; bot.emit('path_update', { path })
  const back = () => { const p = aside.returnPos.clone().clone().offset(0.5, 0, 0.5); return [p.x, p.y, p.z] } // the way the library asks for it
  bot.entity.position = new Vec3(2.1, 73, 0.6); t.is(back(), [2.5, 73, 0.5]); bot.entity.position = new Vec3(9.5, 73, 0.5); t.is(back(), [9.5, 73, 0.5])
}
CASES['swimming: the points of a way lie where it floats, not below; the last one and those on land stay'] = async t => {
  const { Vec3 } = require('vec3'); const bot = new (require('events'))(); const block = n => ({ name: n, boundingBox: n === 'stone' ? 'block' : 'empty' })
  bot.blockAt = p => block(p.x < 5 ? (p.y < 62 ? 'water' : 'air') : p.y < 62 ? 'stone' : 'air')
  require('../src/connection/engine').swimFix(bot); const at = (x, y, more) => ({ x: x + 0.5, y, z: 0.5, toBreak: [], toPlace: [], ...more })
  const first = at(1, 61); const path = [first, at(2, 59), at(3, 61, { toBreak: [new Vec3(3, 61, 0)] }), at(6, 62), at(4, 61)]
  bot.emit('path_update', { path }); t.is(path.map(n => n.y), [61.9, 59, 61, 62, 61]); t.is(first.y, 61) // the search keeps its own
}
CASES['follow ends with the next order'] = async t => {
  t.world({ blocks: row('dirt', 3) }); t.ask('follow me'); await sleep(300); t.has(await t.cmd('queue'), 'follow'); t.ask('bring me 1 dirt'); await t.idle(); t.is(t.got, { dirt: 1 }); t.has(await t.cmd('progress', { id: 1 }), 'done')
}
CASES['into the boat with the player, and out again'] = async t => {
  t.world({ boat: [6, 'P'] }); for (let i = 0; i < 40 && !(await t.info()).riding; i++) await sleep(100); t.is((await t.info()).riding, true) // idle: at once
  t.world({ outOfBoat: true }); for (let i = 0; i < 20 && (await t.info()).riding; i++) await sleep(100); t.is((await t.info()).riding, false)
}
CASES['the boat of the player is full: the one next to it'] = async t => { t.world({ boat: [9] }); t.world({ boat: [6, 'P'] }); t.ask('get in the boat'); await t.idle(); t.is((await t.info()).riding, true); t.is(t.said.at(-1), 'Done') }
CASES['leftovers stay in the inventory, nothing is thrown out by itself'] = async t => {
  t.world({ inv: { dirt: 3, stone_pickaxe: 1 }, blocks: trees('oak', 5) }); t.ask('bring me 2 planks'); await t.idle(); await sleep(900); const { inv } = await t.info(); t.is(inv, { dirt: 3, stone_pickaxe: 1, oak_planks: 2 }) // 2 of the 4 planks were left
}
CASES['what an order was for is kept'] = async t => {
  t.world({ blocks: trees('oak', 3) }); t.order('get wood'); await t.cmd('mine', { block: 'wood', count: 3 }); await t.idle(); await sleep(900); t.is((await t.info()).inv, { oak_log: 3 })
}
CASES['what it carries is handed over by bring, so a loss on the way is replaced'] = async t => {
  t.world({ inv: { dirt: 2 } }); t.ask('bring me 2 dirt'); await t.idle(15000)
  t.has(await t.cmd('events', { n: 30 }), '#1 by code: bring(block=dirt count=2)'); t.is(t.said.at(-1), 'Done')
}
CASES['a lake in the way: swims to the other side, is not taken for a fall into the water'] = async t => {
  const lake = []; for (let x = 10; x <= 24; x++) for (let z = -12; z <= 12; z++) lake.push([x, 63, z, 'water'])
  t.world({ blocks: lake, set: { pos: [8, 64, 0], failWalks: 6 } }); t.order('go over there'); const r = t.cmd('goto', { x: 40, y: 64, z: 0 })
  await r
  const log = await t.cmd('events', { n: 40 }); t.is([log.includes('swimming across 15 blocks'), log.includes('swimming out')], [true, false])
}
CASES['a creeper closer than 8: runs away, whatever it is doing, and goes on when it no longer follows'] = async t => {
  t.world({ inv: { dirt: 5 }, set: { takes: false } }); t.order('give me dirt'); t.world({ mobs: [['creeper', -9]] }); await sleep(600)
  t.is((await t.cmd('events', { n: 40 })).includes('running away'), false) // 9 blocks: not yet
  t.world({ mobs: [['creeper', 6]] }); await sleep(700)
  const [x, , z] = (await t.info()).at.split(',').map(Number); t.is(Math.hypot(x - 6, z) >= 14, true)
  t.has(await t.cmd('events', { n: 40 }), 'running away from a creeper'); t.world({ gone: 'creeper' }); await sleep(600); t.has(await t.cmd('events', { n: 40 }), 'run away ended')
}
CASES['a creeper and no way out: two blocks between them, opened again when it has gone'] = async t => {
  const rock = []; for (let x = -1; x <= 7; x++) for (const [y, z] of [[64, -1], [65, -1], [64, 1], [65, 1], [66, 0], [66, 1], [66, -1]]) rock.push([x, y, z, 'stone']); rock.push([-1, 64, 0, 'stone'], [-1, 65, 0, 'stone'])
  t.world({ blocks: rock, inv: { cobblestone: 4 }, mobs: [['creeper', 6]] }); await sleep(900)
  const at = async (...p) => (await t.info(p)).block; t.is([await at(1, 64, 0), await at(1, 65, 0), (await t.info()).at], ['cobblestone', 'cobblestone', '0,64,0'])
  t.has(await t.cmd('check', { x: 1, y: 64, z: 0 }), 'holding off a creeper') // no way goes through it now
  t.world({ gone: 'creeper' }); await t.until(async () => await at(1, 64, 0) === 'air' && await at(1, 65, 0) === 'air'); t.is([await at(1, 64, 0), await at(1, 65, 0)], ['air', 'air'])
}
CASES['its own step block is no build, what it builds and what players place is'] = async t => {
  const { Vec3 } = require('vec3'); const at = new Vec3(5, 64, 5); const block = (p, name) => ({ name, type: name === 'air' ? 0 : 1, boundingBox: name === 'air' ? 'empty' : 'block', position: p })
  const ctx = { Vec3, memory: { zoneAt: () => null, playerBlocks: new Set(), save () {} }, opt: n => ({ ...require('../src/config/tuning')[n] }), creeperFrom: () => 99, bot: { players: {}, blockAt: p => block(p, p.equals(at) ? 'cobblestone' : 'air') } }
  const p = require('../src/bot/protection').createProtection(ctx); const put = () => p.onPlaced(block(at, 'air'), block(at, 'cobblestone'))
  t.has(p.isProtected(at), 'near cobblestone')
  put(); t.is(p.isProtected(at), null)
  ctx.memory.playerBlocks.add('5,64,5'); t.has(p.isProtected(at), 'player-placed'); ctx.memory.playerBlocks.clear()
  p.markPlacing(); put(); t.has(p.isProtected(at), 'near cobblestone')
}
CASES['a step block that the server first refused and then put there all the same: its own, or it is locked in by it'] = async t => {
  const { Vec3 } = require('vec3'); const at = new Vec3(5, 64, 5); const block = (p, name) => ({ name, type: name === 'air' ? 0 : name.length, boundingBox: name === 'air' ? 'empty' : 'block', position: p }); let name = 'cobblestone'
  const player = { username: 'P', entity: { position: new Vec3(6, 64, 5) } }
  const ctx = { Vec3, memory: { zoneAt: () => null, playerBlocks: new Set(), save () {} }, opt: n => ({ ...require('../src/config/tuning')[n] }), creeperFrom: () => 99, bot: { username: 'Bot', entity: { position: new Vec3(9, 64, 5) }, players: { P: player }, blockAt: p => block(p, p.equals(at) ? name : 'air') } }
  const p = require('../src/bot/protection').createProtection(ctx); const appears = () => p.onBlockUpdate(block(at, 'air'), block(at, name))
  p.placing(at, 'cobblestone'); appears(); t.is(p.isProtected(at), null)
  appears(); t.has(p.isProtected(at), 'player-placed'); ctx.memory.playerBlocks.clear() // used up: the same block once more is the player's
  name = 'oak_planks'; p.placing(at, 'cobblestone'); appears(); t.has(p.isProtected(at), 'player-placed'); ctx.memory.playerBlocks.clear() // another block: the player's too
  name = 'cobblestone'; p.markPlacing(); p.placing(at, name); appears(); t.has(p.isProtected(at), 'near cobblestone') // of a build
}
CASES['engine: ores are dug as fast as their pickaxe allows, in every version'] = async t => {
  const { digTimeFix } = require('../src/connection/engine')
  for (const version of ['1.16.5', '1.18.2', '1.20.6', '1.21.4', '1.21.11']) {
    const registry = require('prismarine-registry')(version); digTimeFix(registry); const Block = require('prismarine-block')(registry); const slow = []
    const speed = { stone_pickaxe: 4, iron_pickaxe: 6, diamond_pickaxe: 8 }
    for (const b of registry.blocksArray) {
      const tool = b.diggable && b.hardness > 0 && Object.keys(speed).find(n => b.harvestTools && b.harvestTools[registry.itemsByName[n].id]); if (!tool) continue
      const ms = Block.fromStateId(b.defaultState, 0).digTime(registry.itemsByName[tool].id, false, false, false, [], {}); const right = Math.ceil(b.hardness * 30 / speed[tool]) * 50
      if (Math.abs(ms - right) > 50) slow.push(`${b.name} with ${tool}: ${ms} ms, not ${right}`)
    }
    t.is([version, slow], [version, []])
  }
}
CASES['a walk that found no way gives its goal up, a new goal stays'] = async t => {
  const P = { goal: null, setGoal: g => { P.goal = g }, goto: async g => { P.goal = g; await sleep(5); if (g.quiet) return; if (g.far) throw new Error('No path to the goal!') } }
  require('../src/connection/engine').goalFix({ pathfinder: P })
  await P.goto({ far: true }).catch(() => {}); t.is(P.goal, null)
  await P.goto({ quiet: true }); t.is(P.goal, null) // no first step: it ends without an error
  const walk = P.goto({ far: true }).catch(() => {}); P.goal = 'next'; await walk; t.is(P.goal, 'next')
}
CASES['the player stands by and picks up what it digs: that counts, no more than asked'] = async t => {
  t.world({ blocks: row('dirt', 12), set: { grabs: 5 } }); t.ask('bring me 5 dirt'); await t.idle(); t.is([t.got, t.said.at(-1)], [{}, 'Done']) // all of it: nothing left to throw
  t.world({ reset: true, blocks: row('dirt', 12), set: { grabs: 2 } }); t.ask('bring me 5 dirt'); await t.idle(); t.is([t.got, t.said.at(-1)], [{ dirt: 3 }, 'Done'])
}
CASES['a player beside it: goes some steps away before it digs down'] = async t => {
  const deep = []; for (let x = -20; x <= 20; x++) for (let z = -20; z <= 20; z++) deep.push([x, 60, z, 'stone'])
  t.world({ blocks: deep, inv: { stone_pickaxe: 1 }, pat: [2, 64, 0] }); t.ask('bring me 3 stone'); await t.idle(20000); t.is([t.got, t.said.at(-1)], [{ cobblestone: 3 }, 'Done'])
  let near = 0; for (let x = -3; x <= 7; x++) for (let z = -5; z <= 5; z++) if ((await t.info([x, 60, z])).block !== 'stone' || (await t.info([x, 63, z])).block !== 'grass_block') near++
  t.is(near, 0)
}
CASES['the bag is full: asks whether earth or stone may go, drops one stack after a yes, nothing without'] = async t => {
  const full = { iron_ingot: 64, cobblestone: 64, tuff: 20 }; const world = { blocks: row('dirt', 6), inv: full, set: { slots: 3, realDrops: true } }
  t.world({ ...world, inv: { iron_ingot: 64, bread: 9, coal: 9 } }); t.ask('bring me 3 dirt'); await t.idle(); t.is([t.got, t.said.at(-1)], [{}, MSG.bagFullNo]) // nothing it could drop
  t.world({ reset: true, ...world }); t.ask('bring me 3 dirt'); await t.asked('bagFull'); t.chat('P', 'no'); await t.idle(); t.is([t.got, t.said.at(-1), (await t.info()).inv], [{}, MSG.bagFullNo, full])
  t.world({ reset: true, ...world }); t.ask('bring me 3 dirt'); await t.asked('bagFull', 2); t.chat('P', 'yes'); await t.idle(); const { inv } = await t.info(); t.is([t.got.dirt, t.said.at(-1), inv.iron_ingot, inv.cobblestone], [3, 'Done', 64, 64])
}
CASES['stone tools from nothing: cobblestone, not the stone from deep down'] = async t => {
  t.world({ blocks: [...row('stone', 6), ...Array.from({ length: 6 }, (_, i) => [3 + i, 63, 8, 'deepslate'])], inv: { stick: 4, crafting_table: 1, wooden_pickaxe: 1 } }); t.ask('make me a stone sword'); await t.idle(20000); t.is([t.got, t.said.at(-1)], [{ stone_sword: 1 }, 'Done'])
}
CASES['takes its step blocks away again: never the one it stands on with a deep drop below'] = async t => {
  const steps = []; const deep = [] // a floor of step blocks over a pit
  for (let x = -2; x <= 5; x++) for (let z = -2; z <= 2; z++) { if ((x + z) % 2 === 0) steps.push([x, 63, z, 'dirt']); for (let y = 56; y < 63; y++) deep.push([x, y, z, 'air']) }
  steps.sort((a, b) => Math.hypot(a[0] - 4, a[2]) - Math.hypot(b[0] - 4, b[2])) // the one it stands on after the wood first
  t.world({ blocks: [...deep, ...steps, [3, 64, 0, 'birch_log'], [3, 65, 0, 'birch_log']], inv: { stone_axe: 1 }, set: { digMs: 250 } }); t.order('get 2 wood')
  const r = t.cmd('mine', { block: 'wood', count: 2 }); await sleep(120); t.world({ put: steps }); t.has(await r, 'mined 2/2')
  t.is((await t.info()).fell, 0); t.has(await t.cmd('events', { n: 60 }), 'step blocks down again')
}
CASES['leaves: any kind, only with shears'] = async t => {
  const leaves = Array.from({ length: 4 }, (_, i) => [6, 64, i, 'birch_leaves'])
  t.world({ blocks: leaves, inv: { shears: 1 } }); t.ask('bring me 3 leaves'); await t.idle(); t.is([t.got, t.said.at(-1)], [{ birch_leaves: 3 }, 'Done'])
  t.world({ reset: true, blocks: leaves }); t.order('get 2 leaves'); t.has(await t.cmd('mine', { block: 'leaves', count: 2 }), 'iron_ore needs a stone_pickaxe'); t.is(t.said.at(-1), "Can't find wood.") // for the pickaxe for the iron for the shears
}
CASES['a creeper around the corner: it counts when it can walk to the bot, not behind a wall'] = async t => {
  const wall = gap => { const out = []; for (let z = -9; z <= 9; z++) for (const y of [64, 65, 66]) if (z !== gap) out.push([2, y, z, 'stone']); return out }
  t.world({ blocks: wall(99), mobs: [['creeper', 5]], set: { blind: true } }); await sleep(700); t.is((await t.cmd('events', { n: 20 })).includes('running away'), false)
  t.world({ blocks: [[2, 64, 2, 'air'], [2, 65, 2, 'air']] }); await sleep(700); t.has(await t.cmd('events', { n: 20 }), 'running away from a creeper')
}
CASES['what stands by a creeper comes last'] = async t => {
  t.world({ inv: { stone_axe: 1 }, blocks: [...trees('birch', 3, 14), ...trees('birch', 3, -28)], mobs: [['creeper', 16]] }); t.order('get 2 wood')
  t.has(await t.cmd('mine', { block: 'wood', count: 2 }), 'mined 2/2'); t.is([(await t.info([14, 64, 3])).block, (await t.info([-28, 64, 3])).block], ['birch_log', 'air'])
}
CASES['a creeper interrupts an order, which goes on afterwards'] = async t => {
  t.world({ blocks: Array.from({ length: 12 }, (_, i) => [9 + i, 63, 3, 'dirt']), set: { digMs: 300 } }); t.ask('bring me 6 dirt'); await sleep(500)
  t.world({ mobs: [['creeper', 13]], chase: 0.1 }); await sleep(900); t.world({ gone: 'creeper' }); await t.idle(20000)
  const log = await t.cmd('events', { n: 60 }); t.has(log, 'running away from a creeper'); t.has(log, 'resuming bring'); t.is([t.got, t.said.at(-1)], [{ dirt: 6 }, 'Done'])
}
CASES['a creeper is never fought: not when it is hurt, not for an order'] = async t => {
  t.world({ inv: { stone_sword: 1 }, mobs: [['creeper', 5]], hurt: true }); await sleep(500); t.is((await t.cmd('events', { n: 20 })).includes('fighting'), false)
  t.world({ reset: true, inv: { stone_sword: 1 }, mobs: [['creeper', 14]] }); t.ask('kill the creeper'); await t.idle(); t.is([MSG.cant.includes(t.said.at(-1)), (await t.info()).hits], [true, []])
}
CASES['baby animals are left alone unless the player asks for one'] = async t => {
  t.world({ inv: { stone_axe: 1 }, mobs: [['cow', 8, 'beef', false, true], ['cow', 14, 'beef']] }); t.ask('kill a cow'); await t.idle(); t.is([t.said.at(-1), t.got], ['Done', { beef: 2 }])
  t.ask('bring me 1 raw beef'); await t.idle(20000); t.has(t.said.at(-1), "Can't find") // only the baby is left
  t.ask('kill the baby cow'); await t.idle(); t.is(t.said.at(-1), 'Done')
}
CASES['no sword next to a baby animal: its sweep would hit it too'] = async t => {
  t.world({ inv: { stone_sword: 1 }, mobs: [['cow', 14, 'beef'], ['cow', 15, 'beef', false, true]] }); t.ask('kill a cow'); await t.idle(); t.is((await t.info()).hits, ['hand'])
}
CASES['under water with a ceiling: swims to the nearest air instead of up against the stone'] = async t => {
  const b = []; for (let x = 0; x <= 6; x++) for (const y of [60, 61]) b.push([x, y, 0, 'water']); for (const y of [62, 63]) b.push([6, y, 0, 'water']); b.push([6, 64, 0, 'air'])
  t.world({ blocks: b, set: { pos: [0.5, 60, 0.5], inWater: true, onGround: false, oxygen: 14 } }); await sleep(700)
  t.has(await t.cmd('events', { n: 20 }), 'swimming 9 blocks to the air')
}
CASES['no way on foot: digs and swims there, never without trying to walk first'] = async t => {
  const wall = []; for (let z = -30; z <= 30; z++) for (let y = 64; y <= 66; y++) wall.push([6, y, z, 'dirt'])
  t.world({ blocks: wall, set: { failWalks: 9 } }); t.order('go over there'); await t.cmd('goto', { x: 12, y: 64, z: 0 })
  const log = await t.cmd('events', { n: 30 }); t.has(log, 'digging and swimming where needed'); t.is([(await t.info([6, 64, 0])).block, (await t.info([6, 65, 0])).block, (await t.info([6, 66, 0])).block], ['air', 'air', 'dirt'])
}
CASES['idle: cannot follow the player on foot: goes there with all means, not over and over'] = async t => {
  const wall = []; for (let z = -30; z <= 30; z++) for (let y = 64; y <= 66; y++) wall.push([6, y, z, 'obsidian'])
  t.world({ blocks: wall, pat: [3, 64, 0] }); t.ask('come here'); await t.idle(9000); t.world({ pat: [25, 64, 0], qat: [90, 64, 0], set: { failWalks: 99, noFollow: true } }) // noFollow: no way on foot for the simple walking either
  const tries = async () => (await t.cmd('events', { n: 60 })).split('going there with all means').length - 1
  await t.until(async () => await tries() > 0, 9000); t.is(await tries(), 1); await sleep(3000); t.is(await tries(), 1)
}
CASES['idle: cannot follow the player on foot: goes there with all means, not over and over'].tuning = [['startAfterSeconds: 5', 'startAfterSeconds: 0.2'], ['reachAfterSeconds: 3', 'reachAfterSeconds: 0.5']]
CASES['a tunnel: digs on without waiting for the server; what the server puts back is dug again at once'] = async t => {
  const wall = []; for (let z = -30; z <= 30; z++) for (let y = 64; y <= 74; y++) for (let x = 6; x <= 11; x++) wall.push([x, y, z, 'dirt'])
  t.world({ blocks: wall, set: { failWalks: 9, refuse: 2 } }); t.order('go over there'); const t0 = Date.now(); await t.cmd('goto', { x: 14, y: 64, z: 0 })
  t.is((await t.info()).at.split(',')[0] >= 12, true); t.has(await t.cmd('events', { n: 30 }), 'dirt is back at'); t.is(Date.now() - t0 < 20000, true)
  const inside = [...new Set((await t.info()).path)].filter(k => { const x = Number(k.split(',')[0]); return x >= 6 && x <= 11 }); t.is(inside.length >= 6, true) // through it, not over it
  for (const k of inside) { const [x, y, z] = k.split(',').map(Number); t.is([y < 67, (await t.info([x, y, z])).block, (await t.info([x, y + 1, z])).block], [true, 'air', 'air']) }
}
CASES['a tunnel: with a pickaxe about to break it waits for the server after every block'] = async t => {
  const wall = []; for (let z = -30; z <= 30; z++) for (let y = 64; y <= 74; y++) for (let x = 6; x <= 14; x++) wall.push([x, y, z, 'stone'])
  for (let z = -30; z <= 30; z++) for (let x = 5; x <= 15; x++) wall.push([x, 63, z, 'bedrock']) // not below it, by hand through the earth
  for (const breakAfter of [8, 9]) { // on the upper and on the lower block of a step
    t.world({ reset: true, blocks: wall, inv: { stone_pickaxe: 1 }, set: { failWalks: 9, breakAfter } }); t.order('go over there'); await t.cmd('goto', { x: 17, y: 64, z: 0 })
    const { trace, at } = await t.info(); t.is([Number(at.split(',')[0]) >= 15, trace.filter(x => x === 'dig').length >= 18, trace.includes('too early')], [true, true, false])
  }
}
CASES['a tunnel: gravel that hangs over a cave is no floor, it would fall with the bot on it'] = async t => {
  const b = []; for (let z = -30; z <= 30; z++) for (let y = 64; y <= 74; y++) for (let x = 6; x <= 11; x++) b.push([x, y, z, 'dirt'])
  for (let x = 7; x <= 9; x++) for (let z = -3; z <= 3; z++) { b.push([x, 63, z, 'gravel']); for (let y = 40; y <= 62; y++) b.push([x, y, z, 'air']) }
  t.world({ blocks: b, set: { failWalks: 9 } }); t.order('go over there'); await t.cmd('goto', { x: 14, y: 64, z: 0 })
  const { path, at } = await t.info(); t.is(Number(at.split(',')[0]) >= 12, true)
  t.is(path.filter(k => { const [x, y, z] = k.split(',').map(Number); return y === 64 && x >= 7 && x <= 9 && Math.abs(z) <= 3 }), [])
}
CASES['the server puts it back again and again: digs the blocks there once more instead of pushing against them'] = Object.assign(async t => {
  const wall = []; for (let z = -30; z <= 30; z++) for (let y = 64; y <= 74; y++) for (let x = 6; x <= 11; x++) wall.push([x, y, z, 'dirt'])
  t.world({ blocks: wall, set: { failWalks: 9, silent: 3 } }); t.order('go over there'); await t.cmd('goto', { x: 14, y: 64, z: 0 })
  const { at, pulls } = await t.info(); t.is([Number(at.split(',')[0]) >= 12, pulls > 0, pulls < 40], [true, true, true]); t.has(await t.cmd('events', { n: 30 }), 'the server puts it back')
}, { pulled: true })
CASES['on top of its own pillar with no way down: takes it down under its feet, never a tower a player built'] = async t => {
  const tower = Array.from({ length: 9 }, (_, i) => [0, 64 + i, 0, 'cobblestone']); const set = { failWalks: 2 } // one may be used up by following the player
  const block = async y => (await t.info([0, y, 0])).block
  t.order('go over there'); t.world({ put: tower, at: [0.5, 73, 0.5], set }); await t.cmd('goto', { x: 12, y: 64, z: 0 })
  t.has(await t.cmd('events', { n: 30 }), 'on top of a pillar'); const { at, fell } = await t.info(); t.is([at.split(',')[1], fell, await block(68)], ['64', 0, 'air'])
  t.order('go over there'); t.world({ reset: true, blocks: tower.map(([x, y, z, n]) => [x + 40, y, z, n]), at: [40.5, 73, 0.5], set }); await t.cmd('goto', { x: 52, y: 64, z: 0 })
  for (const [, y] of tower) t.is((await t.info([40, y, 0])).block, 'cobblestone')
}
CASES['its own pillar stays while it wants to go higher'] = async t => {
  t.order('go over there'); t.world({ put: Array.from({ length: 9 }, (_, i) => [0, 64 + i, 0, 'cobblestone']), at: [0.5, 73, 0.5], set: { failWalks: 2 } }); await t.cmd('goto', { x: 3, y: 80, z: 0 }).catch(() => {})
  t.is([(await t.cmd('events', { n: 30 })).includes('on top of a pillar'), (await t.info([0, 72, 0])).block], [false, 'cobblestone'])
}
CASES['no dry spot for the crafting table: it goes into the water beside it'] = async t => {
  const pond = []; for (let x = -4; x <= 4; x++) for (let z = -4; z <= 4; z++) if (x || z) pond.push([x, 63, z, 'water'])
  t.world({ blocks: pond, inv: { oak_planks: 8, crafting_table: 1 } }); t.order('make a chest'); t.has(await t.cmd('craft', { item: 'chest', count: 1 }), 'crafted chest'); t.is((await t.info()).inv.crafting_table, 1)
}
CASES['no running jump over more than one block of lava'] = async t => {
  const { noLavaJumps } = require('../src/bot/movement'); const to = [2, 3, 4].map(x => ({ x, y: 64, z: 0 })); const jumps = lava => { const m = { getMoveParkourForward: (n, d, list) => list.push(...to) }; noLavaJumps(m, lava); const out = []; m.getMoveParkourForward({ x: 0, y: 64, z: 0 }, { x: 1, z: 0 }, out); return out.map(p => p.x) }
  t.is([jumps(() => false), jumps((x, y) => x > 0 && y === 63), jumps((x, y) => x > 0 && y === 61)], [[2, 3, 4], [2], [2]])
}
CASES['out of the lava on the side without more of it, and only firm ground is out'] = async t => {
  const lake = []; for (let x = 1; x <= 6; x++) for (let z = -9; z <= 9; z++) lake.push([x, 63, z, x < 6 ? 'lava' : 'stone'])
  lake.push([4, 64, 0, 'lava'], [3, 64, 0, 'lava'], [2, 63, 0, 'stone']) // two blocks away, but through the lava
  t.world({ blocks: lake, set: { pos: [4, 64, 0], onGround: false, seeks: true } }); await sleep(900)
  const log = () => t.cmd('events', { n: 20 }); t.is([(await log()).includes('in lava/fire'), (await log()).includes('escape ended')], [true, false]); t.is((await t.info()).looked[0] > 4, true)
  t.world({ set: { pos: [7, 64, 0], onGround: true } }); await t.until(async () => (await log()).includes('escape ended: safe'))
}
CASES['a dug way keeps away from lava: it flows'] = async t => {
  t.world({ blocks: [[6, 64, 1, 'lava'], [6, 64, -1, 'lava']], set: { failWalks: 9 } }); t.order('go over there'); await t.cmd('goto', { x: 12, y: 64, z: 0 })
  const { path, at } = await t.info(); t.is([Number(at.split(',')[0]) >= 10, path.filter(k => { const [x, , z] = k.split(',').map(Number); return [[6, 1], [6, -1]].some(([a, b]) => Math.abs(x - a) + Math.abs(z - b) <= 1) })], [true, []])
}
CASES['in the corner of a wide pit it knows that it is shut in'] = async t => {
  const b = []; for (let x = -12; x <= 14; x++) for (let z = -12; z <= 14; z++) for (let y = 64; y <= 68; y++) if (x < 0 || x > 4 || z < 0 || z > 4) b.push([x, y, z, 'obsidian'])
  t.world({ blocks: b, set: { pos: [0.5, 64, 0.5] } }); await t.cmd('climb'); t.has(await t.cmd('events', { n: 20 }), 'no way out at 0,64,0')
}
CASES['its head is in leaves: breaks them before it walks, but nothing of a build'] = async t => {
  t.world({ blocks: [[0, 65, 0, 'oak_leaves']], set: { pos: [0.5, 64, 0.5] } }); t.has(await t.cmd('goto', { x: 12, y: 64, z: 0 }), 'at 12,64,0'); t.is((await t.info([0, 65, 0])).block, 'air')
  t.world({ blocks: [[0, 65, 0, 'oak_planks']], set: { pos: [0.5, 64, 0.5] } }); await t.cmd('goto', { x: 12, y: 64, z: 0 }); t.is((await t.info([0, 65, 0])).block, 'oak_planks')
}
CASES['collect hands over what it picked up by itself right before, not what it had'] = async t => {
  t.world({ inv: { carrot: 3 } }); t.world({ item: ['carrot', 2, [1.5, 0, 0]] }); await t.cmd('goto', { x: 1, y: 64, z: 0 }) // on its way over them
  t.world({ item: ['carrot', 1, [4, 0, 0]] }); t.ask('collect the items lying around'); await t.idle(); t.is([t.got, t.said.at(-1)], [{ carrot: 3 }, 'Done'])
}
CASES['collect takes everything that lies around, also when it is a lot'] = async t => {
  for (let i = 0; i < 45; i++) t.world({ item: ['dirt', 1, [(i % 9) * 3 - 12, 0, Math.floor(i / 9) * 3 - 6]] })
  t.has(await t.cmd('collect'), 'collected 45 drops')
}
CASES['a long way round to a player: digs when that is faster, walks when it is not, never through a build'] = async t => {
  const wall = n => { const b = []; for (let z = -30; z <= 30; z++) for (let y = n === 'stone' ? 54 : 64; y <= 66; y++) b.push([10, y, z, n]); return b }
  const come = async (n, detour) => { t.world({ reset: true }); t.world({ blocks: wall(n), set: { pos: [0.5, 64, 0.5], detour }, at: [0.5, 64, 0.5], pat: [20, 64, 0] }); t.ask('come here'); await t.idle(); return [(await t.info([10, 64, 0])).block, (await t.cmd('events', { n: 12 }))] }
  const earth = await come('dirt', 90); t.is(earth[0], 'air'); t.has(earth[1], ': digging')
  const near = await come('dirt', 12); t.is(near[0], 'dirt')
  const stone = await come('stone', 60); t.is(stone[0], 'stone'); t.has(stone[1], ': walking') // by hand: far too slow; goes deep down, else a way through the earth below it is quicker
  const build = await come('oak_planks', 90); t.is(build[0], 'oak_planks')
}
CASES['shut in with earth below: digs its step blocks itself, asks only when there is nothing to dig'] = async t => {
  const pit = floor => { const b = []; for (let x = -14; x <= 14; x++) for (let z = -14; z <= 14; z++) for (let y = 60; y <= 68; y++) { const inside = Math.abs(x) <= 2 && Math.abs(z) <= 2; if (!inside || y < 62) b.push([x, y, z, 'obsidian']); else if (y < 64) b.push([x, y, z, floor]) } return b }
  const come = async floor => { t.world({ reset: true }); t.world({ blocks: pit(floor), pat: [20, 69, 0], set: { pos: [0.5, 64, 0.5], failWalks: 5 } }); t.ask('come here'); await t.idle(9000); return t.cmd('events', { n: 30 }) }
  t.has(await come('dirt'), 'step blocks to build up with'); t.is(t.said.some(s => /I need/.test(s)), false)
  await come('obsidian'); t.is(t.said.some(s => /I need \d+ dirt to get out of here/.test(s)), true)
}
CASES['idle: looks at the player and follows them with its eyes, dances after a while, stops for an order'] = async t => {
  const face = async () => { const l = (await t.info()).looked; return l && [Math.round(l[0]), l[1] > 65 && l[1] < 66, Math.round(l[2])] }
  t.ask('come here'); await t.idle(); await sleep(700); const [x, , z] = (await t.info()).at.split(',').map(Number)
  for (const [dx, dz] of [[1, 1], [0, -1]]) { t.world({ pat: [x + dx, 64, z + dz] }); await sleep(300); t.is(await face(), [x + dx, true, z + dz]); t.is((await t.info()).atOnce, true) } // turned slowly, half a turn takes a second
  await sleep(1500); t.has(await t.cmd('events', { n: 20 }), '[idle] dancing')
  t.ask('come here'); await t.idle(); await sleep(150); const keys = (await t.info()).keys
  t.is([keys.some(([k, on]) => k === 'sneak' && on), keys.filter(([k]) => k === 'sneak').at(-1)[1], keys.some(([k, on]) => k === 'jump' && on)], [true, false, false])
}
CASES['food: gathers what is around, cooks it in its own furnace with the fuel it has, hands all of it over'] = async t => {
  t.world({ inv: { cobblestone: 8, crafting_table: 1, coal: 1, stone_pickaxe: 1 }, mobs: [['cow', 9, 'beef'], ['pig', 14, 'porkchop'], ['cow', 6, 'beef', false, true]], item: ['apple', 2, [3, 0, 3]] })
  t.ask('bring me some food'); await t.idle(); const log = await t.cmd('events', { n: 40 })
  t.has(log, 'gave 2 cooked_beef'); t.has(log, 'gave 2 cooked_porkchop'); t.has(log, 'gave 2 apple'); t.has(log, 'check#1 passed'); t.has(await t.cmd('inventory'), 'furnace')
  t.has(await t.cmd('nearby', { radius: 60 }), 'cow') // the calf lives
}
CASES['food: gathers what is around, cooks it in its own furnace with the fuel it has, hands all of it over'].tuning = FAST
CASES['cook: no fuel, no furnace: gets wood and stone; a free furnace is used, not one with something in it'] = async t => {
  t.world({ inv: { beef: 3, wooden_pickaxe: 1, crafting_table: 1 }, blocks: [...trees('oak', 3), ...row('stone', 12)] }); t.ask('cook the meat'); await t.idle()
  t.has(await t.cmd('events', { n: 40 }), 'gave 3 cooked_beef'); t.has(await t.cmd('events', { n: 40 }), 'no fuel: getting')
  t.world({ inv: { beef: 3, coal: 1 }, blocks: [[4, 64, 4, 'furnace']] }); t.ask('cook the meat'); await t.idle(); const log = await t.cmd('events', { n: 12 }); t.has(log, 'at 4,64,4'); t.has(log, 'gave 3 cooked_beef')
}
CASES['cook: no fuel, no furnace: gets wood and stone; a free furnace is used, not one with something in it'].tuning = FAST
CASES['food: the wood for the fire is not used up for the table of the furnace'] = async t => {
  t.world({ inv: { cobblestone: 8, stone_pickaxe: 1 }, blocks: trees('oak', 6), mobs: [['cow', 9, 'beef']] }); t.ask('bring me some food'); await t.idle()
  const log = await t.cmd('events', { n: 40 }); t.has(log, 'gave 2 cooked_beef'); t.is(/cannot cook/.test(log), false)
}
CASES['food: the wood for the fire is not used up for the table of the furnace'].tuning = FAST
CASES['food that stays raw is not done; what lies deep below is left alone'] = async t => {
  t.world({ mobs: [['cow', 9, 'beef']], item: ['bread', 1, [2, -20, 2]] }); t.ask('bring me some food'); await t.idle(); const log = await t.cmd('events', { n: 60 })
  t.has(log, 'of it is not cooked'); t.is(/bread/.test(log), false)
}
CASES['food that stays raw is not done; what lies deep below is left alone'].tuning = FAST
CASES['cook: does not eat what it cooks for somebody, only when it starves'] = async t => {
  t.world({ inv: { beef: 3, coal: 1, furnace: 1, stone_pickaxe: 1 }, set: { food: 12 } }); t.ask('cook the meat'); await t.idle(); const log = await t.cmd('events', { n: 30 })
  t.has(log, 'gave 3 cooked_beef'); t.is(/ate /.test(log), false)
}
CASES['cook: does not eat what it cooks for somebody, only when it starves'].tuning = FAST
CASES['a crafting table deep below is left alone: makes its own'] = async t => {
  t.world({ inv: { oak_log: 3, cobblestone: 8 }, blocks: [[3, 50, 3, 'crafting_table']] }); t.has(await t.cmd('craft', { item: 'furnace', count: 1 }), 'crafted furnace'); t.is((await t.info([3, 50, 3])).block, 'crafting_table')
}
CASES['4 cooked beef, only 2 around: looks further before it brings what it has'] = async t => {
  t.world({ inv: { coal: 2, furnace: 1, stone_pickaxe: 1 }, mobs: [['cow', 9, 'beef']] }); t.ask('bring me 4 cooked beef'); await t.idle(); const log = await t.cmd('events', { n: 60 })
  t.has(log, 'no food here, looking further (5/5)'); t.has(log, 'gave 2 cooked_beef'); t.has(t.said.join(' '), 'I could only get 2 of 4')
}
CASES['4 cooked beef, only 2 around: looks further before it brings what it has'].tuning = FAST
CASES['food: an animal in a hollow of the ground stands in no pen, one on a hill is not too high'] = async t => {
  const hills = []; for (let i = -3; i <= 3; i++) for (const y of [64, 65]) hills.push([12 + i, y, -3, 'grass_block'], [12 + i, y, 3, 'grass_block'], [9, y, i, 'grass_block'], [15, y, i, 'grass_block'])
  for (let x = 0; x <= 7; x++) for (let z = 0; z <= 7; z++) hills.push([x, 93, z, 'grass_block']) // the hill
  t.world({ blocks: hills, mobs: [['cow', 12, 'beef']], inv: { coal: 1, furnace: 1 }, item: ['bread', 1, [3, 30, 3]] }); t.ask('bring me some food'); await t.idle(); const log = await t.cmd('events', { n: 30 })
  t.is(t.said.includes(MSG.theirs), false); t.has(log, 'gave 2 cooked_beef'); t.has(log, 'gave 1 bread')
}
CASES['food: an animal in a hollow of the ground stands in no pen, one on a hill is not too high'].tuning = FAST
CASES['sand falls on its head: digs itself free at once, then goes on'] = async t => {
  t.world({ at: [0.5, 64, 0.5] }); await sleep(300); t.world({ change: [[0, 65, 0, 'sand'], [0, 66, 0, 'sand']] }); await sleep(2500)
  t.has(await t.cmd('events', { n: 12 }), 'dig out ended: free'); t.is((await t.info([0, 65, 0])).block, 'air')
}
CASES['food in a pen or on a field: asks first; no: leaves it'] = async t => {
  const pen = []; for (let i = -3; i <= 3; i++) pen.push([12 + i, 64, -3, 'oak_fence'], [12 + i, 64, 3, 'oak_fence'], [9, 64, i, 'oak_fence'], [15, 64, i, 'oak_fence'])
  t.world({ blocks: pen, mobs: [['cow', 12, 'beef']], inv: { coal: 1, furnace: 1 } }); t.ask('bring me some food'); await t.asked('theirs'); t.chat('P', 'no'); await t.idle()
  t.has(await t.cmd('nearby', { radius: 200 }), 'cow'); t.world({ at: [0.5, 64, 0.5] }); t.ask('bring me some food'); await t.asked('theirs'); t.chat('P', 'yes'); await t.idle(); t.has(await t.cmd('events', { n: 12 }), 'gave 2 cooked_beef')
}
CASES['food in a pen or on a field: asks first; no: leaves it'].tuning = FAST
CASES['3 cooked beef: hunts what is missing, cooks exactly what was asked'] = async t => {
  t.world({ inv: { cooked_beef: 1, coal: 1, furnace: 1 }, mobs: [['cow', 9, 'beef'], ['pig', 6, 'porkchop']] }); t.ask('bring me 3 cooked beef'); await t.idle()
  t.has(await t.cmd('events', { n: 12 }), 'gave 3 cooked_beef'); t.has(await t.cmd('nearby', { radius: 60 }), 'pig')
}
CASES['3 cooked beef: hunts what is missing, cooks exactly what was asked'].tuning = FAST
const bed = (x, z, how = '') => [[x, 64, z, `red_bed:foot${how}`], [x, 64, z + 1, `red_bed:head${how}`]]
CASES['sleep: the nearest empty bed, not a taken one; stays in it while idle; the next order gets it up'] = async t => {
  t.world({ time: 15000, blocks: [...bed(5, 0, '-taken'), ...bed(12, 0), ...bed(30, 0)] }); t.ask('go to sleep'); await t.idle(); await sleep(1500)
  let s = await t.info(); t.has(s.trace.join(' '), 'sleeps at 12,64,0'); t.is(s.trace.includes('woke'), false); t.has(t.said.join(' '), MSG.done)
  t.ask('come here'); await t.idle(); s = await t.info(); t.is(s.trace.includes('woke'), true); t.has(await t.cmd('events', { n: 12 }), 'check#2 passed')
}
CASES['sleep: by day, without a bed, all taken: says why not'] = async t => {
  t.world({ time: 1000, blocks: bed(5, 0) }); t.ask('sleep'); await t.idle(); t.has(t.said.join(' | '), MSG.sleepDay)
  t.world({ time: 15000, blocks: [[5, 64, 0, 'air'], [5, 64, 1, 'air']] }); t.ask('sleep'); await t.idle(); t.has(t.said.join(' | '), "Can't find a bed")
  t.world({ blocks: bed(5, 0, '-taken') }); t.ask('sleep'); await t.idle(); t.has(t.said.join(' | '), MSG.bedsTaken)
}
CASES['sleep: a monster at the bed is fought first; a creeper gets it out of bed'] = async t => {
  t.world({ time: 15000, blocks: bed(12, 0), mobs: [['zombie', 14, 'rotten_flesh']], inv: { stone_sword: 1 } }); t.ask('sleep'); await t.idle()
  t.has((await t.info()).trace.join(' '), 'sleeps at 12,64,0'); t.is(/zombie/.test(await t.cmd('nearby', { radius: 60 })), false)
  t.world({ mobs: [['creeper', 15]] }); await sleep(1500); t.is((await t.info()).trace.includes('woke'), true)
}
CASES['idle: dances for its time, every break is twice as long as the one before, an order starts it over'] = async t => {
  const breaks = async () => (await t.cmd('events', { n: 60 })).split('\n').filter(l => /\[idle\] danc/.test(l)).map(l => { const m = /again in ([\d.]+)/.exec(l); return m ? Number(m[1]) : 'dance' })
  const until = async n => { for (let i = 0; i < 80 && (await breaks()).length < n; i++) await sleep(100) }
  await until(6); t.is((await breaks()).slice(0, 6), ['dance', 0.01, 'dance', 0.02, 'dance', 0.04])
  t.ask('come here'); await t.idle(); const before = (await breaks()).length; await until(before + 2); t.is((await breaks()).slice(before, before + 2), ['dance', 0.01])
}
CASES['idle: dances for its time, every break is twice as long as the one before, an order starts it over'].tuning = [['startAfterSeconds: 5', 'startAfterSeconds: 0.2'], ['afterSec: 60', 'afterSec: 0.5'], ['beatMs: 420', 'beatMs: 100'], ['lastSec: 5', 'lastSec: 0.3'], ['restMin: 5', 'restMin: 0.01']]
CASES['idle: looks at the player and follows them with its eyes, dances after a while, stops for an order'].tuning = [['startAfterSeconds: 5', 'startAfterSeconds: 0.2'], ['afterSec: 60', 'afterSec: 1.2'], ['beatMs: 420', 'beatMs: 100']]
CASES['who sits in a boat is where the boat is'] = async t => {
  const { Vec3 } = require('vec3'); const bot = new (require('events'))(); bot._client = new (require('events'))()
  const boat = { id: 5, position: new Vec3(9, 63, 9) }; const P = { id: 2, position: new Vec3(0, 64, 0), vehicle: boat }; bot.entity = { id: 1 }; bot.entities = { 1: bot.entity, 2: P, 5: boat }
  require('../src/connection/engine').rideFix(bot); bot._client.emit('set_passengers', { entityId: 5, passengers: [2] }); t.is([P.position.x, P.position.z], [9, 9])
  boat.position = new Vec3(20, 63, 9); bot.emit('entityMoved', boat); t.is(P.position.x, 20)
  bot._client.emit('set_passengers', { entityId: 5, passengers: [] }); boat.position = new Vec3(30, 63, 9); bot.emit('entityMoved', boat); t.is([P.vehicle, P.position.x], [null, 20])
}
CASES['the player is on deep water: throws from the bank, does not look for them at the bottom'] = async t => {
  const pool = []; for (let x = 10; x <= 16; x++) for (let z = -3; z <= 3; z++) for (let y = 60; y <= 63; y++) pool.push([x, y, z, 'water'])
  t.world({ blocks: pool, inv: { dirt: 4 }, pat: [12, 64, 0] }); t.ask('give me 2 dirt'); await t.idle(); t.is(t.got, { dirt: 2 }); t.is((await t.info()).at.split(',')[1], '64')
}
CASES['a boat is solid: stands on it instead of falling into it, and falls beside it'] = async t => {
  const boat = { name: 'oak_boat', position: { x: 0, y: 63, z: 0 } }
  const bot = { entities: { 5: boat }, physics: { simulatePlayer: s => { s.pos.y -= 0.08; s.onGround = false; return s } } }; require('../src/connection/engine').boatFloor(bot)
  const step = (x, y) => { const s = { pos: { x, y, z: 0 }, vel: { y: -0.08 }, onGround: false }; bot.physics.simulatePlayer(s); return [Math.round(s.pos.y * 1e4) / 1e4, s.onGround] }
  t.is([step(0.5, 63.5625), step(1.5, 63.5625), step(0, 62)], [[63.5625, true], [63.4825, false], [61.92, false]])
}
CASES['slipped into the water while it works on land: out first, then it digs'] = async t => {
  t.world({ blocks: [[12, 63, 3, 'sand'], [9, 63, 3, 'stone']], set: { slips: 1, realDrops: true } }); t.order('bring me 1 sand'); await t.cmd('mine', { block: 'sand', count: 1, last: true })
  const { trace } = await t.info(); t.is([trace.includes('dig'), trace.includes('dug in the water')], [true, false])
}
CASES['throws onto the boat a player sits in, not at the face: that falls short'] = async t => {
  t.world({ boat: [9, 'P'], inv: { dirt: 2 } }); t.world({ pat: [9, 63.4, 0] }); t.order('give me 2 dirt'); await t.cmd('give', { player: 'P', item: 'dirt', count: 2, last: true })
  t.is([(await t.info()).throws, t.got], [['above the face'], { dirt: 2 }])
}
CASES['the boat broke: forgets with whom it sat there, and stays in the next one'] = async t => {
  t.world({ boat: [6, 'P'] }); for (let i = 0; i < 40 && !(await t.info()).riding; i++) await sleep(100)
  t.world({ gone: 'oak_boat' }); await sleep(700); t.world({ boat: [6, null, true] }); await sleep(1500); t.is((await t.info()).riding, true)
}
CASES['swimming allowed, it is in the water and the fish fell onto the bank: climbs out by hand, no way is found from there'] = async t => {
  const water = []; for (let x = 4; x <= 10; x++) for (let z = -3; z <= 3; z++) water.push([x, 63, z, 'water'], [x, 62, z, 'water'])
  t.world({ blocks: water, mobs: [['salmon', 2, 'salmon', 'water_creature']] }); t.ask('kill 1 salmon'); await t.asked('swim')
  t.world({ set: { pool: true, pos: [4.5, 63, 0.5], inWater: true, onGround: false, shore: [3.5, 64, 0.5] } }); t.chat('P', 'yes')
  await t.idle(); t.is(t.got, { salmon: 2 }) // every animal of this world drops two
}
CASES['many blocks: makes a better tool first when that saves time, not for a few'] = async t => {
  const logs = Array.from({ length: 110 }, (_, i) => [10 + i % 10, 64, 3 + Math.floor(i / 10), 'oak_log'])
  t.world({ blocks: [...logs, ...row('stone', 14)] }); t.ask('bring me 90 wood'); await t.idle(60000)
  t.is(t.got, { oak_log: 90 }); await t.saysOnly('OK', 'Done'); t.has(await t.cmd('inventory'), 'stone_axe')
  t.world({ reset: true, blocks: [...logs, ...row('stone', 14)] }); t.ask('bring me 10 wood'); await t.idle(60000); t.is(/_axe/.test(await t.cmd('inventory')), false)
}
CASES['no tree in sight: walks straight on away from the player until it finds one, does not ask for help'] = async t => {
  t.world({ pat: [0, 64, 4] })
  t.ask('bring me 2 wood'); await t.until(async () => (await t.cmd('events', { n: 60 })).includes('looking further (7/'), 15000)
  const at = (await t.info()).at.split(',').map(Number); t.is(Math.hypot(at[0], at[2]) > 70, true); t.is(t.said, ['OK']) // straight on: 6 steps of 16 blocks lead away, not around
  const p = [at[0] + 40, 64, at[2]]; t.world({ blocks: [0, 1, 2].map(y => [p[0], 64 + y, p[2], 'oak_log']) }); await t.idle(20000); t.is(t.got, { oak_log: 2 })
}
CASES['no tree in sight: walks straight on away from the player until it finds one, does not ask for help'].tuning = [['far: { steps: 5', 'far: { steps: 100']]
CASES['looking for a tree, shut in deep down: up to the surface first, does not search on the spot'] = async t => {
  const cave = []; for (let x = 0; x <= 2; x++) for (let z = 0; z <= 2; z++) for (let y = 50; y <= 51; y++) cave.push([x, y, z, 'air'])
  t.world({ at: [1.5, 50, 1.5], blocks: cave, inv: { stone_pickaxe: 1 } }); t.ask('get 2 wood')
  await t.until(async () => (await t.cmd('events', { n: 60 })).includes('looking further (3/'), 20000); t.has(await t.cmd('events', { n: 60 }), 'digging a staircase up')
  t.is(Number((await t.info()).at.split(',')[1]) >= 64, true)
}
CASES['a tree behind a lake: around it and on in the old direction, not in circles'] = async t => {
  const lake = []; for (let z = -60; z <= 60; z++) for (let x = -60; x <= -40; x++) lake.push([x, 63, z, 'water'])
  t.world({ pat: [6, 64, 0], blocks: lake }); t.ask('bring me 2 wood')
  const step = async n => { await t.until(async () => (await t.cmd('events', { n: 80 })).includes(`looking further (${n}/`), 25000); const [x, , z] = (await t.info()).at.split(',').map(Number); return [x, z] }
  const from = await step(1); const a = await step(2); const c = await step(11); const d = await step(12); const turn = ([x, z], [p, q]) => Math.atan2(q - z, p - x)
  t.is(Math.abs(Math.sin((turn(from, a) - turn(c, d)) / 2)) < 0.15, true)
}
CASES['looking for a tree, shut in deep down: up to the surface first, does not search on the spot'].tuning = CASES['a tree behind a lake: around it and on in the old direction, not in circles'].tuning = [['far: { steps: 5', 'far: { steps: 100']]
CASES['redstone ore in the rock is no build; a redstone lamp, block, torch and dust are'] = async t => {
  t.world({ blocks: [...row('redstone_ore', 4), [3, 64, 6, 'redstone_lamp']], inv: { iron_pickaxe: 1 } }); t.ask('bring me 3 redstone'); await t.idle(20000); t.is([t.got.redstone >= 3, t.said.at(-1)], [true, 'Done'])
  const { artificial, natural } = require('../src/config/tuning.js').protection; const built = n => artificial.test(n) && !natural.test(n)
  t.is(['redstone_ore', 'deepslate_redstone_ore', 'diamond_ore', 'redstone_lamp', 'redstone_block', 'redstone_wire', 'redstone_torch'].map(built), [false, false, false, true, true, true, true])
}
CASES['@arm: makes its iron armor, tools and shield and puts them on; what it has is not made again'] = async t => {
  const kit = ['iron_axe', 'iron_hoe', 'iron_pickaxe', 'iron_shovel', 'iron_sword']; const worn = 'wearing iron_helmet,wearing iron_chestplate,wearing iron_leggings,wearing iron_boots,shield in the off hand'.split(',')
  t.world({ inv: { iron_ingot: 36, oak_log: 6 } }); t.chat('P', '@arm'); await t.idle(30000); t.is(t.said, ['OK', 'Done'])
  const log = await t.cmd('events', { n: 80 }); for (const w of worn) t.has(log, w); t.is(Object.keys((await t.info()).inv).filter(i => /^iron_/.test(i)).sort(), kit)
  t.world({ reset: true, inv: { iron_ingot: 9, oak_log: 6, diamond_pickaxe: 1, iron_sword: 1, iron_axe: 1, iron_shovel: 1, iron_hoe: 1, iron_leggings: 1, iron_helmet: 1, iron_boots: 1 } })
  t.ask('arm yourself'); await t.idle(30000); const { inv } = await t.info(); t.is([t.said.at(-1), inv.iron_pickaxe, inv.iron_ingot], ['Done', undefined, undefined]) // 8 for the chestplate, 1 for the shield
}
CASES['more than 6 stacks of ore: arms itself first, not for 6; goes on when it cannot'] = async t => {
  t.world({ blocks: row('coal_ore', 3), inv: { stone_pickaxe: 1 } }); t.ask('bring me 7 stacks of coal'); await t.until(async () => (await t.cmd('events', { n: 80 })).includes('[plan] #1'), 5000)
  t.has(await t.cmd('events', { n: 80 }), 'arm(before=true) → bring(block=coal_ore count=448) | check: handed'); await t.until(async () => (await t.cmd('events', { n: 80 })).includes('goes on without iron_pickaxe'), 30000)
  t.chat('P', '@claude stop'); await t.idle(); t.ask('bring me 6 stacks of coal'); await t.until(async () => (await t.cmd('events', { n: 80 })).includes('[plan] #2'), 5000); t.is((await t.cmd('events', { n: 80 })).includes('#2 by code: arm'), false)
}
CASES['emeralds: a long search, toward the high land in view'] = async t => {
  const hill = []; for (let x = -64; x <= -48; x++) for (let z = -8; z <= 8; z++) hill.push([x, 100, z, 'stone'])
  t.world({ pat: [-6, 64, 0], blocks: hill, inv: { iron_pickaxe: 1 } }); t.ask('bring me 1 emerald') // the player stands on that side: without the hill it would go the other way
  await t.until(async () => (await t.cmd('events', { n: 60 })).includes('looking further (3/'), 20000); t.is(Number((await t.info()).at.split(',')[0]) < -20, true)
}
CASES['emeralds: a long search, toward the high land in view'].tuning = [['far: { steps: 5', 'far: { steps: 100']]
CASES['the bag is full: makes room before it crafts, else what it makes lies on the ground'] = async t => {
  t.world({ inv: { oak_log: 3, cobblestone: 64, diorite: 64, dirt: 64, tuff: 64, raw_iron: 64 }, set: { slots: 6 } }); t.ask('make me a stone pickaxe'); await t.asked('bagFull'); t.chat('P', 'yes')
  await t.idle(20000); t.is([t.got.stone_pickaxe, t.said.at(-1), (await t.info()).inv.raw_iron], [1, 'Done', 64])
}
CASES['what it dropped to make room: not fetched again as a drop of its work'] = async t => {
  const trunk = [64, 65, 66].map(y => [4, y, 0, 'oak_log'])
  t.world({ pat: [5, 64, 0], blocks: trunk, inv: { cobblestone: 64, raw_iron: 64, raw_gold: 64, diorite: 10 }, set: { slots: 4, realDrops: true, takes: false } }); t.order('get 3 wood')
  const r = t.cmd('mine', { block: 'wood', count: 3 }); await t.asked('bagFull'); t.world({ put: [[5, 64, 1, 'dirt']] }); t.chat('P', 'yes') // a step block of its own: what lies around it is collected. The diorite falls at 5,64,2
  t.has(await r, 'mined 3/3'); const log = await t.cmd('events', { n: 40 }); t.has(log, 'step blocks down again'); t.is([log.includes('could not get the drop at 5,64,2'), (await t.info()).inv.diorite], [false, undefined])
}
CASES['looking for a tree, a lake ahead and to both sides: swims across it'] = async t => {
  const lake = []; for (let z = -40; z <= 40; z++) for (let x = -40; x <= 40; x++) { const d = Math.hypot(x, z); if (d >= 12 && d <= 30) lake.push([x, 63, z, 'water']) }
  t.world({ pat: [6, 64, 0], blocks: lake }); t.ask('bring me 2 wood'); await t.until(async () => (await t.cmd('events', { n: 80 })).includes('looking further (4/'), 25000)
  const log = await t.cmd('events', { n: 80 }); t.has(log, 'swimming across')
}
CASES['at the bottom of an open ravine: that is not the surface, it goes up to the land above'] = async t => {
  const ravine = []; for (let x = -4; x <= 4; x++) for (let z = -12; z <= 12; z++) for (let y = 48; y <= 63; y++) ravine.push([x, y, z, 'air'])
  for (let x = 5; x <= 8; x++) for (let z = -8; z <= -4; z++) for (let y = 48; y <= 63; y++) ravine.push([x, y, z, 'air']) // a side arm: nine blocks away three sides are still in it
  t.world({ at: [0.5, 48, 0.5], blocks: ravine, inv: { stone_pickaxe: 1 } }); t.ask('get 2 wood')
  await t.until(async () => (await t.cmd('events', { n: 60 })).includes('looking further (2/'), 25000); t.has(await t.cmd('events', { n: 60 }), 'digging a staircase up')
  t.is(Number((await t.info()).at.split(',')[1]) >= 63, true)
}
CASES['ways: not down through a lily pad, not on top of a stalagmite'] = async t => {
  // the made-up world has no real way finder: the real one is asked here
  const { Movements } = require('mineflayer-pathfinder'); const { Vec3 } = require('vec3'); const registry = require('prismarine-registry')('1.21.11'); const Block = require('prismarine-block')(registry)
  let name; const m = new Movements({ registry, blockAt: p => { const b = Block.fromStateId(registry.blocksByName[name].defaultState, 0); b.position = p; return b } })
  require('../src/bot/movement').oddBlocks(m, registry)
  const look = n => { name = n; const b = m.getBlock(new Vec3(0, 64, 0), 0, 0, 0); return [b.safe, b.physical] }
  t.is([look('lily_pad'), look('pointed_dripstone'), look('white_carpet'), look('stone')], [[false, true], [false, false], [true, true], [false, true]])
}
CASES['the inventory is out of step with the server: asks for all of it again, then the craft works'] = async t => {
  t.world({ inv: { oak_log: 3 }, set: { outOfStep: true } }); t.has(await t.cmd('craft', { item: 'stick', count: 4 }), 'crafted stick')
}
CASES['an animal in the water: waits on dry ground until it comes out, the one on land first'] = async t => {
  const water = []; for (let x = 8; x <= 16; x++) for (let z = -4; z <= 4; z++) water.push([x, 63, z, 'water'], [x, 64, z, 'water'])
  t.world({ blocks: water, mobs: [['cow', 11, 'beef'], ['cow', 4, 'beef']] }); t.ask('kill 2 cows')
  await t.until(async () => (await t.info()).inv.beef, 10000); await sleep(10000) // before, it hit the one in the water after 8 seconds
  const now = await t.info(); t.is(now.inv.beef, 2); t.is(Number(now.at.split(',')[0]) < 8, true) // only the one on land is dead, the bot did not go in
  t.world({ mobTo: ['cow', [5, 64, 0]] }); await t.idle(); t.is(t.got, { beef: 4 })
}
CASES['a fish never comes out of the water: is hit at once'] = async t => {
  const water = []; for (let x = 4; x <= 10; x++) for (let z = -3; z <= 3; z++) water.push([x, 63, z, 'water'], [x, 64, z, 'water'])
  t.world({ blocks: water, mobs: [['salmon', 5, 'salmon', false]] }); t.ask('kill 1 salmon'); await t.asked('swim')
  const from = Date.now(); t.chat('P', 'yes'); await t.until(async () => (await t.info()).inv.salmon, 15000); t.is(Date.now() - from < 6000, true)
}
CASES['a drop in the water: takes it from the bank, leaves it when it floats further out'] = async t => {
  const pool = []; for (let x = 4; x <= 10; x++) for (let z = -3; z <= 3; z++) pool.push([x, 63, z, 'water'], [x, 62, z, 'water'])
  t.world({ blocks: [...pool, [3, 63, 0, 'stone'], [3, 63, 1, 'stone'], [3, 63, -1, 'stone']], item: ['bread', 1, [7.5, -0.5, 0.5]] }); t.has(await t.cmd('collect', { item: 'bread' }), '1 out of reach')
  t.world({ item: ['apple', 1, [4.3, -0.5, 0]] }); t.has(await t.cmd('collect', { item: 'apple' }), 'collected 1 drops')
}
CASES['never picks a place in the water to dig from'] = async t => {
  const { Vec3 } = require('vec3'); const { digGoal } = require('../src/bot/movement')
  const goals = { GoalLookAtBlock: class { isEnd () { return true } } }; const goal = digGoal(goals, new Vec3(0, 63, 0), {}, n => n.x !== 1)
  t.is([goal.isEnd(new Vec3(1, 63, 0)), goal.isEnd(new Vec3(-1, 63, 0))], [false, true])
}
CASES['picks up what falls close by: standing by and following, not what it threw itself'] = async t => {
  t.ask('come here'); await t.idle(); await sleep(700); t.world({ item: ['apple', 1, [2.5, 0, 0]] }); await sleep(1500); t.is((await t.info()).inv.apple, 1)
  t.world({ item: ['apple', 1, [0, 0, 6]] }); await sleep(1200); t.is((await t.info()).inv.apple, 1) // too far away
  t.ask('follow me'); await sleep(400); t.world({ item: ['bread', 1, [2.5, 0, 0]] }); await sleep(1500); t.is((await t.info()).inv.bread, 1)
  t.world({ set: { takes: false }, inv: { stick: 3 } }); await t.cmd('drop', { item: 'stick', count: 3 }).catch(() => {}); await sleep(1500); t.is((await t.info()).inv.stick || 0, 0)
}
CASES['stone without a pickaxe, trees nearby: makes one, without a question'] = async t => {
  t.world({ blocks: [...row('stone', 5), ...trees('oak', 6)] }); t.ask('bring me 3 stone'); await t.idle(); t.is(t.got, { cobblestone: 3 }); await t.saysOnly('OK', 'Done')
}
CASES['sand and dirt without a shovel: by hand, without a question'] = async t => {
  t.world({ blocks: row('sand', 70) }); t.ask('bring me 65 sand'); await t.idle(); t.is(t.got, { sand: 65 }); await t.saysOnly('OK', 'Done')
}
CASES['never digs the ground a player stands on'] = async t => {
  t.world({ blocks: [[5, 63, 0, 'sand'], [6, 63, 1, 'sand'], [5, 62, 0, 'sand'], [9, 64, 3, 'sand']] }); t.ask('bring me 2 sand'); await t.idle(20000) // P stands at x=5
  t.is([(await t.info([5, 63, 0])).block, (await t.info([6, 63, 1])).block, (await t.info([9, 64, 3])).block, t.said.at(-1)], ['sand', 'sand', 'air', 'I could only get 1 of 2.'])
}
CASES['death: the order starts its step again'] = async t => {
  t.world({ blocks: row('dirt', 9), set: { digMs: 200 } }); t.ask('bring me 3 dirt'); await sleep(500); t.world({ die: true }); await t.idle(); t.is([t.got, t.said.at(-1), await t.events()], [{ dirt: 3 }, 'Done', ''])
}
CASES['a yes nobody asked for is no order'] = async t => { t.chat('P', '@claude yes'); await sleep(150); t.is([await t.cmd('queue'), await t.events(), t.said], ['none', '', []]) }

async function runCase (name, fn, port) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claudeflayer-test-'))
  for (const d of ['src', 'tests']) fs.cpSync(path.join(ROOT, d), path.join(dir, d), { recursive: true, filter: f => ![path.join('src', 'cache'), path.join('tests', 'training')].includes(path.relative(ROOT, f)) }) // never the saved data or the training worlds
  fs.symlinkSync(fs.realpathSync(path.join(ROOT, 'node_modules')), path.join(dir, 'node_modules'), 'junction')
  const edit = (f, pairs) => { const p = path.join(dir, f); let s = fs.readFileSync(p, 'utf8'); for (const [a, b] of pairs) { if (!s.includes(a)) throw new Error(`test.js: "${a}" not in ${f}`); s = s.replace(a, b) } fs.writeFileSync(p, s) }
  // only the waiting is shorter
  edit('src/config/profiles/ClaudeFlayer.json', [['"port": 3000', `"port": ${port}`]])
  edit('src/config/metadata.json', [['"minIntervalMs": 1100', '"minIntervalMs": 10'], ['"confirmWindowSec": 20', '"confirmWindowSec": 1.5'], ['"agentWaitSec": 180', '"agentWaitSec": 4'], ['"needWaitSec": 120', '"needWaitSec": 2.5']])
  edit('src/config/tuning.js', [['[3000, 5000, 5000, 5000]', '[400, 400, 400, 400]'], ['dropGiveUpSec: 5', 'dropGiveUpSec: 1'], ['chaseGiveUpSec: 15', 'chaseGiveUpSec: 0.8']])
  edit('src/bot/movement.js', [['lookMs: 700', 'lookMs: 5'], ['far: { steps: 100', 'far: { steps: 5'], ['stallSec: 6', 'stallSec: 0.6'], ['answerSec: 60', 'answerSec: 1.5'], ['idleWaterMs: 4000', 'idleWaterMs: 300']])
  for (const pair of fn.tuning || []) edit(['src/config/tuning.js', 'src/bot/movement.js'].find(f => fs.readFileSync(path.join(dir, f), 'utf8').includes(pair[0])) || 'src/config/tuning.js', [pair]) // a case that waits for something slow
  edit('src/api/sender_api.js', [['Date.now() - lastSaid.t < 5000', 'Date.now() - lastSaid.t < 5']])
  const env = { ...process.env, TEST_MC: fn.mc || '1.21.11' }; for (const k of Object.keys(env)) if (k.startsWith('CLAUDEFLAYER_')) delete env[k]
  const bot = fork(path.join(dir, 'src', 'main.js'), ['localhost', '1', 'Bot'], { execArgv: ['-r', path.join(dir, 'tests', 'test-world.js')], silent: true, env })
  let output = ''; bot.stdout.on('data', d => { output += d }); bot.stderr.on('data', d => { output += d })
  const problems = []; const t = { said: [], got: {} }; let info = null
  bot.on('message', m => { if (m.said) t.said.push(m.said); if (m.got) t.got[m.got] = (t.got[m.got] || 0) + m.n; if (m.inv) info(m) })
  const http1 = (method, p, body) => new Promise((resolve, reject) => { const r = http.request({ host: '127.0.0.1', port, path: p, method }, res => { let o = ''; res.on('data', c => { o += c }); res.on('end', () => resolve(o)) }); r.on('error', reject); r.end(body) })
  Object.assign(t, {
    world: m => bot.send(m), chat: (who, text) => bot.send({ chat: [who, text] }), order: text => t.chat('P', `@claude ${text} somehow`), // "somehow": code cannot read it, so the case plans it, like the agent
    ask: text => t.chat('P', `@claude ${text}`), // as a player writes it
    // a command during an order: sent as its plan; answers with the last result once the order ended or stopped to ask
    cmd: async (cmd, args = {}) => {
      await sleep(40)
      const raw = (c, a) => http1('POST', '/cmd', JSON.stringify({ cmd: c, args: a, wait: 30 }))
      if (cmd === 'order') cmd = 'queue'
      let m = null; if (TASKS.has(cmd)) for (let i = 0; i < 12; i++) { const q = await raw('queue'); m = /^#(\d+) (planning|problem|needs)/.exec(q); if (m || q === 'none') break; await sleep(40) } // the order before it may just be ending
      if (!m) { const r = await raw(cmd, args); await sleep(60); return r }
      const { last, ...rest } = args; const from = output.length
      const sent = await raw('plan', { id: +m[1], steps: [{ cmd, args: rest }] }); if (sent.startsWith('error')) return sent
      for (let i = 0; i < 900; i++) { await sleep(33); const q = (await raw('queue')).split('\n').find(l => l.startsWith(`#${m[1]} `)); if (!q || (/^#\d+ (problem|needs)/.test(q) && /\[progress\]/.test(output.slice(from)))) break }
      await sleep(60)
      const lines = output.slice(from).split('\n').filter(l => /\[(progress|order)\]/.test(l))
      const p = lines.filter(l => l.includes('[progress]')).pop() || lines.pop() || ''
      return p.replace(/^.*?\] #\d+ /, '').replace(/^\d+\/\d+ \w+\(.*?\)( failed)?: /, '')
    },
    until: async (f, ms = 5000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(40)) if (await f()) return true; return false }, // waits for what must become true, instead of a fixed time
    digging: () => t.until(async () => (await t.info()).digging), // it has got there and digs
    asked: async (msg, times = 1) => { for (let i = 0; i < 240 && t.said.filter(s => s === MSG[msg]).length < times; i++) await sleep(50) }, // until the bot has asked it
    info: (block, cost) => new Promise(resolve => { info = resolve; bot.send({ ask: { block, cost } }) }),
    idle: async (ms = 25000) => { await sleep(100); for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (await http1('POST', '/cmd', '{"cmd":"queue"}') === 'none') break; await sleep(120) }, // until all orders are finished
    events: async () => { const e = await http1('GET', '/wait?timeout=0.1'); return e.startsWith('timeout') ? '' : e },
    is: (a, b) => { if (JSON.stringify(a) !== JSON.stringify(b)) problems.push(`expected ${JSON.stringify(b)}\n      got      ${JSON.stringify(a)}`) },
    has: (a, b) => { if (!String(a).includes(b)) problems.push(`expected ...${b}...\n      got      ${a}`) },
    saysOnly: async (...texts) => { await sleep(60); t.is(t.said, texts) }
  })
  try {
    for (let i = 0; i < 100 && !output.includes('[spawn]'); i++) await sleep(50)
    if (!output.includes('[spawn]')) throw new Error('the bot did not start')
    await fn(t)
    if (!fn.pulled) { const { pulls } = await t.info(); if (pulls) problems.push(`the server put the bot back ${pulls} times: it walked where a block still is`) }
    if (/\[error\]|TypeError|ReferenceError/.test(output)) problems.push('error in the bot log')
  } catch (e) { problems.push(e.stack) }
  bot.kill('SIGKILL')
  fs.rmSync(dir, { recursive: true, force: true })
  console.log(`${problems.length ? 'FAIL' : 'ok  '} ${name}${problems.map(p => `\n      ${p}`).join('')}${problems.length ? `\n      --- log\n      ${output.trim().split('\n').slice(-(process.env.LOG_LINES || 14)).join('\n      ')}` : ''}`)
  return !problems.length
}

async function main () {
  const [, part, parts] = /^--part=(\d+)\/(\d+)$/.exec(process.argv[2] || '') || []
  const todo = Object.entries(CASES).filter(([n], i) => parts ? i % parts === part - 1 : n.includes(process.argv[2] || ''))
  let next = 0; let passed = 0
  await Promise.all(Array.from({ length: Math.min(8, os.cpus().length) }, async () => { while (next < todo.length) { const i = next++; if (await runCase(...todo[i], PORT + i)) passed++ } }))
  console.log(`${passed} of ${todo.length} passed`)
  process.exitCode = passed === todo.length ? 0 : 1
}
main()
