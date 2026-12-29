'use strict'
// Trains without anybody watching, until it is told to stop:   touch tests/training/STOP   (or end the process)
//   node tests/training/loop.js [--sweep] [--new]      goes on where it stopped; --sweep: tests every kind again first; --new: forgets all
// 1. The tasks in tests/test.md. 2. The sweep: every kind of order on its own, the weak ones once more → results/ranking.md.
// 3. Random orders, common ones first, half of them of the kinds that are weak; a level is done after 3 runs in a row at 95 %.
// A kind of order that fails becomes a topic: one number of the settings is changed in a COPY of the code (tests/training/candidate),
// the same orders run with and without it, and the change is kept only if it is clearly better. A topic ends after 8 rounds,
// or 5 without improvement. What no number can fix is written down for the agent: results/todo.md. Kept changes: results/winners.md.
// The bots run the last commit, so src/ can be edited meanwhile; a new commit is used from the next run on. Tests and single runs get
// their turn between two runs (turn.js). It never touches a file outside tests/. The scoring orders are only run to measure, after every level.
const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')
const { run, summary, line, copyCode, RESULTS, COPIES, ROOT } = require('./run')
const { KINDS, makeSet, OFFSET } = require('./scenes')
const { rank, table, strength } = require('./report')
const causes = require('./causes')
const server = require('./server')

const STOP = path.join(__dirname, 'STOP'); const STATE = path.join(RESULTS, 'state.json'); const LOG = path.join(RESULTS, 'loop.log')
const GOAL = 0.95; const IN_A_ROW = 3; const ROUNDS = 8; const DRY_ROUNDS = 5; const SAME_ORDERS = 10 // orders per side of a comparison
const SWEEP = { each: 12, more: 24, weak: 0.9, perRun: 100 } // every kind so often, and so many more of those under `weak`
const REMEMBER = 40; const KEEP_RUNS = 40 // results per kind that count for how weak it is; runs of the loop whose recordings stay
const stopped = () => fs.existsSync(STOP)
const log = text => { const l = `${new Date().toLocaleString('sv')} ${text}`; console.log(l); fs.appendFileSync(LOG, l + '\n') }
const note = (file, text) => { const f = path.join(RESULTS, file); if (!fs.existsSync(f) || !fs.readFileSync(f, 'utf8').includes(text)) fs.appendFileSync(f, text + '\n') }

// What may be tried for a kind: [file, setting as it stands in the file, other values]. Only ranges, waits and tries.
// Protection, player safety, confirmations and checks never belong here; care near water and holes may only grow.
const KNOBS = {
  walk: [['movement', 'thinkTimeoutMs', [3000, 8000]], ['movement', 'stallSec', [4, 8]], ['movement', 'retries', [6]], ['movement', 'waterCost', [80]], ['movement', 'holeEdgeCost', [20]]],
  mine: [['tuning', 'pickupWaitMs', [500, 1100]], ['tuning', 'dropSettleMs', [250, 700]], ['tuning', 'treeThinkMs', [600, 2000]], ['tuning', 'treeTries', [2, 6]], ['tuning', 'candidates', [40, 160]]],
  give: [['tuning', 'throwDistance', [2]], ['tuning', 'aimMs', [100, 350]], ['tuning', 'dropGiveUpSec', [3, 8]]],
  fight: [['tuning', 'chaseGiveUpSec', [8, 25]], ['tuning', 'chaseDistance', [1]], ['tuning', 'dropDelayMs', [900]], ['tuning', 'hitRange', [3]]]
}
const AREA = { walk: /^(come|follow|river|broad|far|pond|death)$/, fight: /^(fight|hunt|fish|night)$/, give: /^(give|collect|fetch|store|craft)$/, mine: /./ }
const knobsFor = kind => { const area = Object.keys(AREA).find(a => AREA[a].test(kind)); return [area, ...(area === 'give' ? [] : ['give'])].flatMap(a => KNOBS[a]).flatMap(([file, name, values]) => values.map(value => ({ file, name, value }))) }
const FILES = { movement: 'src/bot/movement.js', tuning: 'src/config/tuning.js' }

