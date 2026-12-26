'use strict'
// Minimal RCON client for the local training server (no dependencies).
//   const rcon = await require('./rcon').connect()   rcon.cmd('time set day') -> reply text   rcon.close()
//   CLI: node rcon.js "<command>" ["<command>" ...]
const net = require('net')
const fs = require('fs')
const path = require('path')

function props () {
  const p = {}
  for (const l of fs.readFileSync(path.join(__dirname, process.env.TRAIN_SERVER || 'server', 'server.properties'), 'utf8').split('\n')) {
    const i = l.indexOf('='); if (i > 0) p[l.slice(0, i)] = l.slice(i + 1)
  }
  return p
}

function connect () {
  const p = props()
  return new Promise((resolve, reject) => {
    const sock = net.connect(Number(p['rcon.port']), '127.0.0.1')
    let buf = Buffer.alloc(0); let id = 10; const pending = new Map(); let chain = Promise.resolve()
    const packet = (rid, type, body) => {
      const b = Buffer.from(body, 'utf8'); const out = Buffer.alloc(14 + b.length)
      out.writeInt32LE(10 + b.length, 0); out.writeInt32LE(rid, 4); out.writeInt32LE(type, 8); b.copy(out, 12)
      return out
    }
    sock.on('data', d => {
      buf = Buffer.concat([buf, d])
      while (buf.length >= 4) {
        const len = buf.readInt32LE(0); if (buf.length < 4 + len) break
        const rid = buf.readInt32LE(4); const body = buf.slice(12, 4 + len - 2).toString('utf8')
        buf = buf.slice(4 + len)
        const h = pending.get(rid); if (h) h(body)
      }
    })
    sock.on('error', reject)
    pending.set(1, body => {
      pending.delete(1)
      const api = {
        // one packet in flight at a time: the vanilla server parses only one packet per socket read, so pipelined
        // packets get lost. A reply over 4000 characters may come in several packets: collect until 150 ms of quiet.
        cmd: text => (chain = chain.then(() => new Promise(res => {
          const a = ++id; let out = ''; let quiet = null
          const done = v => { clearTimeout(quiet); clearTimeout(limit); pending.delete(a); res(v) }
          const limit = setTimeout(() => done('rcon timeout: ' + text), 20000)
          pending.set(a, s => { out += s; clearTimeout(quiet); if (s.length < 4000) done(out); else quiet = setTimeout(() => done(out), 150) })
          sock.write(packet(a, 2, text))
        }))),
        close: () => sock.end()
      }
      resolve(api)
    })
    sock.on('connect', () => sock.write(packet(1, 3, p['rcon.password'])))
  })
}
module.exports = { connect }

if (require.main === module) {
  connect().then(async r => { for (const c of process.argv.slice(2)) console.log(await r.cmd(c)); r.close() })
    .catch(e => { console.error('rcon: ' + e.message); process.exitCode = 1 })
}
