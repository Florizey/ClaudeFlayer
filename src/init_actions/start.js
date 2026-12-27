'use strict'
// Used by start.sh and start.cmd: installs missing libraries, asks for ip, port and name, starts the bot and reports success or failure.
const fs = require('fs')
const path = require('path')
const http = require('http')
const { spawn, spawnSync } = require('child_process')
const { loadConfig, cacheDir } = require('../bot/memory')

const args = process.argv.slice(2)
const [ip, port, name] = args.filter(a => !a.startsWith('--'))
const WAIT_MS = 40000 // to join the server
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const leave = (code, text) => { console.log(text); process.exit(code) }
const fail = why => leave(1, `🔴 **Failed**\n\n${why}\n\nShall I try one more time?`)

// → the answer of a bot that already runs with this profile, or null
const send = ({ host, port }, cmd) => new Promise(resolve => {
  const req = http.request({ host, port, path: '/cmd', method: 'POST', timeout: 3000 }, res => {
    let out = ''; res.on('data', c => { out += c }); res.on('end', () => resolve(out))
  })
  req.on('timeout', () => req.destroy()); req.on('error', () => resolve(null))
  req.end(JSON.stringify({ cmd }))
})

// the bot's output → why it could not join, in one sentence, or null
function reasonIn (log) {
  const at = `${ip}:${port}`
  const line = tag => (new RegExp(`\\[(?:${tag})\\] (.*)`).exec(log) || [])[1]
  if (line('unsupported')) return `${line('unsupported')}.`
  if (line('kicked')) return `The server at ${at} kicked the bot: ${(/"(?:text|translate|value)":"([^"]+)"/.exec(line('kicked')) || [0, line('kicked')])[1].slice(0, 200)}.`
  if (/ECONNREFUSED/.test(log)) return `The server at ${at} refused the connection, so it is probably not running or the port is wrong.`
  if (/ENOTFOUND|EAI_AGAIN/.test(log)) return `There is no server called "${ip}".`
  if (/ETIMEDOUT|EHOSTUNREACH|ENETUNREACH/.test(log)) return `The server at ${at} did not answer.`
  return line('error|disconnected') ? `The bot could not join ${at}: ${line('error|disconnected').slice(0, 200)}.` : null
}

async function main () {
  const libs = spawnSync(process.execPath, [path.join(__dirname, '..', '..', 'dependencies', 'install.js'), '--if-missing'], { stdio: ['ignore', 2, 2], windowsHide: true })
  if (libs.status !== 0) fail('Installing the libraries failed, see the output above.')
  if (!ip) leave(2, fs.readFileSync(path.join(__dirname, 'init_prompt.txt'), 'utf8').replace(/^#.*\r?\n/gm, '').trim())
  if (!(/^\d{1,5}$/.test(port) && port >= 1 && port <= 65535)) leave(2, 'Server port? (1-65535)')
  if (!/^[A-Za-z0-9_]{3,16}$/.test(name)) leave(2, "Bot's name? (3-16 letters, digits or _)")

  const { control } = loadConfig(name)
  let running = await send(control, 'status')
  if (running !== null && (args.includes('--retry') || running.startsWith('offline'))) {
    await send(control, 'shutdown')
    for (let i = 0; i < 20 && running !== null; i++) { await sleep(250); running = await send(control, 'status') }
  }
  if (running !== null) fail(`Another bot is already running (${running}).`)

  const file = path.join(cacheDir(name), 'start.log') // the output of the bot since its last start
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const out = fs.openSync(file, 'w')
  const bot = spawn(process.execPath, [path.join(__dirname, '..', 'main.js'), ip, port, name], { detached: true, windowsHide: true, stdio: ['ignore', out, out] })
  let exited = false; bot.on('exit', () => { exited = true }); bot.unref()
  for (const end = Date.now() + WAIT_MS; Date.now() < end; await sleep(200)) {
    const log = fs.readFileSync(file, 'utf8')
    if (/\[spawn\] joined/.test(log)) leave(0, `🟢 **Success**\n\n${name} joined ${ip}:${port}\n\nUse \`@claude <order>\` in game chat to give orders, \`@cancel\` to drop the current order, and \`!stop\` to stop the bot.`)
    const why = reasonIn(log) || (exited && `The bot process ended: ${log.trim().split('\n').pop() || 'no output'}.`)
    if (why) { if (!exited) bot.kill(); fail(why) }
  }
  bot.kill(); fail(`The server at ${ip}:${port} accepted the connection but did not let the bot in within ${WAIT_MS / 1000} seconds.`)
}
main()