// ================================================================ what it remembers over a stop: written after every run
const fresh = () => ({ seed: 100, n: 0, level: 1, good: 0, runs: 0, tried: [], kept: [], tasks: '', stats: {}, skipped: {}, sweep: null })
let state = fresh()
const save = () => { fs.writeFileSync(STATE + '.new', JSON.stringify(state)); fs.renameSync(STATE + '.new', STATE) }
const nextSeed = () => ++state.seed
// Orders the training itself could not set up count for nothing. A kind that is left out again and again is not measured at all:
// it is reported, and no level is done meanwhile
const NEVER = 3 // left out so often one after the other
const unmeasured = () => Object.keys(state.skipped).filter(k => state.skipped[k] >= NEVER)
function countSkipped (out) { // → the orders with which a kind reached that number
  const news = []
  for (const r of out) if (KINDS[r.kind]) {
    if (!r.broke) { delete state.skipped[r.kind]; continue }
    state.skipped[r.kind] = (state.skipped[r.kind] || 0) + 1
    if (state.skipped[r.kind] === NEVER) news.push(r)
  }
  return news
}
function remember (out) {
  for (const r of countSkipped(out)) { const text = `${r.kind}: left out ${NEVER} times in a row, it is not measured: ${r.why}`; log(`  NOT MEASURED ${text}`); note('todo.md', `- training: ${text} (${r.id})`) }
  for (const r of out) if (!r.broke && KINDS[r.kind]) { const l = state.stats[r.kind] = state.stats[r.kind] || []; l.push({ ok: r.ok, hurt: r.hurt, deaths: r.deaths, sec: r.sec }); while (l.length > REMEMBER) l.shift() }
  fs.writeFileSync(path.join(RESULTS, 'ranking.md'), `Every kind of order, the weakest first: its last results, at most ${REMEMBER}.\n\n${table(rank(state.stats))}\n`); save()
}

// ================================================================ the code the bots run: the last commit, never half a change
const git = (...a) => execFileSync('git', a, { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 28 })
let code = { id: '', dir: '' }; const toolsAt = () => { try { return git('log', '-1', '--format=%h', '--', 'tests/training').toString().trim() } catch { return '' } }; const tools = toolsAt()
function lastCommit () {
  let id; try { id = git('rev-parse', '--short', 'HEAD').toString().trim() } catch { return code.dir ? code : (code = { id: 'no git', dir: copyCode('code') }) }
  if (id === code.id) return code
  const from = path.join(COPIES, 'commit'); fs.rmSync(from, { recursive: true, force: true }); fs.mkdirSync(from, { recursive: true })
  execFileSync('tar', ['-x', '-C', from], { input: git('archive', 'HEAD', 'src') }); code = { id, dir: copyCode('code', from) }
  log(`the bots run commit ${id}`); if (toolsAt() !== tools) log('  the training itself was changed too: that needs a new start of the loop')
  const now = c => (setting(c).exec(fs.readFileSync(path.join(code.dir, FILES[c.file]), 'utf8')) || [])[2]
  state.kept = state.kept.filter(c => now(c) === String(c.was)) // taken over into src/, or changed by hand: that counts now
  return code
}
const setting = c => new RegExp(`(\\b${c.name}: )(-?[\\d.]+)`)
// a copy of it with the changes kept so far, and one more
function makeCandidate (name, changes, from = lastCommit().dir) {
  const dir = copyCode(name, from)
  for (const c of changes) {
    const f = path.join(dir, FILES[c.file]); const text = fs.readFileSync(f, 'utf8'); const re = setting(c)
    if (!re.test(text)) throw new Error(`no setting ${c.name} in ${FILES[c.file]}`)
    c.was = re.exec(text)[2]; fs.writeFileSync(f, text.replace(re, `$1${c.value}`))
  }
  return dir
}

// Better beyond doubt? More orders done, by more than luck explains, or the same and clearly faster. Never at the cost of safety
function verdict (a, b) {
  const [x, y] = [summary(a), summary(b)]
  if (y.broken > x.broken || y.hurt > x.hurt || y.deathsPer100 > x.deathsPer100) return { better: false, why: 'less safe' }
  const p = (x.success * x.n + y.success * y.n) / (x.n + y.n); const luck = Math.sqrt(p * (1 - p) * (1 / x.n + 1 / y.n)) || 0
  if (y.success - x.success > Math.max(1.64 * luck, 0.05)) return { better: true, why: `${(x.success * 100).toFixed(0)}% → ${(y.success * 100).toFixed(0)}%` }
  if (y.success >= x.success && y.medianSec < x.medianSec * 0.85) return { better: true, why: `${x.medianSec} s → ${y.medianSec} s per order` }
  return { better: false, why: `${(x.success * 100).toFixed(0)}% → ${(y.success * 100).toFixed(0)}%, ${x.medianSec} s → ${y.medianSec} s: no clear difference` }
}

