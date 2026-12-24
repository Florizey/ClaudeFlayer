'use strict'
// Checks the project without joining a server: syntax of every .js file, every task folder loads, and every
// command is described in its folder's guide.md. Usage: node dependencies/check.js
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
  for (const n of optimization.names()) if (!optimization.get(n).guide) problems.push(`optimization/${n}: no guide.md`)
  const guides = optimization.names().map(n => optimization.get(n).guide).join('\n')
  const internal = ['eval', 'chat'] // off by default / same as say text=
  for (const c of [...Object.keys(tasks), ...Object.keys(instant)]) {
    if (!internal.includes(c) && !new RegExp('`' + c + '\\b').test(guides)) problems.push(`command ${c} is not in any guide.md`)
  }
  console.log(`${optimization.names().length} tasks, ${Object.keys(tasks).length + Object.keys(instant).length} commands`)
}
console.log(problems.length ? problems.join('\n') : 'all good')
process.exitCode = problems.length ? 1 : 0
