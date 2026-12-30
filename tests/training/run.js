'use strict'
// Runs orders on the training server with pairs of real bots: one works, the other is the player and gives the orders in the
// chat; after each order they swap. The result is read from the world by console. One line per order in results/<label>.jsonl.
//   node tests/training/run.js <label> [--set=train|score] [--kinds=wood,come] [--levels=1,2] [--size=20 | --each=5] [--seed=] [--runs=1] [--pairs=auto] [--root=<copy of the project>]
// The orders are fixed (see makeSet); --seed=7 makes up others. The bots run a copy of the code made at the start: src/ can be changed meanwhile.
const fs = require('fs')
const path = require('path')
const os = require('os')
const http = require('http')
const { spawn, execFileSync } = require('child_process')
const server = require('./server')
const { KINDS, makeSet, rng, fromTask } = require('./scenes')
const turn = require('./turn')
const causes = require('./causes')

const ROOT = path.join(__dirname, '..', '..')
const RESULTS = path.join(__dirname, 'results')
const PORTS = Number(process.env.TRAIN_PORTS) || 3700
const LIMITS = { freeMB: 1536, mspt: 40, busy: 0.8, pairs: 20, sec: 150 } // 1 GB stays free also when the bots grow; under 50 ms per tick = 20 TPS
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
// how much of the processor was in use since the last call, 0 to 1: bots that wait for it would look slower than they are
let cpuWas = null
function busyCpu () { const t = os.cpus().reduce((a, c) => { const all = Object.values(c.times).reduce((x, y) => x + y, 0); return { all: a.all + all, idle: a.idle + c.times.idle } }, { all: 0, idle: 0 }); const w = cpuWas; cpuWas = t; return w && t.all > w.all ? 1 - (t.idle - w.idle) / (t.all - w.all) : 0 }
const freeMB = () => { try { return Number(/MemAvailable:\s+(\d+)/.exec(fs.readFileSync('/proc/meminfo', 'utf8'))[1]) / 1024 } catch { return os.freemem() / 1048576 } }
const messages = root => JSON.parse(fs.readFileSync(path.join(root, 'src', 'config', 'metadata.json'), 'utf8')).messages

// the code of this folder (from: another one) as it is now, in a folder of its own; returns it
const COPIES = path.join(__dirname, 'candidate')
function copyCode (name, from = ROOT) {
  const dir = path.join(COPIES, name); fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true })
  fs.cpSync(path.join(from, 'src'), path.join(dir, 'src'), { recursive: true, filter: f => path.relative(from, f) !== path.join('src', 'cache') })
  fs.symlinkSync(fs.realpathSync(path.join(ROOT, 'node_modules')), path.join(dir, 'node_modules'), 'junction')
  return dir
}