const go = async (what, orders, dir, runs = 1) => { for (let i = 0; ; i++) try { return await once(what, orders, dir, runs) } catch (e) { log(`  run ended early: ${e.message}`); if (i > 1) throw e } } // the server may freeze: again
async function once (what, orders, dir, runs) {
  const label = () => `loop-${String(state.n).padStart(4, '0')}-${what}`
  do state.n++; while (fs.existsSync(path.join(RESULTS, `${label()}.jsonl`)))
  const { id, dir: plain } = lastCommit(); const root = dir || (state.kept.length ? makeCandidate('best', state.kept) : plain)
  const r = await run(label(), orders, { runs, root, quiet: true, polite: true, giveUp: stopped, code: id })
  const old = fs.readdirSync(path.join(RESULTS, 'work')).filter(f => /^loop-\d+-/.test(f)).sort((a, b) => parseInt(b.slice(5)) - parseInt(a.slice(5))).slice(KEEP_RUNS)
  for (const f of old) fs.rmSync(path.join(RESULTS, 'work', f), { recursive: true, force: true }) // only recordings, the results stay
  return r
}

// ================================================================ which orders
// Orders for one run of the sweep: no place twice, so that nobody finds the holes of another
function pack (orders, max) {
  const runs = []; const spots = server.spots().length
  for (const o of orders) { const r = runs.find(r => r.list.length < max && !r.places.has(o.slot % spots)) || runs[runs.push({ list: [], places: new Set() }) - 1]; r.list.push(o); r.places.add(o.slot % spots) }
  return runs.map(r => r.list)
}
async function sweep () {
  const s = state.sweep; const all = makeSet('train', { each: SWEEP.each })
  const part = async orders => {
    const has = new Set(s.done.map(d => d.id)); const runs = pack(orders.filter(o => !has.has(o.id)), SWEEP.perRun)
    for (const [i, list] of runs.entries()) {
      if (stopped()) return false
      const { out } = await go('sweep', list); s.done.push(...out.map(r => ({ id: r.id, kind: r.kind, ok: r.ok, broke: r.broke }))); remember(out); report(out)
      log(`sweep, run ${i + 1} of ${runs.length}: ${line(summary(out))}`)
    }
    return !stopped()
  }
  if (!await part(all)) return
  const weak = Object.keys(KINDS).filter(k => { const l = s.done.filter(d => d.kind === k && !d.broke && Number(d.id.split('-').pop()) <= SWEEP.each); return l.length && l.filter(d => d.ok).length / l.length < SWEEP.weak })
  log(`sweep: weak are ${weak.join(', ') || 'none'}`)
  if (weak.length && !await part(makeSet('train', { kinds: weak, each: SWEEP.each + SWEEP.more }).filter(o => weak.includes(o.kind)))) return
  state.sweep = { finished: true }; save(); log(`sweep done, see results/ranking.md. The weakest: ${rank(state.stats).slice(0, 8).map(r => `${r.kind} ${r.ok}/${r.n}`).join(', ')}`)
}
// every kind of the level once, and as many again drawn by how weak they are: one that fails half the time comes about ten times as often
// as one that always works
function levelOrders (level, seed, random = Math.random) {
  const kinds = Object.keys(KINDS).filter(k => KINDS[k].level === level); const weight = k => 0.05 + (1 - strength(state.stats[k] || []))
  const total = kinds.reduce((n, k) => n + weight(k), 0); const draw = () => { let x = random() * total; return kinds.find(k => (x -= weight(k)) <= 0) || kinds[0] }
  return [...kinds, ...kinds.map(draw)].map((kind, i) => ({ id: `random-${seed}-${i + 1}`, kind, seed: OFFSET.random + seed % (OFFSET.score / 1000) * 1000 + i })) // never up to the scenes that are only for scoring
}
// The rate of a level, every kind counts the same: else the weak ones that come more often would lower it
function balanced (out) { const by = {}; for (const r of out) if (!r.broke) (by[r.kind] = by[r.kind] || []).push(r.ok ? 1 : 0); const l = Object.values(by).map(a => a.reduce((x, y) => x + y, 0) / a.length); return l.length ? l.reduce((x, y) => x + y, 0) / l.length : 0 }

