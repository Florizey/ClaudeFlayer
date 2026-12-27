'use strict'
// The local API inside the bot (127.0.0.1 only), and the event log behind it.
//   GET  /wait   listener_api.js: answers as soon as something needs the agent, with the state of the bot at that moment
//   POST /cmd    sender_api.js: { cmd, args, wait } → the result as text; status 400 = it failed
const fs = require('fs')
const http = require('http')

// in: the file of the event log, state: () => what the agent should know with every event → out: { log, events, clearLog, listen }
module.exports = function createApi (logFile, state = () => '') {
  // ---------------------------------------------------------------- events (what wakes the agent)
  const pending = []
  const waiters = []
  const recent = []
  const fmt = e => `${e.t} [${e.type}] ${e.text}`
  const logStream = fs.createWriteStream(logFile, { flags: 'a' }) // one stream keeps lines in order
  function log (type, text, wake = false) {
    const e = { t: new Date().toTimeString().slice(0, 8), type, text }
    recent.push(e); if (recent.length > 300) recent.shift()
    logStream.write(`${new Date().toISOString().slice(0, 10)} ${fmt(e)}\n`)
    console.log(fmt(e))
    if (wake) { pending.push(e); flushWaiters() }
  }
  // orders and problems need the state of the bot: it saves the agent a look
  const take = () => {
    const list = pending.splice(0)
    const now = list.some(e => /^(instruction|problem|answer|question)$/.test(e.type)) ? state() : ''
    return list.map(fmt).join('\n') + (now ? `\n\n# state of the bot\n${now}` : '')
  }
  function flushWaiters () {
    if (!pending.length || !waiters.length) return
    const text = take()
    for (const w of waiters.splice(0)) { clearTimeout(w.timer); w.res.end(text) }
  }

  // ---------------------------------------------------------------- requests
  // onCommand: async ({ cmd, args, wait }) → text
  function listen ({ host, port, onCommand, onListening }) {
    const api = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://localhost')
      res.setHeader('Content-Type', 'text/plain; charset=utf-8')
      if (req.method === 'GET' && url.pathname === '/wait') {
        if (pending.length) return res.end(take())
        const w = { res, timer: setTimeout(() => { const i = waiters.indexOf(w); if (i >= 0) waiters.splice(i, 1); res.end('timeout: no new events') }, Number(url.searchParams.get('timeout') || 1500) * 1000) }
        waiters.push(w)
        res.on('close', () => { clearTimeout(w.timer); const i = waiters.indexOf(w); if (i >= 0) waiters.splice(i, 1) })
        return
      }
      if (req.method === 'POST' && url.pathname === '/cmd') {
        let body = ''
        req.on('data', c => { body += c })
        req.on('end', async () => {
          try { res.end(String(await onCommand(JSON.parse(body || '{}')))) } catch (e) { res.statusCode = 400; res.end('error: ' + e.message) }
        })
        return
      }
      res.statusCode = 404; res.end('use POST /cmd or GET /wait')
    })
    api.requestTimeout = 0
    api.on('error', e => { console.error(`control API: ${e.message} (is another bot already running?)`); process.exit(1) })
    api.listen(port, host, onListening)
  }

  return {
    log,
    listen,
    events: n => recent.slice(-n).map(fmt).join('\n') || 'no events',
    clearLog: () => { fs.truncateSync(logFile); recent.length = 0 }
  }
}
