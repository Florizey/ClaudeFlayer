'use strict'
// Blocks until the bot has something for Claude (an instruction, death, disconnect, finished task), prints it, exits.
// Usage: node wait.js [timeoutSeconds]
const http = require('http')
const config = require('./config.json')
const timeout = Number(process.argv[2] || 1500)
http.get({ host: config.control.host, port: config.control.port, path: `/wait?timeout=${timeout}` }, res => {
  let out = ''
  res.on('data', c => { out += c })
  res.on('end', () => console.log(out))
}).on('error', e => { console.log('bot not reachable: ' + e.message); process.exitCode = 1 })