async function topic (kind) {
  const known = knobsFor(kind); let dry = 0; let won = 0
  log(`topic ${kind}: ${known.length} changes to try`)
  for (let round = 1; round <= Math.min(ROUNDS, known.length) && dry < DRY_ROUNDS && !stopped(); round++) {
    const change = known[(round - 1 + state.seed) % known.length]; const orders = makeSet('train', { kinds: [kind], size: SAME_ORDERS, seed: nextSeed() })
    // one after the other in a clean world each time, so both see the same places; twice, in both orders
    const base = []; const cand = []
    for (const first of [true, false]) for (const isBase of [first, !first]) { if (stopped()) return; const r = await go(isBase ? 'base' : 'cand', orders, isBase ? undefined : makeCandidate('try', [...state.kept, change])); (isBase ? base : cand).push(...r.out) }
    const v = verdict(base, cand); log(`  round ${round}: ${change.name} ${change.was} → ${change.value}: ${v.better ? 'KEPT' : 'undone'} (${v.why})`)
    if (v.better) { state.kept.push(change); save(); won++; dry = 0; note('winners.md', `- ${FILES[change.file]}: ${change.name} ${change.was} → ${change.value}, for "${kind}": ${v.why}`) } else dry++
  }
  return won
}

const failures = out => { const f = {}; for (const r of out) if (!r.ok && !r.broke) (f[r.kind] = f[r.kind] || []).push(r); return Object.entries(f).sort((a, b) => b[1].length - a[1].length) }
function report (out) { for (const [kind, list] of failures(out)) for (const r of list) note('todo.md', `- ${kind} (${r.id}): "${r.order}" ${r.why.replace(/\d+,-?\d+,-?\d+/g, 'x,y,z')}${why(r)}`) }
const why = r => { const c = causes.short(r, path.join(RESULTS, 'work', r.label || '')); return c ? ` → ${c.replace(/\d+,-?\d+,-?\d+/g, 'x,y,z')}` : '' } // what the recording says, see causes.js

async function main () {
  const asked = process.argv.slice(2)
  fs.mkdirSync(RESULTS, { recursive: true }); fs.rmSync(STOP, { force: true })
  if (!asked.includes('--new')) try { state = { ...fresh(), ...JSON.parse(fs.readFileSync(STATE, 'utf8')) } } catch {}
  if (!state.n) state.n = Math.max(0, ...fs.readdirSync(RESULTS).map(f => Number((/^loop-(\d+)-/.exec(f) || [])[1]) || 0)) // never the number of an old run
  if (!state.sweep || asked.includes('--sweep')) state.sweep = { done: [] }
  log(`training ${state.n ? `goes on after run ${state.n}, level ${state.level}` : 'starts'}`)
  // the owner's tasks come first: lines "- order | check | what the bot carries" under "## Tasks"; again only when they change
  const md = fs.readFileSync(path.join(ROOT, 'tests', 'test.md'), 'utf8'); const part = (/^## Tasks\s*$([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(md) || [])[1] || ''
  const tasks = [...part.matchAll(/^- (.+)$/gm)].map((m, i) => ({ id: `task-${i + 1}`, kind: 'task', task: m[1], seed: 900 + i })); const text = tasks.map(t => t.task).join('\n')
  if (tasks.length && text !== state.tasks && !stopped()) { const r = await go('tasks', tasks, undefined, 3); log(`tasks of test.md: ${line(summary(r.out))}`); report(r.out); if (!stopped()) { state.tasks = text; save() } }
  if (!state.sweep.finished) await sweep()
  while (!stopped()) {
    while (state.good < IN_A_ROW && state.runs < 12) {
      const r = await go(`level${state.level}`, levelOrders(state.level, nextSeed())); if (stopped()) { remember(r.out); return }
      const s = summary(r.out); const rate = balanced(r.out); state.good = rate >= GOAL && !s.broken && !s.hurt && !unmeasured().length ? state.good + 1 : 0; state.runs++; remember(r.out)
      log(`level ${state.level}, ${state.good}/${IN_A_ROW} in a row, ${(rate * 100).toFixed(1)}% with every kind counted the same: ${line(s)}`); report(r.out)
      const worst = failures(r.out).find(([k, l]) => !state.tried.includes(k) && l.length > 1)
      if (worst) { state.tried.push(worst[0]); await topic(worst[0]); save(); if (stopped()) return }
    }
    const s = await go('score', makeSet('score')); if (stopped()) return
    log(`SCORE after level ${state.level}: ${line(summary(s.out))}`); Object.assign(state, { level: state.level % 4 + 1, good: 0, runs: 0, tried: [] }); save()
  }
}
module.exports = { countSkipped, unmeasured, verdict, makeCandidate, levelOrders, balanced, pack, KNOBS, FILES }
if (require.main === module) main().then(async () => { log('stopped'); log(await server.stop()); process.exit(0) }).catch(async e => { log(`ended: ${e.stack}`); await server.stop().catch(() => {}); process.exit(1) })
