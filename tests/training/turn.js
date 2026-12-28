'use strict'
// One at a time: there is one training server, and the behaviour tests measure time. Whoever wants a turn gets it as soon as the
// loop is between two runs; the loop waits meanwhile and goes on by itself.   node tests/training/turn.js npm test
const fs = require('fs')
const path = require('path')
const { spawn } = require('child_process')

const RESULTS = path.join(__dirname, 'results'); const LOCK = path.join(RESULTS, 'run.lock'); const WANT = path.join(RESULTS, `want.${process.pid}`)
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const alive = pid => { try { process.kill(pid, 0); return true } catch (e) { return e.code === 'EPERM' } }
const holder = () => { try { const pid = Number(fs.readFileSync(LOCK, 'utf8')); return pid && alive(pid) ? pid : 0 } catch { return 0 } }
const wanted = () => fs.readdirSync(RESULTS).some(f => /^want\.\d+$/.test(f) && Number(f.slice(5)) !== process.pid && alive(Number(f.slice(5))))

// polite: the loop, lets everybody else go first. giveUp: () → true ends the waiting. → release(), or null when it gave up
async function take ({ polite = false, giveUp = () => false } = {}) {
  if (process.env.TRAIN_TURN) return () => {} // started by somebody who has the turn
  fs.mkdirSync(RESULTS, { recursive: true }); if (!polite) fs.writeFileSync(WANT, '')
  const done = () => fs.rmSync(WANT, { force: true }); let told = false
  while (true) {
    if (giveUp()) { done(); return null }
    if (!holder() && !(polite && wanted())) {
      fs.rmSync(LOCK, { force: true })
      try { fs.writeFileSync(LOCK, String(process.pid), { flag: 'wx' }); break } catch {} // somebody was faster
    }
    if (!told && !polite) { told = true; console.log(`waiting for my turn (the run of process ${holder()} ends first)`) }
    await sleep(1000)
  }
  return () => { done(); if (holder() === process.pid) fs.rmSync(LOCK, { force: true }) }
}

module.exports = { take, holder }
if (require.main === module) {
  const [cmd, ...args] = process.argv.slice(2)
  if (!cmd) { console.log('usage: turn.js <command that needs the PC for itself>'); process.exit(1) }
  take().then(release => {
    const p = spawn(cmd, args, { stdio: 'inherit', env: { ...process.env, TRAIN_TURN: '1' } })
    p.on('error', e => { release(); console.error(e.message); process.exit(1) }); p.on('exit', code => { release(); process.exit(code === null ? 1 : code) })
  })
}
