'use strict'
// One order's lines from its bot's log, without the other pairs' chat. Never for holdout orders (only scored).
// Usage: node show.js <label> <run> <order id> [max lines]
const fs = require('fs')
const path = require('path')
const [label, run, id, max = 40] = process.argv.slice(2)
if (/^holdout/.test(id)) { console.error('holdout orders are only scored, not looked into'); process.exit(1) }
const dir = path.join(__dirname, 'results', label)
const rec = fs.readFileSync(path.join(dir, `run${run}.jsonl`), 'utf8').trim().split('\n').map(JSON.parse).find(r => r.id === id)
if (!rec) { console.error('no such order in that run'); process.exit(1) }
const n = rec.bot.replace(/\D/g, '')
const lines = fs.readFileSync(path.join(dir, `run${run}`, 'logs', `bot${n}.log`), 'utf8').split('\n')
const cmd = `TCmd${n}`
const start = lines.findIndex(l => l.includes(`[chat] ${cmd}: @claude ${rec.order}`))
const out = []
for (let i = Math.max(0, start); i < lines.length && out.length < max; i++) {
  const l = lines[i]
  if (/\[chat\] T(Cmd|Bot)\d/.test(l) && !l.includes(`${cmd}:`) && !l.includes(`${rec.bot}:`)) continue
  if (i > start && l.includes(`[chat] ${cmd}: @claude `) && !l.includes(rec.order)) break // the next order
  out.push(l.slice(0, 220))
}
console.log(`${id} run ${run} ${rec.bot}: ${rec.order} [${rec.mods}] -> ${rec.result} ${rec.reason || ''} ${rec.error || ''}`)
console.log(out.join('\n'))
