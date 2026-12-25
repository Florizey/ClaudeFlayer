'use strict'
// Starts bot.js as its own background process, waits until it joined the server and prints the message for the user.
// Run it through start.sh or start.cmd, which make sure Node.js is there. The same on every operating system.
const fs = require('fs')
const path = require('path')
const http = require('http')
const { spawn, spawnSync } = require('child_process')
const { control } = require('../metadata/metadata.json')

const args = process.argv.slice(2)
const [ip, port, name] = args.filter(a => !a.startsWith('--'))
const retry = args.includes('--retry')
const LOG = path.join(__dirname, '..', 'cache', 'start.log') // output of the bot process since its last start
const WAIT_MS = 40000
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

// → the bot's answer, or null when no bot runs
const send = cmd => new Promise(resolve => {
  const req = http.request({ host: control.host, port: control.port, path: '/cmd', method: 'POST', timeout: 3000 }, res => {
    let out = ''
    res.on('data', c => { out += c })
    res.on('end', () => resolve(out))
  })
  req.on('timeout', () => req.destroy())
  req.on('error', () => resolve(null))
  req.end(JSON.stringify({ cmd }))
})
function fail (reason) {
  console.log(`🔴 **Failed**\n\n${reason}\n\nShall I try one more time?`)
  process.exit(1)
}
// in: the bot's output → out: why it failed, in one sentence, or null
function reasonIn (log) {
  const at = `${ip}:${port}`
  const version = /\[unsupported\] (.*)/.exec(log)
  if (version) return `${version[1]}.`
  const kicked = /\[kicked\] (.*)/.exec(log)
  if (kicked) return `The server at ${at} kicked the bot: ${(kicked[1].match(/"(?:text|translate|value)":"([^"]+)"/) || [0, kicked[1]])[1].slice(0, 200)}.`
  if (/ECONNREFUSED/.test(log)) return `The server at ${at} refused the connection, so it is probably not running or the port is wrong.`
  if (/ENOTFOUND|EAI_AGAIN/.test(log)) return `There is no server called "${ip}".`
  if (/ETIMEDOUT|EHOSTUNREACH|ENETUNREACH/.test(log)) return `The server at ${at} did not answer.`
  const other = /\[(?:error|disconnected)\] (.*)/.exec(log)
  return other && `The bot could not join ${at}: ${other[1].slice(0, 200)}.`
}

function askAgain (question) { console.log(question); process.exit(2) }

async function main () {
  if (!(/^\d{1,5}$/.test(port) && port >= 1 && port <= 65535)) askAgain('Server port? (1-65535)')
  if (!/^[A-Za-z0-9_]{3,16}$/.test(name)) askAgain("Bot's name? (3-16 letters, digits or _)")
  const libs = spawnSync(process.execPath, [path.join(__dirname, '..', 'dependencies', 'install.js'), '--if-missing'], { stdio: ['ignore', 2, 2], windowsHide: true })
  if (libs.status !== 0) fail('Installing the npm libraries failed, see the output above.')

  let running = await send('status')
  if (running !== null && (retry || running.startsWith('offline'))) {
    await send('shutdown')
    for (let i = 0; i < 20 && running !== null; i++) { await sleep(250); running = await send('status') }
  }
  if (running !== null) fail(`Another bot is already running (${running}).`)

  fs.mkdirSync(path.dirname(LOG), { recursive: true })
  const out = fs.openSync(LOG, 'w')
  const bot = spawn(process.execPath, [path.join(__dirname, 'bot.js'), ip, port, name], { detached: true, windowsHide: true, stdio: ['ignore', out, out] })
  let exited = false
  bot.on('exit', () => { exited = true })
  bot.unref()
  for (const end = Date.now() + WAIT_MS; Date.now() < end;) {
    await sleep(200)
    const log = fs.readFileSync(LOG, 'utf8')
    if (/\[spawn\] joined/.test(log)) {
      console.log(`🟢 **Success**\n\n${name} joined ${ip}:${port}\n\nUse \`@claude <order>\` in game chat to give orders, \`@cancel\` to drop the current order, and \`!stop\` to stop the bot.`)
      process.exit(0)
    }
    const reason = reasonIn(log) || (exited && `The bot process ended: ${log.trim().split('\n').pop() || 'no output'}.`)
    if (reason) { if (!exited) bot.kill(); fail(reason) }
  }
  bot.kill()
  fail(`The server at ${ip}:${port} accepted the connection but did not let the bot in within ${WAIT_MS / 1000} seconds.`)
}
main()
