'use strict'
// Trains without anybody watching, until it is told to stop:   touch tests/training/STOP   (or end the process)
//   node tests/training/loop.js
// 1. The tasks in tests/test.md. 2. Random orders, common ones first; a level is done after 3 runs in a row at 95 %.
// A kind of order that fails becomes a topic: one number of the settings is changed in a COPY of the code (tests/training/candidate),
// the same orders run with and without it, and the change is kept only if it is clearly better. A topic ends after 8 rounds,
// or 5 without improvement. What no number can fix is written down for the agent: results/todo.md. Kept changes: results/winners.md.
// It never touches a file outside tests/. The scoring orders are only run to measure, after every level.
const fs = require('fs')
const path = require('path')
const { run, summary, line, RESULTS, ROOT } = require('./run')
const { KINDS, makeSet } = require('./scenes')
const server = require('./server')

const STOP = path.join(__dirname, 'STOP'); const CANDIDATE = path.join(__dirname, 'candidate'); const LOG = path.join(RESULTS, 'loop.log')
const GOAL = 0.95; const IN_A_ROW = 3; const ROUNDS = 8; const DRY_ROUNDS = 5; const SAME_ORDERS = 10 // orders per side of a comparison
const stopped = () => fs.existsSync(STOP)
const log = text => { const l = `${new Date().toISOString().slice(0, 19).replace('T', ' ')} ${text}`; console.log(l); fs.appendFileSync(LOG, l + '\n') }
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

// a copy of the code with the changes kept so far, and one more
function makeCandidate (dir, changes) {
  fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true })
  fs.cpSync(path.join(ROOT, 'src'), path.join(dir, 'src'), { recursive: true, filter: f => path.relative(ROOT, f) !== path.join('src', 'cache') })
  fs.symlinkSync(fs.realpathSync(path.join(ROOT, 'node_modules')), path.join(dir, 'node_modules'), 'junction')
  for (const c of changes) {
    const f = path.join(dir, FILES[c.file]); const text = fs.readFileSync(f, 'utf8'); const re = new RegExp(`(\\b${c.name}: )(-?[\\d.]+)`)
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

const kept = [] // changes that won
let seed = 100
let n = 0
const go = async (what, orders, dir, runs = 1) => { for (let i = 0; ; i++) try { return await once(what, orders, dir, runs) } catch (e) { log(`  run ended early: ${e.message}`); if (i > 1) throw e } } // the server may freeze: again
const once = (what, orders, dir, runs) => run(`loop-${String(++n).padStart(4, '0')}-${what}`, orders, { runs, root: dir || (kept.length ? makeCandidate(path.join(CANDIDATE, 'best'), kept) : ROOT), quiet: true })

async function topic (kind) {
  const known = knobsFor(kind); let dry = 0; let won = 0
  log(`topic ${kind}: ${known.length} changes to try`)
  for (let round = 1; round <= Math.min(ROUNDS, known.length) && dry < DRY_ROUNDS && !stopped(); round++) {
    const change = known[(round - 1 + seed) % known.length]; const orders = makeSet('train', { kinds: [kind], size: SAME_ORDERS, seed: ++seed })
    // one after the other in a clean world each time, so both see the same places; twice, in both orders
    const base = []; const cand = []
    for (const first of [true, false]) for (const isBase of [first, !first]) { if (stopped()) return; const r = await go(isBase ? 'base' : 'cand', orders, isBase ? undefined : makeCandidate(path.join(CANDIDATE, 'try'), [...kept, change])); (isBase ? base : cand).push(...r.out) }
    const v = verdict(base, cand); log(`  round ${round}: ${change.name} ${change.was} → ${change.value}: ${v.better ? 'KEPT' : 'undone'} (${v.why})`)
    if (v.better) { kept.push(change); won++; dry = 0; note('winners.md', `- ${FILES[change.file]}: ${change.name} ${change.was} → ${change.value}, for "${kind}": ${v.why}`) } else dry++
  }
  return won
}

const failures = out => { const f = {}; for (const r of out) if (!r.ok && !r.broke) (f[r.kind] = f[r.kind] || []).push(r); return Object.entries(f).sort((a, b) => b[1].length - a[1].length) }
function report (out) { for (const [kind, list] of failures(out)) for (const r of list) note('todo.md', `- ${kind} (${r.id}): "${r.order}" ${r.why.replace(/\d+,-?\d+,-?\d+/g, 'x,y,z')}`) }

async function main () {
  fs.mkdirSync(RESULTS, { recursive: true }); fs.rmSync(STOP, { force: true }); log('training starts')
  // the owner's tasks come first: lines "- order | check | what the bot carries" under "## Tasks"
  const md = fs.readFileSync(path.join(ROOT, 'tests', 'test.md'), 'utf8'); const part = (/^## Tasks\s*$([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(md) || [])[1] || ''
  const tasks = [...part.matchAll(/^- (.+)$/gm)].map((m, i) => ({ id: `task-${i + 1}`, kind: 'task', task: m[1], seed: 900 + i }))
  if (tasks.length && !stopped()) { const r = await go('tasks', tasks, undefined, 3); log(`tasks of test.md: ${line(summary(r.out))}`); report(r.out) }
  while (!stopped()) {
    for (const level of [1, 2, 3, 4]) {
      const tried = new Set()
      for (let good = 0, runs = 0; good < IN_A_ROW && runs < 12 && !stopped(); runs++) {
        const r = await go(`level${level}`, makeSet('random', { levels: [level], size: 2 * Object.values(KINDS).filter(k => k.level === level).length, seed: ++seed })); if (stopped()) break
        const s = summary(r.out); good = s.success >= GOAL && !s.broken && !s.hurt ? good + 1 : 0
        log(`level ${level}, ${good}/${IN_A_ROW} in a row: ${line(s)}`); report(r.out)
        const worst = failures(r.out).find(([k, l]) => !tried.has(k) && l.length > 1)
        if (worst) { tried.add(worst[0]); await topic(worst[0]) }
      }
      if (stopped()) break
      const s = await go('score', makeSet('score', { size: 40 })); log(`SCORE after level ${level}: ${line(summary(s.out))}`)
    }
  }
}
module.exports = { verdict, makeCandidate, KNOBS, FILES }
if (require.main === module) main().then(async () => { log('stopped'); log(await server.stop()); process.exit(0) }).catch(async e => { log(`ended: ${e.stack}`); await server.stop().catch(() => {}); process.exit(1) })
