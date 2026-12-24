'use strict'
// Blocks until the bot has something for Claude (an order, death, disconnect, finished task), prints it, exits.
// Orders arrive from filter.js tagged with the optimization/ playbooks that match them; each playbook's brief
// ("situation → what to do") is printed under the order, so Claude can start working right away.
// Usage: node static-configs/wait.js [timeoutSeconds]
const http = require('http')
const config = require('../metadata/metadata.json')

function withPlaybooks (text) {
  const names = new Set()
  for (const m of text.matchAll(/\[playbooks: ([^\]]+)\]/g)) for (const n of m[1].split(',')) names.add(n.trim())
  if (!names.size) return text
  const optimization = require('../optimization')
  const lines = []
  for (const n of names) {
    try {
      const b = optimization.get(n)
      lines.push(`-- optimization/${n}.js: ${b.about}`, ...(b.brief || []).map(l => `   ${l}`))
    } catch (e) { lines.push(`-- ${e.message}`) }
  }
  return `${text}\n${lines.join('\n')}`
}

const timeout = Number(process.argv[2] || 1500)
http.get({ host: config.control.host, port: config.control.port, path: `/wait?timeout=${timeout}` }, res => {
  let out = ''
  res.on('data', c => { out += c })
  res.on('end', () => console.log(withPlaybooks(out)))
}).on('error', e => { console.log('bot not reachable: ' + e.message); process.exitCode = 1 })
