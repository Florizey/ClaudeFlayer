'use strict'
// node summary.js <results/label>  → per set: success, median and slowest time, deaths, rule violations; failures by cause
const fs = require('fs')
const path = require('path')
const median = a => { const s = [...a].sort((x, y) => x - y); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : 0 }
// a cause: the kind of failure in a few words, numbers removed, so equal causes group together
const cause = r => (r.reason || '').replace(/-?\d+(\.\d+)?/g, 'N').replace(/ at N N N/g, '').slice(0, 70) + (r.error && !/\[player told\]/.test(r.error) && r.result !== 'ok' ? ' | ' + r.error.replace(/-?\d+(\.\d+)?/g, 'N').slice(0, 70) : '')

function load (dir) {
  return fs.readdirSync(dir).filter(f => /^run\d+\.jsonl$/.test(f)).flatMap(f => fs.readFileSync(path.join(dir, f), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)))
}
function stats (recs) {
  const runs = [...new Set(recs.map(r => r.run))].sort()
  const per = runs.map(k => { const x = recs.filter(r => r.run === k); return x.filter(r => r.result === 'ok').length / x.length })
  const ok = recs.filter(r => r.result === 'ok')
  return {
    n: recs.length, success: ok.length / recs.length, perRun: per,
    median: median(ok.map(r => r.seconds)), slowest: Math.max(0, ...ok.map(r => r.seconds)),
    deaths: recs.reduce((s, r) => s + r.deaths, 0), violations: recs.filter(r => r.violations.length).length
  }
}
function summarize (dir) {
  const recs = load(dir)
  const lines = [`# ${path.basename(dir)}  (${recs.length} order runs)`]
  for (const set of ['train', 'holdout', 'safety', 'cross', 'base']) {
    const x = recs.filter(r => r.set === set); if (!x.length) continue
    const s = stats(x)
    lines.push(`${set.padEnd(8)} success ${(s.success * 100).toFixed(1)}% (runs: ${s.perRun.map(p => (p * 100).toFixed(0) + '%').join(' ')})  median ${s.median}s  slowest ${s.slowest}s  deaths ${s.deaths}  violations ${s.violations}`)
  }
  // only the training set is looked into
  const fails = recs.filter(r => ['train', 'safety', 'cross', 'base'].includes(r.set) && r.result !== 'ok') // holdout: scored, never looked into
  const by = {}
  for (const r of fails) { const c = `${r.kind}: ${cause(r)}`; (by[c] = by[c] || []).push(r.id + '/r' + r.run) }
  lines.push('train + safety + cross failures by cause:')
  for (const [c, ids] of Object.entries(by).sort((a, b) => b[1].length - a[1].length)) lines.push(`  ${String(ids.length).padStart(3)}  ${c}   [${[...new Set(ids)].slice(0, 6).join(' ')}]`)
  const kinds = {}
  for (const r of recs.filter(r => r.set === 'train')) { const k = kinds[r.kind] = kinds[r.kind] || [0, 0]; k[1]++; if (r.result === 'ok') k[0]++ }
  lines.push('train by kind: ' + Object.entries(kinds).map(([k, [a, b]]) => `${k} ${a}/${b}`).join('  '))
  return lines.join('\n')
}
module.exports = { summarize, load, stats }
if (require.main === module) console.log(summarize(path.resolve(process.argv[2])))
