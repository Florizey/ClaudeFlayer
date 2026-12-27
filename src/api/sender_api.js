'use strict'
// Sends. Run by the agent: one command (JSON) to the bot. Loaded by the bot: its messages to the game chat.
//   node src/api/sender_api.js <command> key=value key=value ...
//   node src/api/sender_api.js plan id=4 'steps=[{"cmd":"bring","args":{"block":"wood","count":3}},{"cmd":"come"}]'
//   node src/api/sender_api.js say id=4 msg=cant
// CLAUDEFLAYER_BOT=<name>: a bot with a profile of its own. All commands: `playbooks`, then `playbook name=<task>`.
const fs = require('fs')
const http = require('http')

// ================================================================ to the game chat: short, rate-limited, no repeats
function createChat (ctx) {
  const chatQueue = []
  let lastSaid = { text: '', t: 0 }
  // again: also when it said the same a moment ago (Done, Done)
  function say (text, again = false) {
    text = String(text).replace(/\s+/g, ' ').trim().slice(0, 250)
    if (!text || (!again && text === lastSaid.text && Date.now() - lastSaid.t < 5000)) return
    lastSaid = { text, t: Date.now() }
    chatQueue.push(text)
  }
  function pumpChat () {
    if (!ctx.spawned() || !chatQueue.length) return
    const text = chatQueue.shift()
    ctx.log('said', text); ctx.bot.chat(text)
  }
  function template (key, vars = {}) {
    let t = ctx.config.messages[key]
    if (Array.isArray(t)) t = t[Math.floor(Math.random() * t.length)] // several wordings
    if (t === undefined) return null
    return t.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '')
  }
  return { say, pumpChat, template }
}

// ================================================================ to the bot
function sendCommand ([cmd, ...rest]) {
  if (!cmd) { console.log('usage: node src/api/sender_api.js <command> key=value ...'); process.exit(1) }
  const { control } = require('../bot/memory').loadConfig()
  const args = {}
  let wait
  for (const a of rest) {
    const i = a.indexOf('=')
    if (i < 0) continue
    const k = a.slice(0, i); const raw = a.slice(i + 1)
    // key=@file.json reads JSON from a file; key=[..] or key={..} is parsed as JSON
    const v = raw.startsWith('@') ? JSON.parse(fs.readFileSync(raw.slice(1), 'utf8'))
      : /^[[{]/.test(raw) ? JSON.parse(raw)
        : raw !== '' && !isNaN(raw) ? Number(raw) : raw === 'true' ? true : raw === 'false' ? false : raw
    if (k === 'wait') wait = v; else args[k] = v
  }
  const body = JSON.stringify({ cmd, args, wait })
  const req = http.request({ host: control.host, port: control.port, path: '/cmd', method: 'POST', headers: { 'Content-Type': 'application/json' } }, res => {
    let out = ''
    res.on('data', c => { out += c })
    res.on('end', () => { console.log(out); process.exitCode = res.statusCode === 200 ? 0 : 1 })
  })
  req.on('error', e => { console.log('bot not reachable: ' + e.message); process.exitCode = 1 })
  req.end(body)
}
if (require.main === module) sendCommand(process.argv.slice(2))

module.exports = { createChat }
