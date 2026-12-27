'use strict'
// Measures how the bot looks to other players: what it tells the server about its head and its steps. Loaded into every bot with
// NODE_OPTIONS="--require <this file>"; writes <HEAD_DIR>/<name>.json every second. Read it with: node tests/training/head.js <dir>
//   snap       the head jumps more than 60 degrees in one tick          back   walks against the way it looks (more than 100 degrees)
//   flips      it swings more than 20 degrees one way and within half a second as far back, however many ticks that takes    turn   degrees of head movement per second
const fs = require('fs'); const path = require('path')
if (require.main === module) {
  const all = fs.readdirSync(process.argv[2]).filter(f => /\.json$/.test(f)).map(f => JSON.parse(fs.readFileSync(path.join(process.argv[2], f)))).filter(x => x.busy > 100)
  const sum = k => all.reduce((n, x) => n + x[k], 0); const min = sum('busy') / 20 / 60
  console.log(`${all.length} bots, ${min.toFixed(1)} busy minutes | per minute: snaps ${(sum('snap') / min).toFixed(1)}, flips ${(sum('flips') / min).toFixed(1)} | turning ${(sum('turn') / min / 60).toFixed(0)} degrees/s | backwards ${(100 * sum('back') / Math.max(1, sum('moved'))).toFixed(1)} % of its steps | faster than a sprint: ${(100 * sum('fast') / Math.max(1, sum('moved'))).toFixed(2)} %`)
} else if (process.env.HEAD_DIR && /main\.js$/.test(process.argv[1] || '')) {
  const Module = require('module'); const load = Module._load; let done = false
  Module._load = function (name, ...rest) {
    const m = load.call(this, name, ...rest)
    if (name === 'minecraft-protocol' && !done && m.createClient) {
      done = true; const create = m.createClient
      m.createClient = o => { const c = create(o); watch(c); return c }
    }
    return m
  }
  const watch = c => {
    const s = { busy: 0, moved: 0, snap: 0, flips: 0, turn: 0, back: 0, fast: 0 }; let yaw = null; let at = null; let run = 0; let before = 0; let turnedAt = 0; let counted = false
    const write = c.write.bind(c)
    c.write = (name, d) => {
      if (/^(position_look|look|position)$/.test(name)) {
        const now = Date.now(); s.busy++
        if (d.yaw !== undefined) {
          if (yaw !== null) {
            const turn = ((d.yaw - yaw) % 360 + 540) % 360 - 180; s.turn += Math.abs(turn)
            if (Math.abs(turn) > 60) s.snap++
            if (turn) { if (run * turn < 0) { before = run; run = 0; turnedAt = now; counted = false } run += turn }
            if (!counted && Math.abs(run) > 20 && Math.abs(before) > 20 && now - turnedAt < 500) { s.flips++; counted = true }
          }
          yaw = d.yaw
        }
        if (d.x !== undefined) {
          if (at) {
            const [dx, dz] = [d.x - at.x, d.z - at.z]; const step = Math.hypot(dx, dz)
            if (step > 0.08 && step < 3) {
              s.moved++; const way = Math.atan2(-dx, dz) * 180 / Math.PI; const off = Math.abs(((way - yaw) % 360 + 540) % 360 - 180)
              if (off > 100) s.back++
              if (step > 0.9) s.fast++
            }
          }
          at = { x: d.x, z: d.z }
        }
      }
      return write(name, d)
    }
    setInterval(() => { try { fs.writeFileSync(path.join(process.env.HEAD_DIR, `${process.argv[4]}.json`), JSON.stringify(s)) } catch {} }, 1000).unref()
  }
}
