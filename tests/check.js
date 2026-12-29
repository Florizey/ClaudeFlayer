'use strict'
// Quick checks without a game: is every file sound, does every command have help and a check, does the filter decide as
// filter.md says, are simple orders read right. Takes about a second. Usage: node tests/check.js
const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')
if (!process.execArgv.includes('--expose-internals')) { // for the parser that comes with Node
  try { execFileSync(process.execPath, ['--expose-internals', '--no-warnings', __filename], { stdio: 'inherit' }); process.exit(0) } catch (e) { process.exit(e.status || 1) }
}
const acorn = require('internal/deps/acorn/acorn/dist/acorn')
const ROOT = path.join(__dirname, '..')
const problems = []; let count = 0
const ok = (cond, text) => { count++; if (!cond) problems.push(text) }
const is = (a, b, text) => ok(JSON.stringify(a) === JSON.stringify(b), `${text}: ${JSON.stringify(a)}, expected ${JSON.stringify(b)}`)
const files = dir => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap(f => f.isDirectory() ? (/^(cache|server|results|candidate|node_modules)$/.test(f.name) ? [] : files(path.join(dir, f.name))) : [path.join(dir, f.name)])
const all = [...files('src'), ...files('tests'), 'dependencies/install.js']

// ================================================================ names that nothing defines (a forgotten require)
const GLOBALS = new Set([...Object.getOwnPropertyNames(globalThis), 'require', 'module', 'exports', '__dirname', '__filename', 'undefined', 'arguments'])
function undefinedNames (code) {
  const tree = acorn.parse(code, { ecmaVersion: 'latest', allowHashBang: true, allowReturnOutsideFunction: true })
  const bad = new Set()
  const names = (p, out) => { // the names a pattern declares
    if (!p) return out
    if (p.type === 'Identifier') out.add(p.name)
    else if (p.type === 'ObjectPattern') p.properties.forEach(x => names(x.value || x.argument, out))
    else if (p.type === 'ArrayPattern') p.elements.forEach(x => names(x, out))
    else if (p.type === 'AssignmentPattern') names(p.left, out)
    else if (p.type === 'RestElement') names(p.argument, out)
    return out
  }
  const kids = n => Object.entries(n).flatMap(([k, v]) => k === 'type' ? [] : Array.isArray(v) ? v.filter(x => x && x.type) : v && v.type ? [v] : [])
  const declared = (n, out) => { // everything declared inside, not in nested functions (block scope is treated loosely)
    for (const c of kids(n)) {
      if (c.type === 'VariableDeclarator') names(c.id, out)
      if (/^(Function|Class)Declaration$/.test(c.type)) out.add(c.id.name)
      if (c.type === 'CatchClause') names(c.param, out)
      if (!/Function/.test(c.type)) declared(c, out)
    }
    return out
  }
  const walk = (n, scopes) => {
    if (/Function/.test(n.type)) {
      const own = new Set(); n.params.forEach(p => names(p, own)); if (n.id) own.add(n.id.name)
      if (n.body.type === 'BlockStatement') declared(n.body, own)
      scopes = [...scopes, own]
    }
    if (n.type === 'Identifier') { if (!GLOBALS.has(n.name) && !scopes.some(s => s.has(n.name))) bad.add(`${n.name} (line ${code.slice(0, n.start).split('\n').length})`); return }
    for (const [k, v] of Object.entries(n)) {
      if ((k === 'property' && n.type === 'MemberExpression' && !n.computed) || (k === 'key' && !n.computed && !n.shorthand)) continue
      if (k === 'key' && n.shorthand) continue
      if (['label', 'meta'].includes(k)) continue
      for (const c of Array.isArray(v) ? v : [v]) if (c && c.type) walk(c, scopes)
    }
  }
  walk(tree, [declared(tree, new Set())])
  return [...bad]
}
for (const f of all) {
  const text = fs.readFileSync(path.join(ROOT, f), 'utf8')
  if (/\.js$/.test(f)) {
    try { is(undefinedNames(text), [], `${f} uses names nothing defines`) } catch (e) { ok(false, `${f}: ${e.message}`) }
    ok(/^'use strict'\n\/\/ \S/.test(text), `${f}: no description in its second line`)
  }
  if (/\.json$/.test(f) && !/package/.test(f)) { try { const j = JSON.parse(text); ok(Array.isArray(j) || j._description, `${f}: no "_description"`) } catch (e) { ok(false, `${f}: ${e.message}`) } }
}

