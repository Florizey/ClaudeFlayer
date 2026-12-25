'use strict'
// Send one command to the bot:  node static-configs/ctl.js <command> key=value key=value ...
// Example: node static-configs/ctl.js goto x=10 y=64 z=-5     node static-configs/ctl.js chat "text=hello"
const http = require('http')
const config = require('../metadata/metadata.json')

const [cmd, ...rest] = process.argv.slice(2)
if (!cmd) { console.log('usage: node static-configs/ctl.js <command> key=value ...'); process.exit(1) }
const args = {}
let wait
for (const a of rest) {
  const i = a.indexOf('=')
  if (i < 0) continue
  const k = a.slice(0, i); const raw = a.slice(i + 1)
  // key=@file.json reads JSON from a file; key=[..] or key={..} is parsed as JSON
  const v = raw.startsWith('@') ? JSON.parse(require('fs').readFileSync(raw.slice(1), 'utf8'))
    : /^[[{]/.test(raw) ? JSON.parse(raw)
      : raw !== '' && !isNaN(raw) ? Number(raw) : raw === 'true' ? true : raw === 'false' ? false : raw
  if (k === 'wait') wait = v; else args[k] = v
}
const body = JSON.stringify({ cmd, args, wait })
const req = http.request({ host: config.control.host, port: Number(process.env.CLAUDEFLAYER_PORT) || config.control.port, path: '/cmd', method: 'POST', headers: { 'Content-Type': 'application/json' } }, res => {
  let out = ''
  res.on('data', c => { out += c })
  res.on('end', () => { console.log(out); process.exitCode = res.statusCode === 200 ? 0 : 1 })
})
req.on('error', e => { console.log('bot not reachable: ' + e.message); process.exitCode = 1 })
req.end(body)
