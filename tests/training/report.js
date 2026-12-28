'use strict'
// Reads the results.  node tests/training/report.js <label> [<label> ...]   numbers, every order that failed or hurt a player, and why: the failures by cause (causes.js)
//                                                   compare <before> <after>  the same orders in two runs: what got better, what worse
//                                                   show <label> <id> [run]   all that was recorded of one order, also a good one
//                                                   ranking                   every kind, the weakest first
const fs = require('fs')
const path = require('path')
const { summary, line, read, RESULTS } = require('./run')
const causes = require('./causes')

const pct = x => `${Math.round(x * 100)} %`
// how likely luck alone moves this many of the orders that changed to one side
function luck (up, down) { const n = up + down; let p = 0; let c = 1; for (let k = 0; k <= Math.min(up, down); k++) { p += c; c = c * (n - k) / (k + 1) } return n ? Math.min(1, 2 * p / 2 ** n) : 1 }
function compare (before, after) {
  const id = r => `${r.id} ${r.run}`; const old = new Map(before.filter(r => !r.broke).map(r => [id(r), r])); const up = []; const down = []; let same = 0
  for (const r of after) { const o = old.get(id(r)); if (!o || r.broke) continue; if (o.ok === r.ok) same++; else (r.ok ? up : down).push(r) }
  return { n: same + up.length + down.length, up, down, p: luck(up.length, down.length) }
}
// kinds with their last results → the weakest first. With few orders it stays careful: a guess of 50 % counts like two orders
const strength = list => (list.filter(r => r.ok).length + 1) / (list.length + 2)
const rank = stats => Object.entries(stats).filter(([, l]) => l.length).map(([kind, l]) => ({ kind, n: l.length, ok: l.filter(r => r.ok).length, hurt: l.filter(r => r.hurt).length, deaths: l.reduce((n, r) => n + (r.deaths || 0), 0), sec: Math.round(l.reduce((n, r) => n + r.sec, 0) / l.length), strength: strength(l) })).sort((a, b) => a.strength - b.strength || b.sec - a.sec)
const table = ranks => ['| Kind | Done | Of | Rate | Players hurt | Deaths | Seconds |', '|---|---|---|---|---|---|---|', ...ranks.map(r => `| ${r.kind} | ${r.ok} | ${r.n} | ${pct(r.ok / r.n)} | ${r.hurt} | ${r.deaths} | ${r.sec} |`)].join('\n')

function show (label, id, run = 1) {
  const r = read(label).find(r => r.id === id && r.run === Number(run)); if (!r) return `no order ${id} in run ${run} of ${label}`
  const dir = path.join(RESULTS, 'work', label); const clock = t => new Date(t).toTimeString().slice(0, 8)
  if (!r.by || !fs.existsSync(dir)) return `nothing recorded any more of ${id}\n${(r.log || []).join('\n')}`
  const out = []; const day = new Date(r.from).toDateString()
  for (const l of fs.readFileSync(path.join(dir, `${r.by}.log`)).subarray(r.logFrom, r.logTo).toString('utf8').split('\n')) if (l && !/\[chat\]/.test(l)) { const m = /^(\d\d:\d\d:\d\d) (.*)/.exec(l); if (m) out.push([Date.parse(`${day} ${m[1]}`), 'LOG', m[2]]) }
  for (const [who, name] of [['bot', r.by], ['player', r.player]]) {
    const f = path.join(dir, `${name}.trace`); if (!fs.existsSync(f)) continue
    for (const l of fs.readFileSync(f, 'utf8').split('\n')) { const i = l.indexOf(' '); const t = Number(l.slice(0, i)); if (t >= r.from && t <= r.to && !(who === 'player' && /^(GOAL|WAY)/.test(l.slice(i + 1)))) out.push([t, who, l.slice(i + 1)]) }
  }
  return [`${r.id} ${r.order}: ${r.ok ? 'done' : r.why} (${r.sec} s, hurt ${r.hurt}, code ${r.code})`, ...out.sort((a, b) => a[0] - b[0]).map(([t, who, text]) => `${clock(t)} ${who.padEnd(6)} ${text}`)].join('\n')
}

module.exports = { compare, luck, rank, table, strength }
if (require.main === module) {
  const [what, a, b, c] = process.argv.slice(2)
  if (!what) console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(1, 5).join('\n').replace(/^\/\/ /gm, ''))
  else if (what === 'ranking') console.log(fs.readFileSync(path.join(RESULTS, 'ranking.md'), 'utf8'))
  else if (what === 'show') console.log(show(a, b, c))
  else if (what === 'compare') {
    const x = read(a); const y = read(b); const d = compare(x, y)
    console.log(`before  ${line(summary(x))}\nafter   ${line(summary(y))}\nthe same ${d.n} orders: ${d.up.length} better, ${d.down.length} worse; by luck alone: ${pct(d.p)}`)
    for (const [t, l] of [['better', d.up], ['worse', d.down]]) for (const r of l) console.log(`  ${t} ${r.id}${r.why ? `: ${r.why.slice(0, 140)}` : ''}`)
  } else {
    const labels = process.argv.slice(2); const all = labels.flatMap(l => read(l).map(r => ({ ...r, label: l })))
    if (labels.length > 1) for (const l of labels) console.log(`${l}  ${line(summary(all.filter(r => r.label === l)))}`)
    else for (const n of [...new Set(all.map(r => r.run))]) console.log(`run ${n}  ${line(summary(all.filter(r => r.run === n)))}`)
    for (const r of all.filter(r => !r.ok || r.hurt)) console.log(`${r.broke ? 'skip' : r.ok ? 'hurt' : 'FAIL'} ${r.id} run ${r.run} ${r.sec} s: ${r.why.slice(0, 200)}${r.hurt ? ` player hurt ${r.hurt / 10}` : ''}`)
    console.log(`\n${causes.text(all, r => path.join(RESULTS, 'work', r.label))}`)
  }
}
