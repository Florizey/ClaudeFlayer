'use strict'
// Listens. Blocks until the bot has something for the agent (an order or question with its ID, a problem, death, disconnect), prints it, exits.
// Orders come tagged with the tasks they are about; the commands of those tasks (src/bot/commands.js) and the state of
// the bot are printed under the order, so the agent can plan right away.
// Usage: node src/api/listener_api.js [timeoutSeconds]        CLAUDEFLAYER_BOT=<name>: a bot with a profile of its own
const http = require('http')
const commands = require('../bot/commands')
const { control } = require('../bot/memory').loadConfig()

function withPlaybooks (text) {
  const names = new Set()
  for (const m of text.matchAll(/\[playbooks: ([^\]]+)\]/g)) for (const n of m[1].split(',')) names.add(n.trim())
  if (!names.size) return text
  names.add('orders') // plan, say, answer: always needed
  const lines = []
  for (const n of names) {
    try {
      lines.push('', commands.get(n).guide)
    } catch (e) { lines.push('', e.message) }
  }
  return `${text}\n${lines.join('\n')}`
}

const timeout = Number(process.argv[2] || 1500)
http.get({ host: control.host, port: control.port, path: `/wait?timeout=${timeout}` }, res => {
  let out = ''
  res.on('data', c => { out += c })
  res.on('end', () => console.log(withPlaybooks(out)))
}).on('error', e => { console.log('bot not reachable: ' + e.message); process.exitCode = 1 })
