'use strict'
// Candidate vs baseline on the same scenes: node compare.js <base label> <candidate label>
// Per set: mean success, the runs, and whether the gain is above run-to-run noise (the base runs' spread).
// Per order (train and safety only; holdout is only scored): successes out of the runs, the orders that changed.
const fs = require('fs')
const path = require('path')
const load = label => {
  const dir = path.join(__dirname, 'results', label)
  return fs.readdirSync(dir).filter(f => /^run\d+\.jsonl$/.test(f)).map(f => fs.readFileSync(path.join(dir, f), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse))
}
const [baseLabel, candLabel] = process.argv.slice(2)
const base = load(baseLabel); const cand = load(candLabel)
const pct = x => `${(x * 100).toFixed(1)}%`
let verdict = 'better'
for (const set of ['train', 'holdout', 'safety', 'cross', 'base']) {
  const rate = runs => runs.map(r => { const s = r.filter(x => x.set === set); return s.length ? s.filter(x => x.result === 'ok').length / s.length : NaN })
  const b = rate(base); const c = rate(cand)
  if (b.every(Number.isNaN) || c.every(Number.isNaN)) continue // a set only one of them ran
  const mean = a => a.reduce((s, x) => s + x, 0) / a.length
  const noise = Math.max(...b) - Math.min(...b)
  const gain = mean(c) - mean(b)
  const bad = runs => runs.flat().filter(x => x.set === set).reduce((n, x) => n + (x.deaths || 0) + (x.violations || []).length, 0)
  const tag = gain > noise ? 'ABOVE noise' : gain < -noise ? 'WORSE beyond noise' : 'within noise'
  console.log(`${set.padEnd(8)} ${pct(mean(b))} -> ${pct(mean(c))} (${gain >= 0 ? '+' : ''}${(gain * 100).toFixed(1)} pts; base runs ${b.map(pct).join(' ')}, cand runs ${c.map(pct).join(' ')}; noise ${(noise * 100).toFixed(1)} pts) ${tag}; deaths+violations ${bad(base)} -> ${bad(cand)}`)
  if (set !== 'holdout') {
    const per = runs => { const m = {}; for (const x of runs.flat().filter(x => x.set === set)) { m[x.id] = m[x.id] || [0, 0]; m[x.id][1]++; if (x.result === 'ok') m[x.id][0]++ } return m }
    const pb = per(base); const pc = per(cand)
    const moved = Object.keys(pb).filter(id => pc[id] && pb[id][0] !== pc[id][0]).map(id => `${id} ${pb[id][0]}/${pb[id][1]}->${pc[id][0]}/${pc[id][1]}`)
    if (moved.length) console.log(`         changed: ${moved.join(', ')}`)
  }
  if (gain < -noise || bad(cand) > bad(base) + 1) verdict = 'worse'
}
console.log(`verdict: ${verdict === 'worse' ? 'something got worse (undo unless explained)' : 'nothing got worse beyond noise'}`)