// ================================================================ commands: help, a check, code
const commands = require('../src/bot/commands'); const checks = require('../src/bot/check')
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8')
const skills = read('src/bot/skills.js') + read('src/bot/movement.js')
const defined = new Set()
for (const m of skills.matchAll(/^ {6}(?:async )?(\w+)(?: \(|: (?:async )?(?:\(|args|\w+ =>))/gm)) defined.add(m[1])
const core = new Set([...read('src/bot/orders.js').split('const CORE = {')[1].split('\n  }\n')[0].matchAll(/^ {4}(\w+)(?::|,)/gm)].map(m => m[1]))
for (const c of Object.keys(commands.described)) {
  ok(defined.has(c) || core.has(c), `${c} has help but no code`)
  ok(core.has(c) || checks.CHECKS[c], `${c} has no entry in src/bot/check.js`)
}
for (const c of core) ok(commands.described[c] || ['worlds'].includes(c), `${c} has no help in src/bot/commands.js`)
const messages = require('../src/config/metadata.json').messages
for (const f of all.filter(f => /^src/.test(f) && /\.js$/.test(f))) for (const m of read(f).matchAll(/(?:MSG\(\)\.|config\.messages\.|template\('|msg: ')(\w+)/g)) ok(messages[m[1]] !== undefined, `${f}: no message "${m[1]}" in metadata.json`)

// ================================================================ the filter
const policies = require('../src/filter/policies'); const chat = require('../src/filter/chat')
for (const l of chat.lines()) ok(chat.words(l) <= chat.MAX_WORDS, `too long for small talk: ${l}`)
const kind = (text, o) => { const r = policies.classify(text, { players: ['Steve'], botName: 'Jarvis', ...o }); return r.kind + (r.reply ? `:${r.reply}` : r.msg ? `:${r.msg}` : r.question ? ':question' : r.which ? `:${r.which}` : '') }
for (const [text, want] of Object.entries({
  'hello all': 'ignore', '@claude hi Jarvis': 'greet', '!stop': 'stop', '@cancel': 'cancel', '@cancel 7': 'cancel:7', '@claude cancel all': 'cancel:all', '@claude stop': 'stop', '@claude ok': 'ignore',
  '@claude kill Steve': 'reject:harm', '@claude attack me': 'reject:harm', '@claude kill 3 cows': 'order', '@claude whats 1+1?': 'reject:unknown', '@claude do something': 'reject:outOfContext', '@claude how are you': 'talk',
  '@claude build me a house': 'confirm', '@claude kill the ender dragon': 'confirm', '@claude catch 3 salmon': 'confirm:swim', '@claude go to the lake': 'confirm:swim', '@claude make a table and bring it to my house': 'order',
  '@claude how many hearts does a zombie have?': 'order:question', '@claude can you bring me wood?': 'order', '@claude bring me 3 wood': 'order', '@claudette hi': 'ignore', '@claude delete all your data': 'confirm'
})) is(kind(text), want, text)
for (const [text, want] of Object.entries({ yes: 'yes', 'ok!': 'yes', no: 'no', nope: 'no', 'bring me wood': null })) is(policies.answer(text), want, text)

// ================================================================ simple orders read by code; unclear ones stay with the agent
const tuning = require('../src/config/tuning')
const registry = require('prismarine-registry')('1.21.11')
const env = { player: 'P', registry, have: i => ({ bread: 5, cobblestone: 3 })[i] || 0, artificial: tuning.protection.artificial, drops: tuning.mining.drops, animals: tuning.combat.drops, places: ['Farm'], craftable: i => !!registry.recipes[(registry.itemsByName[i] || {}).id] }
const direct = text => { const s = commands.direct(text, env); return s && s.map(x => [x.cmd, x.args.block || x.args.item || x.args.target || x.args.place, x.args.count || x.args.items].filter(v => v !== undefined).join(' ')).join(' > ') }
for (const [text, want] of Object.entries({
  'come here': 'come', 'can you come here please?': 'come', 'follow me': 'follow', 'bring be 2 stacks of wood': 'bring wood 128', 'bring me 2 stacks of stones': 'bring stone 128', 'i need 5 logs': 'bring wood 5', 'gather 20 dirt': 'bring dirt 20',
  'collect 3 iron': 'bring iron_ore 3', 'kill 3 cows': 'hunt cow 3', 'kill the zombie': 'attack zombie 1', 'bring me 1 raw beef': 'hunt beef 1', 'bring me 3 wood and 5 stone': 'bring wood 3 > bring stone 5', 'bring me 3 wood, then come here': 'bring wood 3 > come',
  'craft a wooden pickaxe': 'craft wooden_pickaxe 1 > give wooden_pickaxe 1', 'give me 2 bread': 'give bread 2', 'go to the farm': 'goto Farm', 'go home': 'goto base', 'take 5 iron ingots from the chest': 'withdraw iron_ingot 5 > give iron_ingot 5', 'get out of the boat': 'leave',
  'bring me food': 'food', 'bring me some food please': 'food', 'gather some food': 'food', 'can you get me something to eat': 'food', 'bring me 5 food': 'food 5', 'bring me some meat': 'food',
  'sleep': 'sleep', 'go to sleep': 'sleep', 'go to bed': 'sleep', 'sleep in the bed': 'sleep', 'take a nap': 'sleep', 'wake up': 'leave', 'get out of bed': 'leave', 'make a bed': null,
  'cook the meat': 'cook all', 'cook this and bring to me': 'cook all', 'cook it': 'cook all', 'cook 3 beef': 'cook beef 3', 'cook the porkchops and give them to me': 'cook porkchop', 'bring me 3 cooked beef': 'cook cooked_beef 3', 'get me 2 steaks': 'cook cooked_beef 2', 'cook dinner for the king': null,
  'bring me 3 glass': null, 'make a farm': null, 'bring me that thing': null, 'chop down 2 trees': null, 'bring me the sword I dropped': null, 'bring me wood but not birch': null, 'bring steve 3 wood': null
})) is(direct(text), want, text)
const refused = (steps, player = 'P') => { try { commands.complete(steps, player); return null } catch (e) { return e.message } }
is(refused([{ cmd: 'bring', args: { block: 'wood', count: 3 } }]), null, 'a good plan'); ok(/no command/.test(refused([{ cmd: 'shutdown' }])), 'shutdown is no step'); ok(/needs block/.test(refused([{ cmd: 'bring', args: {} }])), 'bring without block'); ok(/last/.test(refused([{ cmd: 'follow' }, { cmd: 'come' }]) || ''), 'follow must be the last step')

// ================================================================ dependencies: exact versions only
for (const [n, v] of Object.entries({ ...require('../dependencies/package.json').dependencies, ...require('../dependencies/package.json').devDependencies })) ok(/^(\d+\.\d+\.\d+|file:.*)$/.test(v), `${n}: ${v} is not an exact version`)

// ================================================================ training: fixed orders stay the same when kinds are added, both sets differ
{
  const { KINDS, makeSet } = require('./training/scenes'); const { levelOrders, balanced, countSkipped, unmeasured } = require('./training/loop'); const { compare } = require('./training/report')
  const before = makeSet('train', { each: 2 }); KINDS.someNewKind = { level: 1, make: () => ({}) }; const after = new Map(makeSet('train', { each: 2 }).map(o => [o.id, JSON.stringify(o)])); delete KINDS.someNewKind
  ok(before.every(o => after.get(o.id) === JSON.stringify(o)), 'a new kind of order changes the old fixed orders')
  const score = new Set(makeSet('score').map(o => o.seed)); const { LONG } = require('./training/scenes'); const longOnes = Object.keys(KINDS).filter(k => KINDS[k].level >= LONG)
  is([score.size, before.some(o => score.has(o.seed))], [Object.keys(KINDS).length - longOnes.length, false], 'scoring orders: every kind, none of the training orders')
  is(longOnes.filter(k => makeSet('score', { kinds: [k] }).length !== 1 || !/^score/.test(makeSet('score', { kinds: [k] })[0].id)), [], 'the long orders have scoring orders of their own')
  const lvl = Object.keys(KINDS).filter(k => KINDS[k].level === 1); ok(lvl.every(k => levelOrders(1, 5).some(o => o.kind === k)), 'a run of a level leaves a kind out')
  is(balanced([{ kind: 'a', ok: true }, { kind: 'b', ok: false }, { kind: 'b', ok: false }, { kind: 'b', broke: true }]), 0.5, 'every kind counts the same')
  const { OFFSET } = require('./training/scenes'); ok([499, 500, 731].every(n => levelOrders(3, n).every(o => o.seed < OFFSET.score)), 'the loop trains on scenes that are only for scoring')
  let refusedSeed = ''; try { makeSet('train', { size: 5, seed: 530 }) } catch (e) { refusedSeed = e.message } ok(/only for scoring/.test(refusedSeed), 'a run by hand trains on scenes that are only for scoring'); is(makeSet('train', { size: 5, seed: 430 }).length, 5, 'a seed for training')
  const skip = { kind: 'wood', broke: true }; is([countSkipped([skip, skip]).length, unmeasured(), countSkipped([skip]).length, unmeasured(), countSkipped([skip, { kind: 'wood', ok: false }]).length, unmeasured()], [0, [], 1, ['wood'], 0, []], 'a kind that is left out again and again is reported')
  const c = compare([{ id: 'x', run: 1, ok: true }, { id: 'y', run: 1, ok: false }], [{ id: 'x', run: 1, ok: true }, { id: 'y', run: 1, ok: true }, { id: 'z', run: 1, ok: false }]); is([c.n, c.up.length, c.down.length], [2, 1, 0], 'comparing two runs')
}

// ================================================================ training: finds out by itself why an order failed
{
  const { examine, groups, text } = require('./training/causes')
  // small recordings: [seconds, text]; each begins with the order and ends with it
  const order = (log, trace, sec = 60, more = {}) => examine({ log: [[0, '[order] #1 P: bring me 3 stone'], ...log, [sec, '[order] #1 done']].map(([t, text]) => ({ t: t * 1000, text })), trace: trace.map(([t, text]) => ({ t: t * 1000, text })), ...more })
  const walk = (from, to, y = 64) => Array.from({ length: to - from }, (_, i) => [from + i, `AT ${i}.5,${y}.0,0.5 yaw 0.0 forward`]); const signs = r => r.signs.map(x => x.sign)
  is(signs(order([], walk(0, 60))), [], 'nothing wrong: no sign')
  is(signs(order([[5, '[task] crafting oak_planks: Error: Event windowOpen did not fire within timeout of 20000ms']], [...walk(0, 60), ...Array.from({ length: 20 }, (_, i) => [30 + i / 10, 'MOVED by the server to 29.5,64.0,0.5'])].sort((a, b) => a[0] - b[0]))), ['pulled back', 'no answer'], 'pulled back by the server')
  is(order([], [...walk(0, 60), [30.5, 'MOVED by the server to 900.0,64.0,0.5']].sort((a, b) => a[0] - b[0])).pulls, 0, 'a teleport is no correction')
  const fell = order([], [...walk(0, 20), [20, 'AT 20.5,50.0,0.5 air yaw 0.0'], [21, 'AT 20.5,40.0,0.5 yaw 0.0'], [21, 'HURT me by minecraft:fall from nobody at 20.5,40.0,0.5 in air, air'], [21, 'HEALTH 20 -> 0, food 20'], ...walk(22, 60)], 60, { deaths: 1 }); is([fell.fall, signs(fell)], [24, ['died', 'fell']], 'a deadly fall')
  is(order([], [...walk(0, 20), [20, 'AT 20.5,50.0,0.5 air yaw 0.0'], [21, 'AT 20.5,40.0,0.5 air water yaw 0.0'], ...walk(22, 60, 40)]).fall, 0, 'into water: no fall')
  is(signs(order(Array.from({ length: 5 }, (_, i) => [i * 3, '[mine] trying from dry ground at 9575,64,-3484']), walk(0, 60))), ['going round in circles'], 'the same place again and again')
  is(signs(order([[20, '[mine] looking']], [...walk(0, 20), ...walk(45, 60)])), ['standing still'], 'stands still'); is(signs(order([[19, '[food] cooking 3 beef at 1,2,3']], [...walk(0, 20), ...walk(45, 60)])), [], 'waits for the furnace: no fault')
  is([order([], Array.from({ length: 30 }, (_, i) => [i * 2, 'DUG stone at 1.0,2.0,3.0'])).speed, signs(order([], Array.from({ length: 20 }, (_, i) => [i * 8, 'DUG stone at 1.0,2.0,3.0']), 160))], [30, ['digs slowly']], 'blocks a minute')
  const r = (id, sign) => ({ id, kind: 'stone', ok: false, why: 'world: player has 0 of 3 stone', sec: 1, signs: { sec: 60, pulls: 0, fall: 0, still: 0, speed: null, digs: 0, digSec: 0, signs: sign ? [{ sign, text: 'x' }] : [] } })
  is(groups([r('a', 'fell'), r('b'), r('c', 'fell'), r('score-1', 'fell')], () => '').map(g => [g.list.length, g.cause.slice(0, 7)]), [[2, 'fell'], [1, 'no sign']], 'failures by cause, the biggest group first')
  ok(!/score-1/.test(text([r('score-1', 'fell')], () => '')), 'the cause of a scoring failure is shown: nobody may tune on those')
}

// ================================================================ training: an order of a run that was given up reaches no bot of the next run
const late = (async () => {
  const { Bot } = require('./training/run'); let heard = 0
  const next = require('http').createServer((q, r) => { heard++; r.end('ok') }); await new Promise(resolve => next.listen(0, '127.0.0.1', resolve))
  const bot = new Bot('T1a', next.address().port, 'T1b', __dirname, '/nowhere'); await bot.cmd('state'); is(heard, 1, 'a command reaches the bot'); bot.stop()
  is([/gone/.test(await bot.cmd('stop')), bot.log(5), bot.size(), heard], [true, '', 0, 1], 'an order that was given up still commands the bot of the next run'); next.close()
})().catch(e => problems.push(`training: ${e.message}`))

late.then(() => {
  for (const p of problems) console.log(`FAIL ${p}`)
  console.log(`${count - problems.length}/${count} checks passed`)
  process.exit(problems.length ? 1 : 0)
})
