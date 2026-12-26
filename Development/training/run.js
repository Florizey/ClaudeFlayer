'use strict'
// node run.js --label baseline --sets train,holdout --runs 3 --bots 2 [--only train-05,holdout-02]
// Per run: reset the world, start the server, start the pairs, hand out the orders (day phase, then night phase,
// since time is world-wide), write results/<label>/run<k>.jsonl, stop everything. Then prints the summary.
const fs = require('fs')
const os = require('os')
const path = require('path')
const server = require('./server')
const rconLib = require('./rcon')
const { Pair } = require('./commander')
const { summarize } = require('./summary')

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d }
const label = arg('label', 'adhoc'); const runs = Number(arg('runs', 1)); const bots = Number(arg('bots', 2))
const sets = arg('sets', 'train,holdout').split(','); const only = arg('only', '')
const OUT = path.join(__dirname, 'results', label)
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

async function oneRun (k, orders) {
  const out = path.join(OUT, `run${k}`)
  fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(out, { recursive: true })
  console.log(`run ${k}: ${await server.reset()}`)
  console.log((await server.start()).split('\n')[0])
  const pairs = []
  for (let n = 1; n <= bots; n++) { const p = new Pair({ n, outDir: out }); await p.start(); pairs.push(p) }
  const lines = []
  const health = []
  const monitor = setInterval(async () => { try { const t = await server.tps(); health.push({ tps: t.tps, mspt: t.mspt, freeGB: +(os.freemem() / 2 ** 30).toFixed(1), availGB: +(Number((/MemAvailable:\s+(\d+)/.exec(fs.readFileSync('/proc/meminfo', 'utf8')) || [0, 0])[1]) / 2 ** 20).toFixed(1) }) } catch {} }, 15000)
  for (const night of [false, true]) {
    const queue = orders.filter(o => !!o.night === night)
    if (!queue.length) continue
    const r = await rconLib.connect(); await r.cmd(night ? 'time set 18000' : 'time set 1000'); r.close()
    await Promise.all(pairs.map(async p => {
      while (queue.length) {
        const o = queue.shift()
        const rec = await p.run(o, k)
        rec.bot = p.botName
        lines.push(rec)
        fs.appendFileSync(path.join(OUT, `run${k}.jsonl`), JSON.stringify(rec) + '\n')
        console.log(`  ${rec.result === 'ok' ? 'ok  ' : 'FAIL'} ${rec.id.padEnd(11)} ${String(rec.seconds).padStart(6)}s ${rec.order}${rec.mods.length ? ' [' + rec.mods.join(',') + ']' : ''}${rec.result === 'ok' ? '' : ' -> ' + rec.reason}`)
      }
    }))
  }
  clearInterval(monitor)
  for (const p of pairs) await p.close()
  console.log(`run ${k}: ${await server.stop()}`)
  const minTps = Math.min(...health.map(h => h.tps).filter(Number.isFinite)); const minMem = Math.min(...health.map(h => h.availGB)) // TPS samples the server could not answer (starting up) do not count
  fs.writeFileSync(path.join(out, 'health.json'), JSON.stringify(health))
  console.log(`run ${k}: lowest TPS ${minTps.toFixed(1)}, lowest available memory ${minMem} GB`)
  return lines
}

async function main () {
  let orders = sets.flatMap(s => JSON.parse(fs.readFileSync(path.join(__dirname, 'sets', `${s}.json`), 'utf8')))
  if (only) orders = orders.filter(o => only.split(',').includes(o.id))
  fs.mkdirSync(OUT, { recursive: true })
  for (let k = 1; k <= runs; k++) {
    fs.rmSync(path.join(OUT, `run${k}.jsonl`), { force: true })
    await oneRun(k, orders)
  }
  console.log(summarize(OUT))
}
main().then(() => process.exit(0), async e => { console.error(e); try { console.log(await server.stop()) } catch {} process.exit(1) }) // exit: stray sockets or timers must not keep it alive