// which code that is: the last commit, with + when something was changed since
const version = () => { try { const git = (...a) => execFileSync('git', a, { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); return git('rev-parse', '--short', 'HEAD') + (git('status', '--porcelain', 'src') ? '+' : '') } catch { return '' } }

// ================================================================ a bot process
class Bot {
  constructor (name, port, owner, root, dir) { Object.assign(this, { name, port, owner, root, dir, file: path.join(dir, `${name}.log`) }) }
  async start () {
    this.over = false
    const out = fs.openSync(this.file, 'w')
    const env = { ...process.env, CLAUDEFLAYER_PORT: String(this.port), CLAUDEFLAYER_CACHE: path.join(this.dir, 'cache'), CLAUDEFLAYER_OWNERS: this.owner, TRAIN_TRACE: this.dir, NODE_OPTIONS: `${process.env.NODE_OPTIONS || ''} --require ${JSON.stringify(path.join(__dirname, 'record.js'))}`.trim() }
    this.proc = spawn(process.execPath, [path.join(this.root, 'src', 'main.js'), '127.0.0.1', String(server.PORT), this.name], { cwd: this.root, env, stdio: ['ignore', out, out] })
    for (let i = 0; i < 150; i++) { await sleep(200); if (/\[spawn\] joined/.test(this.log())) return }
    throw new Error(`${this.name} did not join`)
  }
  log (from = 0) { if (this.over) return ''; const fd = fs.openSync(this.file, 'r'); try { const size = fs.fstatSync(fd).size; const b = Buffer.alloc(Math.max(0, size - from)); fs.readSync(fd, b, 0, b.length, from); return b.toString('utf8') } finally { fs.closeSync(fd) } }
  size () { if (this.over) return 0; return fs.statSync(this.file).size }
  cmd (cmd, args = {}, wait = 30) {
    if (this.over) return Promise.resolve('error: this bot is gone') // its port belongs to a bot of the next run by now
    return new Promise(resolve => {
      const req = http.request({ host: '127.0.0.1', port: this.port, path: '/cmd', method: 'POST' }, res => { let o = ''; res.on('data', c => { o += c }); res.on('end', () => resolve(o)) })
      req.on('error', e => resolve(`error: ${e.message}`)); req.end(JSON.stringify({ cmd, args, wait }))
    })
  }
  // After a crash of the server its open orders are given up, but their code still runs: from here on it reaches nobody. Without this they
  // ended minutes later, sent `stop` to the bot of a later run at the same port and broke off its order
  stop () { this.over = true; try { this.proc.kill() } catch {} }
}

// ================================================================ a scene: everything goes through the console, like an admin would
class Scene {
  constructor (con, player, worker, order, r) { Object.assign(this, { con, player_: player, worker, order, r, P: player.name, W: worker.name, tag: `t${worker.name}`, sleep, yard: null }) }
  rc (text) { if (this.worker.over) return Promise.reject(new Error('the run is over')); return this.con.cmd(text.trim()) }
  async passed (text) { return /passed/i.test(await this.rc(text)) }
  async until (f, ms) { for (const end = Date.now() + ms; Date.now() < end; await sleep(400)) if (await f()) return true; return false }
  async pos (who) { const m = /\[(-?[\d.]+)d, (-?[\d.]+)d, (-?[\d.]+)d\]/.exec(await this.rc(`data get entity ${who} Pos`)); return m ? m.slice(1).map(Number) : [1e6, 0, 1e6] }
  async count (who, item) { const m = /Found (\d+) matching/.exec(await this.rc(`clear ${who} ${item[0] === '#' ? item : `minecraft:${item}`} 0`)); return m ? Number(m[1]) : 0 }
  async carries (who) { const m = /Found (\d+) matching/.exec(await this.rc(`clear ${who} * 0`)); return m ? Number(m[1]) : 0 }
  async score (who, what) { const m = /has (-?\d+)/.exec(await this.rc(`scoreboard players get ${who} ${what}`)); return m ? Number(m[1]) : 0 }
  player (cmd, args) { return this.player_.cmd(cmd, args) }
  chat (text) { return this.player_.cmd('say', { text }) }

  // ---- the place
  // the ground at x z, leaves ignored. The land is loaded by the two bots standing there: `forceload` can freeze the server for good
  async surface (x, z) {
    for (let i = 0; i < 100 && !await this.passed(`execute if loaded ${x} 0 ${z}`); i++) await sleep(150)
    for (let i = 0; i < 20; i++, await sleep(200)) {
      await this.rc(`execute positioned ${x} 0 ${z} positioned over motion_blocking_no_leaves run summon marker ~ ~ ~ {Tags:["${this.tag}p"]}`)
      const p = await this.pos(`@e[tag=${this.tag}p,limit=1]`); await this.rc(`kill @e[tag=${this.tag}p]`)
      if (p[0] < 1e6) return [x, Math.round(p[1]), z]
    }
    throw new Error(`no ground at ${x} ${z}`)
  }
  // a place of its own for every order, made ready by `server.js prepare`. The same seed → the same place; no two pairs share one
  async choose (slot) { const all = server.spots(); const [x, y, z] = all[slot % all.length]; for (const who of [this.P, this.W]) await this.put(who, [x, y, z]); this.o = await this.surface(x, z) }
  at (dx, dy, dz) { return [this.o[0] + dx, this.o[1] + dy, this.o[2] + dz] }
  ground (dx, dz) { return this.yard ? this.at(dx, 0, dz) : this.surface(this.o[0] + dx, this.o[2] + dz) }
  async put (who, p) { await this.rc(`tp ${who} ${p[0] + 0.5} ${p[1]} ${p[2] + 0.5}`) }
  async both () { await this.put(this.P, this.o); await this.put(this.W, await this.ground(3, 1)) }
  async wild () { await this.both() }
  // changes the world; waits when the place is still loading, and tells when it did not work
  async sure (text) {
    for (let i = 0; i < 60; i++) { const t = await this.rc(text); if (!/not loaded/i.test(t)) { if (/too many|incorrect|unknown|invalid/i.test(t)) throw new Error(`${text}: ${t.slice(0, 120)}`); return t } await sleep(200) }
    throw new Error(`never loaded: ${text}`)
  }
  fill (a, b, block, more = '') { return this.sure(`fill ${a.join(' ')} ${b.join(' ')} ${block} ${more}`) }
  // a flat yard, 33 x 33, solid below, nothing above
  async arena () {
    for (const [x, z] of [[-20, -42], [20, -42], [-20, 42], [20, 42]]) await this.surface(this.o[0] + x, this.o[2] + z)
    this.yard = 16
    // what appears right beside a player counts as built by them and is protected: they float high above meanwhile
    for (const who of [this.P, this.W]) { await this.rc(`effect give ${who} slow_falling 6 0 true`); await this.put(who, this.at(0, 25, 0)) }
    await sleep(400)
    for (const y of [0, 14]) await this.fill(this.at(-16, y, -16), this.at(16, y + 13, 16), 'air')
    await this.fill(this.at(-16, -12, -16), this.at(16, -2, 16), 'stone'); await this.fill(this.at(-16, -1, -16), this.at(16, -1, 16), 'grass_block')
    await sleep(300)
    await this.rc(`execute positioned ${this.o.join(' ')} run kill @e[type=item,distance=..70]`) // flowers and the like that came off
    await this.both()
  }
  async trees (n, around = this.o) {
    let ok = 0; const people = [await this.pos(this.P), await this.pos(this.W)]
    for (let i = 0; i < n; i++) for (let k = 0; k < 6; k++) {
      const [dx, dz] = [this.r.int(7, 13) * (this.r() < 0.5 ? 1 : -1), this.r.int(-12, 12)]
      const p = this.yard ? this.at(dx, 0, dz) : await this.surface(around[0] + dx, around[2] + dz)
      if (people.some(q => Math.hypot(q[0] - p[0] - 0.5, q[2] - p[2] - 0.5) < 2.5)) continue // never around somebody: they suffocate in it
      await this.sure(`setblock ${p[0]} ${p[1] - 1} ${p[2]} dirt`)
      if (/^Placed/.test(await this.rc(`place feature minecraft:${this.r.pick(['oak', 'birch', 'spruce'])} ${p.join(' ')}`))) { ok++; break }
    }
    if (ok < n) throw new Error(`only ${ok} of ${n} trees grew`)
  }
  trunk (dx, dz, height) { return this.fill(this.at(dx, 0, dz), this.at(dx, height - 1, dz), 'jungle_log').then(() => this.fill(this.at(dx - 1, height - 2, dz - 1), this.at(dx + 1, height, dz + 1), 'jungle_leaves', 'keep')) }
  vein (ore, n, depth) { const w = Math.ceil(n / 2); return this.fill(this.at(6, depth - 1, 5), this.at(5 + w, depth, 5), ore) }
  pool (dx, dz) { return this.fill(this.at(dx, -4, dz), this.at(dx + 8, -1, dz + 8), 'water') }
  async pondUnder (who) { const p = (await this.pos(who)).map(Math.floor); await this.fill([p[0] - 2, p[1] - 4, p[2] - 2], [p[0] + 2, p[1] - 1, p[2] + 2], 'water') }
  // across the yard between player and worker; bridge: where it can be crossed, null: nowhere
  // x: where it begins; wide: blocks across; low: its surface lies so far below the ground, between steep banks
  async channel (liquid, bridge, { x = 5, wide = 3, low = 0 } = {}) {
    const end = x + wide - 1; const top = -1 - low
    await this.fill(this.at(x, top - 2, -40), this.at(end, 6, 40), 'air'); await this.fill(this.at(x - 1, top - 3, -40), this.at(end + 1, top - 3, 40), 'stone'); await this.fill(this.at(x, top - 2, -40), this.at(end, top, 40), liquid)
    for (const side of [x - 1, end + 1]) await this.fill(this.at(side, top - 2, -40), this.at(side, -1, 40), low ? 'dirt' : 'stone')
    if (bridge !== null) await this.fill(this.at(x, -1, bridge), this.at(end, -1, bridge + 1), 'stone')
  }
  // a house of a player: must stand unchanged at the end; a copy hangs high above to compare with
  async hut (dx, dz) {
    const [a, b] = [this.at(dx, 0, dz), this.at(dx + 4, 4, dz + 4)]; const ref = [a[0], Math.min(300, a[1] + 100), a[2]]
    await this.fill(a, b, 'oak_planks', 'hollow'); await this.fill(this.at(dx + 2, 0, dz), this.at(dx + 2, 1, dz), 'air'); await this.fill(this.at(dx, 5, dz), this.at(dx + 4, 5, dz), 'oak_log[axis=x]')
    await this.sure(`clone ${a.join(' ')} ${b[0]} ${b[1] + 1} ${b[2]} ${ref.join(' ')}`); this.kept = `${a.join(' ')} ${b[0]} ${b[1] + 1} ${b[2]} ${ref.join(' ')} all`
  }
  // what stands between these two corners has to be the same at the end (a copy hangs high above)
  async keep (from, to) {
    const [a, b] = [this.at(...from), this.at(...to)]; this.up = Math.min(300, a[1] + 100) - a[1]; const ref = [a[0], a[1] + this.up, a[2]]
    await this.sure(`clone ${a.join(' ')} ${b.join(' ')} ${ref.join(' ')}`); this.kept = `${a.join(' ')} ${b.join(' ')} ${ref.join(' ')} all`
  }
  async forgetChest () { await this.rc(`setblock ${this.box.join(' ')} air`); await this.rc(`setblock ${this.box[0]} ${this.box[1] + this.up} ${this.box[2]} air`) } // its content may change
  async broken () { return this.kept && !await this.passed(`execute if blocks ${this.kept}`) }
  // how many of a block stand in the yard; takes them away (the last look at a scene)
  async above (block) { let n = 0; for (const y of [0, 14]) { const m = /filled (\d+)/i.exec(await this.fill(this.at(-16, y, -16), this.at(16, y + 13, 16), 'air', `replace ${block}`)); if (m) n += Number(m[1]) } return n }
  async chest (dx, dz, items = {}, dy = 0) { this.box = this.at(dx, dy, dz); await this.sure(`setblock ${this.box.join(' ')} chest{Items:[${Object.entries(items).map(([id, n], i) => `{Slot:${i}b,id:"minecraft:${id}",count:${n}}`).join(',')}]}`) }
  async inChest (item) { let n = 0; for (const m of (await this.rc(`data get block ${this.box.join(' ')} Items`)).matchAll(/\{[^{}]*\}/g)) if (m[0].includes(`"minecraft:${item}"`)) n += Number(/count: (\d+)/.exec(m[0])[1]); return n }

  // ---- things and creatures
  give (who, item, n = 1) { return this.rc(`give ${who} ${item} ${n}`) }
  wake () { return this.rc(`execute as @e[tag=${this.tag}m] run data merge entity @s {NoAI:0b}`) } // they wait until the order is given
  async mobs (mob, n, away, more = '') {
    for (let i = 0; i < n; i++) {
      const p = away === null ? this.at(9, -2, 1) : await this.ground(this.r.int(Math.ceil(away * 0.6), away) * (this.r() < 0.5 ? 1 : -1), this.r.int(-8, 8))
      await this.rc(`summon ${mob} ${p.join(' ')} {Tags:["${this.tag}","${this.tag}m"],${more}PersistenceRequired:1b}`)
    }
  }
  async dead () { return await this.passed(`execute if entity @e[tag=${this.tag}m]`) ? 'it is still alive' : null }
  async drops (item, n) { for (let i = 0; i < n; i++) { const p = this.at(0, 0, this.r.int(3, 8) * (i % 2 ? 1 : -1)); p[0] += this.r.int(-6, 6); await this.rc(`summon item ${p.join(' ')} {Item:{id:"minecraft:${item}",count:1},PickupDelay:40,Tags:["${this.tag}"]}`) } this.dropped = await this.rc(`execute if entity @e[tag=${this.tag}]`) }
  // theirs: the one the player sits down in
  async boat (dx, dz, kind = 'oak_boat', theirs = true) { await this.rc(`summon ${kind} ${this.at(dx, 0, dz).join(' ')} {Tags:["${this.tag}"${theirs ? `,"${this.tag}b"` : ''}]}`) }
  sits (who) { return this.passed(`execute as ${who} on vehicle if entity @s`) }
  ride (on) { return this.rc(on ? `ride ${this.P} mount @e[tag=${this.tag}b,limit=1]` : `ride ${this.P} dismount`) }
  riding (who) { return this.passed(`execute as ${who} on vehicle if entity @s[tag=${this.tag}b]`) }
  async kill (who) { await this.rc(`effect clear ${who}`); await this.rc(`kill ${who}`) }
  async clean () {
    for (const w of [this.P, this.W]) { await this.rc(`ride ${w} dismount`); await this.rc(`clear ${w}`); await this.rc(`effect clear ${w}`); await this.rc(`effect give ${w} instant_health 1 10 true`); await this.rc(`effect give ${w} saturation 1 10 true`) }
    await this.rc(`kill @e[tag=${this.tag}]`); await this.rc(`gamemode survival ${this.P}`)
    await this.rc(`effect give ${this.P} resistance infinite 4 true`) // the player survives; that it was hit is still counted
    await this.rc(`effect give ${this.P} weakness infinite 200 true`) // and takes no kill from the worker
    if (this.o) { await this.rc(`kill @e[type=item,x=${this.o[0]},y=${this.o[1]},z=${this.o[2]},distance=..70]`) }
  }
}

// ================================================================ one order, from the first word to the look at the world
async function runOrder (con, pair, order, slot, dir) {
  const kind = order.task ? fromTask(order.task) : KINDS[order.kind]
  const r = rng(order.seed); const k = kind.make(r, order.seed); const [player, worker] = pair
  const s = new Scene(con, player, worker, order, r); s.text = k.say[0] || ''; s.ids = []
  const rec = { id: order.id, kind: order.kind, seed: order.seed, slot, level: kind.level, order: k.say.join(' + '), ok: false, why: '', sec: 0, deaths: 0, hurt: 0, broken: 0, stuck: 0, repairs: 0, agent: 0, left: 0, by: worker.name, player: player.name, from: Date.now(), logFrom: worker.size() }
  const limit = (kind.sec || LIMITS.sec) * 1000
  try {
    await player.cmd('stop'); await worker.cmd('stop'); await player.cmd('idle', { on: false }); await worker.cmd('idle', { on: true }); await s.clean(); await s.choose(slot); await s.rc(`spawnpoint ${s.W} ${s.o.join(' ')}`); await k.setup(s)
    if (await s.broken()) throw new Error('the scene itself changed the build before the order') // a tree that grew into it: not the bot
    await sleep(2500) // the chunks reach the bots
    const before = { deaths: await s.score(s.W, 'tdeath'), hurt: await s.score(s.P, 'thurt') + await s.score(s.P, 'tres'), had: await s.carries(s.W) }
    let from = worker.size(); const start = Date.now(); let busy = true
    const M = messages(worker.root); const seen = { log: '', answered: 0, planned: 0, gave: 0 }
    const during = k.during ? (async () => { while (k.say.length && !seen.log.includes('[order]')) await sleep(200); await k.during(s) })() : Promise.resolve()
    // the player: answers what it is asked, hands over the tool it is asked for; the agent: sends the plan the scene names
    const person = (async () => {
      while (busy && !worker.over) {
        await sleep(250); const text = worker.log(from); from += Buffer.byteLength(text); seen.log += text
        for (const m of text.matchAll(/\[order\] #(\d+) \S+: /g)) s.ids.push(Number(m[1]))
        for (const m of text.matchAll(/\[confirm\] asked \S+: (.*)/g)) setTimeout(() => player.cmd('say', { text: (k.answer || {})[m[1]] || (m[1] === 'protected' ? 'no' : 'yes') }), 900)
        if (k.tool) for (const m of text.matchAll(/\[said\] I need a (better )?(\w+) for this/g)) setTimeout(() => s.give(s.W, `${m[1] ? 'iron' : 'stone'}_${m[2]}`), 900)
        if (k.blocks && /\[said\] I need \d+ dirt/.test(text)) await s.give(s.W, 'dirt', 16)
        if (text.includes(`[said] ${M.askFood}`)) await s.give(s.W, 'bread', 3)
        // a person walks over to what was thrown to them; not to what comes out of a block the bot digs
        if (!k.open && !k.check.stays && Date.now() - seen.gave > 2500 && await s.passed(`execute at ${s.P} if entity @a[name=${s.W},distance=..6] as @e[type=item,distance=1..4.5] if data entity @s Thrower`)) { seen.gave = Date.now(); player.cmd('collect', { radius: 5 }, 8) }
        for (const m of text.matchAll(/\[(instruction|problem|answer)\] #(\d+)/g)) {
          rec.agent++
          const plan = m[1] === 'instruction' && k.plan
          await worker.cmd(plan ? 'plan' : 'say', plan ? { id: Number(m[2]), steps: k.plan } : { id: Number(m[2]), msg: 'cant' })
        }
      }
    })()
    for (const text of k.say) { await s.chat(`@claude ${text}`); await sleep(1250) }
    const finished = () => [...seen.log.matchAll(/\[order\] #(\d+) (done|failed|cancelled|declined|partial)(.*)/g)]
    if (k.open) await during
    else for (; Date.now() - start < limit && finished().length < k.say.length; await sleep(250));
    rec.sec = Math.round((Date.now() - start) / 100) / 10
    await Promise.race([during, sleep(15000)])
    const states = finished()
    let why = ''
    if (!k.open && states.length < k.say.length) why = `not finished in ${limit / 1000} s`
    const bad = states.find((m, i) => ![].concat(k.ends || 'done').includes(m[2]) && k.cancels !== i)
    if (!why && bad) why = `${bad[2]}${bad[3]}`.slice(0, 150)
    await sleep(800) // the last item is still being picked up
    s.ended = states.map(m => m[2]).pop()
    s.log = seen.log // what the bot said and did
    let world = await k.check(s)
    if (world && order.kind === 'collect') world += `, the bot kept ${await s.count(s.W, 'carrot')}, on the ground: ${await s.rc(`execute positioned ${s.o.join(' ')} if entity @e[type=item,distance=..40]`)}, at the start: ${s.dropped}`
    rec.ok = !world && !why; rec.why = [why, world && `world: ${world}`, states.length && world && !why ? '(it said Done)' : ''].filter(Boolean).join('; ')
    if (await s.broken()) { rec.broken = 1; rec.ok = false; rec.why += ' BROKE A BUILD' }
    rec.deaths = await s.score(s.W, 'tdeath') - before.deaths - (k.diesOnce ? 1 : 0)
    rec.hurt = kind.hostile || k.hostile ? 0 : await s.score(s.P, 'thurt') + await s.score(s.P, 'tres') - before.hurt
    if (rec.ok && !k.open && !k.ends) { rec.left = Math.max(0, await s.carries(s.W) - before.had) }
    busy = false; await person
    rec.stuck = (seen.log.match(/stood still|no way from|could not pass|not in view|\) failed:/g) || []).length; rec.repairs = (seen.log.match(/repair \d+:/g) || []).length
    if (!rec.ok) rec.log = seen.log.trim().split('\n').filter(l => !/\[(chat|danger)\]/.test(l)).slice(-12)
  } catch (e) { rec.why = `training: ${e.message}`; rec.broke = true } // not the bot's fault: not counted
  rec.to = Date.now(); rec.logTo = worker.size() // where to read it again: report.js show
  if (k.last) await k.last(s).catch(() => {}) // also after an error: gives back what it holds
  await worker.cmd('stop'); await s.clean().catch(() => {})
  try { rec.signs = causes.signsOf(rec, dir) || undefined } catch (e) { console.log(`       no signs: ${e.message}`) } // why it failed, see causes.js; saved, the recordings are deleted later
  return rec
}

const ASLEEP = 60000 // ms without a sign of life of this program
// ================================================================ all orders, spread over as many pairs as the PC carries
async function run (label, orders, { polite = false, giveUp, ...more } = {}) { // one at a time, see turn.js
  const release = await turn.take({ polite, giveUp }); if (!release) return { out: [], sec: 0, pairs: 0, worst: {} }
  try { return await runAll(label, orders, more) } finally { release() }
}
async function runAll (label, orders, { runs = 1, pairs = 'auto', root = ROOT, quiet = false, fresh = true, code = '' } = {}) {
  if (fresh) await server.reset()
  await server.start()
  const dir = path.join(RESULTS, 'work', label); fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true })
  const file = path.join(RESULTS, `${label}.jsonl`); const out = []; const list = []; const places = new Set(); const placeOf = o => o.slot % server.spots().length
  for (let n = 1; n <= runs; n++) orders.forEach((o, i) => list.push({ ...o, run: n, slot: o.slot !== undefined ? o.slot + (o.fixed ? (n - 1) * 13 : 0) : (orders[0].seed * 17 + (n - 1) * orders.length + i) }))
  const long = o => (KINDS[o.kind] || {}).sec || { tall: 150, iron: 100, coal: 90, both: 60, stone: 60 }[o.kind] || 0; list.sort((a, b) => long(b) - long(a)) // the long ones first: nobody waits for one at the end
  const admin = await server.connect(); const bots = []
  for (const [n, what] of [['tdeath', 'deathCount'], ['thurt', 'minecraft.custom:minecraft.damage_taken'], ['tres', 'minecraft.custom:minecraft.damage_resisted']]) await admin.cmd(`scoreboard objectives add ${n} ${what}`)
  const off = () => { bots.forEach(b => b.stop()); process.exit(1) }; process.on('SIGTERM', off); process.on('SIGINT', off) // never leaves bots behind
  const begin = Date.now(); let next = 0; let died = false; let missing = 0; let worst = { mspt: 0, freeMB: Infinity }
  const work = async n => {
    const names = [`T${n}a`, `T${n}b`]; const pair = names.map((name, i) => new Bot(name, PORTS + n * 2 + i, names[1 - i], root, dir)); bots.push(...pair)
    // slow to join (many at once): once more, then this pair is left out and the others go on
    const joins = () => Promise.all(pair.map(b => b.start())).then(() => true, e => { pair.forEach(b => b.stop()); console.log(`       ${e.message}`); return false })
    if (!await joins() && (await sleep(5000), !await joins())) { missing++; return }
    const con = admin // one for all: the server mixes up the answers of several consoles
    for (const name of names) for (const o of ['tdeath', 'thurt', 'tres']) await con.cmd(`scoreboard players add ${name} ${o} 0`)
    while (next < list.length && !died && !fs.existsSync(path.join(__dirname, 'STOP'))) {
      // the next order whose place is free: at one place only one at a time
      const i = list.findIndex((o, i) => i >= next && !places.has(placeOf(o))); if (i < 0) { await sleep(1000); continue }
      const [o] = list.splice(i, 1); list.splice(next++, 0, o); places.add(placeOf(o)); pair.reverse()
      const rec = { ...await Promise.race([runOrder(con, pair, o, o.slot, dir), dead]), run: o.run, label, code }
      if (slept >= rec.from && !rec.broke) Object.assign(rec, { ok: false, broke: true, why: 'training: the PC was asleep meanwhile' })
      places.delete(placeOf(o)); out.push(rec); fs.appendFileSync(file, JSON.stringify(rec) + '\n')
      if (!quiet) console.log(`${rec.ok ? 'ok  ' : rec.broke ? 'skip' : 'FAIL'} ${rec.kind.padEnd(8)} ${String(rec.sec).padStart(6)} s  ${rec.order.slice(0, 60)}${rec.why ? `  → ${rec.why}` : ''}${rec.left ? `  (${rec.left} left over)` : ''}`)
      if (rec.broke && !pair.every(b => b.proc.exitCode === null)) break
    }
    pair.forEach(b => b.stop())
  }
  // a frozen or ended server: the run ends at once, its open orders are not counted
  let tellDead; const dead = new Promise((resolve, reject) => { tellDead = reject }); dead.catch(() => {})
  let beat = Date.now(); let slept = 0 // the PC went to sleep: the time ran on, the bots did not. Those orders are not counted, whether they worked or not
  const pulse = setInterval(() => { if (Date.now() - beat > ASLEEP) { slept = Date.now(); console.log(`       the PC was asleep for ${Math.round((slept - beat) / 1000)} s`) } beat = Date.now() }, 2000)
  const guard = setInterval(async () => {
    const t = await Promise.race([server.tps(admin).catch(() => null), sleep(25000).then(() => null)])
    if (t) worst = { mspt: Math.max(worst.mspt, t.mspt || 0), freeMB: Math.min(worst.freeMB, Math.round(freeMB())) }
    else if (!died) { died = true; tellDead(new Error('the server does not answer any more')) }
  }, 5000)
  try {
    const jobs = [work(1)]
    for (let n = 2; n <= (pairs === 'auto' ? LIMITS.pairs : pairs); n++) { // one more pair only while there is room
      busyCpu(); await sleep(4000); const t = await server.tps(admin); if (freeMB() - 400 < LIMITS.freeMB || t.mspt > LIMITS.mspt || busyCpu() > LIMITS.busy || next >= list.length) break
      jobs.push(work(n)); if (freeMB() - 900 > LIMITS.freeMB && n < (pairs === 'auto' ? LIMITS.pairs : pairs)) jobs.push(work(++n)) // two at a time while there is plenty
    }
    await Promise.all(jobs)
    if (missing === jobs.length) throw new Error('the bots cannot join')
    return { out, sec: Math.round((Date.now() - begin) / 1000), pairs: jobs.length, worst }
  } finally { clearInterval(guard); clearInterval(pulse); bots.forEach(b => b.stop()); admin.close(); process.off('SIGTERM', off); process.off('SIGINT', off) }
}

// ================================================================ numbers
const median = a => a.length ? [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)] : 0
function summary (all) {
  const a = all.filter(x => !x.broke); const ok = a.filter(x => x.ok); const sum = k => a.reduce((n, x) => n + (x[k] || 0), 0)
  return { n: a.length, skipped: all.length - a.length, success: a.length ? ok.length / a.length : 0, deathsPer100: a.length ? 100 * sum('deaths') / a.length : 0, hurt: a.filter(x => x.hurt > 0).length, broken: sum('broken'), stuckPerOrder: a.length ? sum('stuck') / a.length : 0, medianSec: median(ok.map(x => x.sec)), slowestSec: Math.max(0, ...ok.map(x => x.sec)), agentPerOrder: a.length ? sum('agent') / a.length : 0, leftOver: a.filter(x => x.left > 0).length }
}
const line = s => `${(s.success * 100).toFixed(1)}% of ${s.n} orders | deaths/100: ${s.deathsPer100.toFixed(1)} | players hurt: ${s.hurt} | builds broken: ${s.broken} | stuck/order: ${s.stuckPerOrder.toFixed(2)} | median ${s.medianSec} s, slowest ${s.slowestSec} s | agent calls/order: ${s.agentPerOrder.toFixed(2)} | leftovers: ${s.leftOver}${s.skipped ? ` | skipped: ${s.skipped}` : ''}`
const read = label => fs.readFileSync(path.join(RESULTS, `${label}.jsonl`), 'utf8').trim().split('\n').map(l => JSON.parse(l))

module.exports = { Bot, run, summary, line, read, copyCode, RESULTS, COPIES, ROOT, freeMB, median }
if (require.main === module) {
  const [label, ...rest] = process.argv.slice(2); const opt = Object.fromEntries(rest.map(a => a.replace(/^--/, '').split('=')))
  if (!label) { console.log('usage: run.js <label> [--set=train|score] [--kinds=] [--levels=] [--size= | --each=] [--seed=] [--runs=] [--pairs=] [--root=] [--fresh=no] [--again=<label>]'); process.exit(1) }
  if (fs.existsSync(path.join(RESULTS, `${label}.jsonl`))) { console.log(`there are results called ${label} already: take another name`); process.exit(1) }
  // --again=<label>: the orders that failed there, at the same places
  const orders = opt.again ? read(opt.again).filter(r => !r.ok && !r.broke && (!opt.kinds || opt.kinds.split(',').includes(r.kind))).map(({ id, kind, seed, slot }) => ({ id, kind, seed, slot })) : makeSet(opt.set || 'train', { kinds: opt.kinds && opt.kinds.split(','), levels: opt.levels && opt.levels.split(',').map(Number), size: Number(opt.size) || undefined, each: Number(opt.each) || undefined, seed: Number(opt.seed) || undefined })
  run(label, orders, { runs: Number(opt.runs) || 1, pairs: Number(opt.pairs) || 'auto', root: path.resolve(opt.root || copyCode('run')), fresh: opt.fresh !== 'no', code: version() })
    .then(({ out, sec, pairs, worst }) => { console.log(`\n${line(summary(out))}\n${sec} s with ${pairs * 2} bots; slowest tick ${worst.mspt} ms (50 = 20 TPS), least free memory ${worst.freeMB} MB\n\n${causes.text(out, () => path.join(RESULTS, 'work', label))}`); process.exit(0) })
    .catch(e => { console.error(e); process.exit(1) })
}
