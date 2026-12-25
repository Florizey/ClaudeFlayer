'use strict'
// Checks the project without joining a server: syntax of every .js file, every task folder loads, and every
// command is described in the help of its folder's settings.js (and nothing else is). Usage: node dependencies/check.js
const fs = require('fs')
const path = require('path')
const { spawnSync } = require('child_process')

const ROOT = path.join(__dirname, '..')
const problems = []
for (const top of ['static-configs', 'lib', 'optimization', 'dependencies']) {
  for (const f of fs.readdirSync(path.join(ROOT, top), { recursive: true })) {
    if (!f.endsWith('.js') || f.includes('node_modules')) continue
    const r = spawnSync(process.execPath, ['--check', path.join(ROOT, top, f)], { encoding: 'utf8' })
    if (r.status !== 0) problems.push(`${top}/${f}: ${r.stderr.trim()}`)
  }
}
if (!problems.length) {
  const optimization = require('../optimization')
  const { tasks, instant } = optimization.loadCommands({ optimization, opt: optimization.settings })
  for (const n of optimization.names()) if (/: $/.test(optimization.get(n).about)) problems.push(`optimization/${n}/settings.js: no about`)
  const help = Object.assign({}, ...optimization.names().map(n => optimization.get(n).help))
  const core = ['events', 'reload', 'quit', 'shutdown', 'connect', 'worlds', 'forgetworld', 'status'] // CORE in static-configs/bot.js
  const internal = ['eval', 'chat'] // off by default / same as say text=
  for (const c of [...Object.keys(tasks), ...Object.keys(instant)]) {
    if (!internal.includes(c) && !help[c]) problems.push(`command ${c} has no help in any settings.js`)
  }
  for (const c of Object.keys(help)) if (!tasks[c] && !instant[c] && !core.includes(c)) problems.push(`help for a command that does not exist: ${c}`)
  console.log(`${optimization.names().length} tasks, ${Object.keys(tasks).length + Object.keys(instant).length} commands`)
}
console.log(problems.length ? problems.join('\n') : 'all good')
process.exitCode = problems.length ? 1 : 0
