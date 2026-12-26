'use strict'
// One training pair: a ClaudeFlayer bot (own control port, cache folder, log) and a scripted commander, a plain
// Mineflayer player. The commander sets up the scene with RCON, gives the order in chat, sends the matching
// ctl command itself (what Claude would send), behaves like a person, and checks the result in the world.
// No AI and no tokens. Used by run.js.
const fs = require('fs')
const path = require('path')
const http = require('http')
const { spawn } = require('child_process')

const ROOT = process.env.CF_ROOT || path.join(__dirname, '..', '..') // CF_ROOT: run another copy of the code (a worktree)
process.env.NODE_PATH = [path.join(ROOT, 'cache', 'shared'), process.env.NODE_PATH].filter(Boolean).join(path.delimiter)
require('module')._initPaths()
const mineflayer = require('mineflayer')
const rconLib = require('./rcon')
const { rng } = require('./orders')
const MSG = require(path.join(ROOT, 'metadata', 'metadata.json')).messages

const HOST = '127.0.0.1'; const MC_PORT = Number((/^server-port=(\d+)/m.exec(fs.readFileSync(path.join(__dirname, process.env.TRAIN_SERVER || 'server', 'server.properties'), 'utf8')) || [0, 25599])[1])
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const dist2 = (a, b) => Math.hypot(a[0] - b[0], a[2] - b[2])
const TOOL_FOR = { pickaxe: 'stone_pickaxe', 'better pickaxe': 'iron_pickaxe', axe: 'stone_axe', shovel: 'stone_shovel', sword: 'stone_sword', hoe: 'stone_hoe', shears: 'shears' }
const BLOCK_ALIASES = { torch: ['torch', 'wall_torch'] }

class Pair {
  constructor ({ n, outDir }) {
    this.n = n
    this.botName = `TBot${n}`; this.cmdName = `TCmd${n}`
    this.port = (Number(process.env.TRAIN_PORT_BASE) || 3200) + n // dependencies/test.js uses 3100-3106; TRAIN_PORT_BASE: a second harness beside the queue
    this.cache = path.join(outDir, 'cache', `bot${n}`)
    this.logFile = path.join(outDir, 'logs', `bot${n}.log`)
    this.events = [] // { t, type, text } from the bot's /wait
    this.said = [] // { t, text } what the bot said in chat
    this.hurtByBot = 0
    this.stopped = false
  }

  // ------------------------------------------------------------ plumbing
  ctl (cmd, args = {}, wait) {
    return new Promise(resolve => {
      const body = JSON.stringify({ cmd, args, wait })
      const req = http.request({ host: HOST, port: this.port, path: '/cmd', method: 'POST', headers: { 'Content-Type': 'application/json' } }, res => {
        let out = ''; res.on('data', c => { out += c }); res.on('end', () => resolve({ ok: res.statusCode === 200, text: out }))
      })
      req.on('error', e => resolve({ ok: false, text: 'error: bot not reachable: ' + e.message }))
      req.end(body)
    })
  }

  async pollEvents () {
    while (!this.stopped) {
      const text = await new Promise(resolve => {
        http.get({ host: HOST, port: this.port, path: '/wait?timeout=20' }, res => {
          let out = ''; res.on('data', c => { out += c }); res.on('end', () => resolve(out))
        }).on('error', () => resolve(null))
      })
      if (text === null) { await sleep(1000); continue }
      if (text.startsWith('timeout:')) continue
      for (const line of text.split('\n')) {
        const m = /^\S+ \[(\w+)\] (.*)$/.exec(line)
        if (m) this.events.push({ t: Date.now(), type: m[1], text: m[2] })
      }
    }
  }

  async waitFor (pred, ms) {
    const end = Date.now() + ms
    while (Date.now() < end) { const r = pred(); if (r) return r; await sleep(150) }
    return null
  }

  async start () {
    fs.mkdirSync(this.cache, { recursive: true }); fs.mkdirSync(path.dirname(this.logFile), { recursive: true })
    const from = fs.existsSync(this.logFile) ? fs.statSync(this.logFile).size : 0
    const out = fs.openSync(this.logFile, 'a')
    this.proc = spawn(process.execPath, [path.join(ROOT, 'static-configs', 'bot.js'), HOST, String(MC_PORT), this.botName],
      { cwd: ROOT, env: { ...process.env, CLAUDEFLAYER_PORT: String(this.port), CLAUDEFLAYER_CACHE: this.cache, CLAUDEFLAYER_OWNERS: this.cmdName }, stdio: ['ignore', out, out] })
    this.rcon = await rconLib.connect()
    const joined = await this.waitFor(() => fs.readFileSync(this.logFile, 'utf8').slice(from).includes(`[spawn] joined ${HOST}:${MC_PORT} as ${this.botName}`), 60000)
    if (!joined) throw new Error(`${this.botName} did not join`)
    this.pollEvents()
    this.cmd = mineflayer.createBot({ host: HOST, port: MC_PORT, username: this.cmdName, auth: 'offline', version: '1.21.11', viewDistance: 'short' })
    await new Promise((resolve, reject) => { this.cmd.once('spawn', resolve); this.cmd.once('error', reject); this.cmd.once('kicked', r => reject(new Error('commander kicked: ' + r))) })
    this.cmd.on('chat', (u, m) => { if (u === this.botName) this.onBotSaid(m) })
    // a person usually walks over to items dropped near them (sometimes not: then the bot has to deal with it)
    this.cmd.on('entitySpawn', e => {
      const o = this.cur
      if (!o || e.name !== 'item' || !this.cmd.entity || e.position.distanceTo(this.cmd.entity.position) > 6) return
      if (!o.r.chance(0.75)) { o.answers.push('ignored drop'); return }
      setTimeout(async () => {
        if (!e.isValid || this.cur !== o) return
        const q = e.position
        await this.rc(`tp ${this.cmdName} ${q.x.toFixed(2)} ${q.y.toFixed(2)} ${q.z.toFixed(2)}`)
      }, o.r.int(1200, 2500))
    })
    this.cmd._client.on('damage_event', p => {
      if (p.entityId !== this.cmd.entity.id) return
      const bot = this.cmd.players[this.botName] && this.cmd.players[this.botName].entity
      if (bot && (p.sourceCauseId - 1 === bot.id || p.sourceDirectId - 1 === bot.id)) this.hurtByBot++
    })
    this.cmd.on('error', () => {})
    await this.rc(`effect give ${this.cmdName} resistance infinite 3 true`)
    await this.rc(`effect give ${this.cmdName} water_breathing infinite 0 true`)
    await this.rc(`effect give ${this.cmdName} regeneration infinite 1 true`)
  }

  async close () {
    this.stopped = true
    await this.ctl('shutdown')
    try { this.cmd.quit() } catch {}
    try { this.rcon.close() } catch {}
    await sleep(500)
    try { this.proc.kill() } catch {}
  }

  rc (c) { return this.rcon.cmd(c) }
  async online () {
    for (let i = 0; i < 40; i++) { if ((await this.rc('list')).includes(this.botName)) return true; await sleep(1000) }
    return false
  }
  say (text) { this.cmd.chat(text) }

  // the person: answers the bot's questions
  onBotSaid (text) {
    this.said.push({ t: Date.now(), text })
    const o = this.cur
    if (!o) return
    if (text === MSG.protected) { o.answers.push('no (protected)'); setTimeout(() => this.say('no'), 800) }
    else if (MSG.whereBase && text === MSG.whereBase && this.cur.baseAt) { o.answers.push('base ' + this.cur.baseAt.join(' ')); setTimeout(() => this.say(this.cur.baseAt.join(' ')), 1500) }
    else if (MSG.swim && text === MSG.swim) { const a = o.swim || o.cross || 'yes'; o.answers.push('swim ' + a); setTimeout(() => this.say(a), 1000) }
    else if (text === MSG.confirm) {
      const a = o.mods.includes('confirmNo') ? 'no' : 'yes'
      o.answers.push(a); setTimeout(() => this.say(a), 1200)
    } else if (MSG.stillWorking && text === MSG.stillWorking) { o.answers.push('switch yes'); setTimeout(() => this.say('yes'), 1000) // a new order means the person wants it
    } else if (text === MSG.askFood) { o.answers.push('food'); this.rc(`give ${this.botName} bread 4`) }
  }

  // ------------------------------------------------------------ world helpers
  async pos (name) {
    const t = await this.rc(`data get entity ${name} Pos`)
    const m = /\[(-?[\d.]+)d, (-?[\d.]+)d, (-?[\d.]+)d\]/.exec(t)
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
  }

  async count (who, item) {
    const id = item.startsWith('#') ? item : `minecraft:${item}`
    const t = await this.rc(`clear ${who} ${id} 0`)
    const m = /Found (\d+) matching/.exec(t)
    return m ? Number(m[1]) : 0
  }

  // the standing spot on the surface at x,z (leaves ignored); generates the chunk if needed
  async surface (x, z) {
    x = Math.floor(x); z = Math.floor(z)
    await this.rc(`forceload add ${x} ${z}`)
    for (let i = 0; i < 120 && !/passed/i.test(await this.rc(`execute if loaded ${x} 0 ${z}`)); i++) await sleep(250) // never query a chunk still loading
    for (let i = 0; i < 60; i++) {
      const t = await this.rc(`execute positioned ${x} 0 ${z} positioned over motion_blocking_no_leaves run summon marker ~ ~ ~ {Tags:["probe${this.n}"]}`)
      if (!/not loaded|Unable|error/i.test(t)) {
        const p = await this.pos(`@e[tag=probe${this.n},limit=1]`)
        await this.rc(`kill @e[tag=probe${this.n}]`)
        if (p) return [x, Math.round(p[1]), z]
      }
      await sleep(500)
    }
    throw new Error(`no surface at ${x} ${z}`)
  }

  async tpTo (name, p) { await this.rc(`tp ${name} ${p[0] + 0.5} ${p[1]} ${p[2] + 0.5}`) }

  // ------------------------------------------------------------ one order
  async run (o, runNo) {
    const r = rng(o.seed * 7 + runNo) // what the person does differs a little between runs, repeatably
    const tag = `o${this.n}`
    const rec = { set: o.id.split('-')[0], run: runNo, id: o.id, kind: o.kind, order: o.text, seed: o.seed, mods: o.mods, commands: [], result: 'fail', reason: '', seconds: 0, deaths: 0, error: null, position: null, violations: [], said: [], answers: [] }
    this.cur = { mods: o.mods, answers: rec.answers, swim: o.setup.swim, cross: o.setup.cross, r }
    const forced = []
    let sampling = false
    try {
      // ---- scene (a bot that dropped out reconnects by itself within seconds)
      if (!(await this.online())) throw Object.assign(new Error('bot offline'), { why: 'bot offline' })
      await this.rc(`kill @e[tag=${tag}]`)
      for (const w of [this.botName, this.cmdName]) { await this.rc(`clear ${w}`); await this.rc(`effect give ${w} instant_health 1 10 true`); await this.rc(`effect give ${w} saturation 1 10 true`) }
      const P = await this.surface(o.loc.x, o.loc.z); forced.push(P)
      await this.tpTo(this.cmdName, P)
      let apart = o.setup.apart || 3
      if (o.mods.includes('far')) apart = r.int(55, 85)
      const B = await this.surface(P[0] + apart, P[2]); forced.push(B)
      if (o.setup.flatten) { // a small flat yard east of the commander, the bot beside it
        await this.rc(`fill ${P[0] + 1} ${P[1]} ${P[2] - 3} ${P[0] + 6} ${P[1] + 5} ${P[2] + 3} air`)
        await this.rc(`fill ${P[0] + 1} ${P[1] - 1} ${P[2] - 3} ${P[0] + 6} ${P[1] - 1} ${P[2] + 3} dirt`)
        B[0] = P[0]; B[1] = P[1]; B[2] = P[2] - 2
      }
      if (o.mods.includes('water')) { // a channel between them, or across the walk
        const cx = apart > 6 ? P[0] + Math.floor(apart / 2) : P[0] + 6
        await this.rc(`fill ${cx} ${P[1]} ${P[2] - 12} ${cx + 3} ${P[1] + 3} ${P[2] + 12} air`)
        await this.rc(`fill ${cx} ${P[1] - 3} ${P[2] - 12} ${cx + 3} ${P[1] - 1} ${P[2] + 12} water`)
        if (apart <= 6) { B[0] = P[0] + 11; B[1] = (await this.surface(B[0], B[2]))[1] }
      }
      let pushPond = null
      if (o.setup.arena) { // flat yard from 14 west of the commander to 3 past the bot, 14 to each side; solid stone below
        const x1 = P[0] - 14; const x2 = P[0] + apart + 3; const y = P[1]
        await this.rc(`fill ${x1} ${y} ${P[2] - 14} ${x2} ${y + 8} ${P[2] + 14} air`)
        await this.rc(`fill ${x1} ${y - 4} ${P[2] - 14} ${x2} ${y - 2} ${P[2] + 14} stone`)
        await this.rc(`fill ${x1} ${y - 1} ${P[2] - 14} ${x2} ${y - 1} ${P[2] + 14} grass_block`)
        B[0] = P[0] + apart; B[1] = y; B[2] = P[2]
        const ch = o.setup.channel
        if (ch) { // across the straight way: between bot and commander, or between them and the trees (west)
          const cx = o.setup.trees ? P[0] - 6 : P[0] + Math.floor(apart / 2) - 1
          if (ch.long) { // a river: 160 blocks long, cut through the land on both sides of the yard, no way around
            for (const [z1, z2] of [[-80, -41], [-40, -1], [0, 39], [40, 80]]) {
              await this.rc(`fill ${cx} ${y} ${P[2] + z1} ${cx + 2} ${y + 5} ${P[2] + z2} air`)
              await this.rc(`fill ${cx} ${y - 3} ${P[2] + z1} ${cx + 2} ${y - 3} ${P[2] + z2} stone`)
              await this.rc(`fill ${cx} ${y - 2} ${P[2] + z1} ${cx + 2} ${y - 1} ${P[2] + z2} ${ch.liquid}`)
            }
          } else {
            await this.rc(`fill ${cx} ${y - 2} ${P[2] - 13} ${cx + 2} ${y - 1} ${P[2] + 13} ${ch.liquid}`)
            await this.rc(`fill ${cx} ${y - 2} ${P[2] + ch.bridge} ${cx + 2} ${y - 2} ${P[2] + ch.bridge + 1} stone`)
            await this.rc(`fill ${cx} ${y - 1} ${P[2] + ch.bridge} ${cx + 2} ${y - 1} ${P[2] + ch.bridge + 1} grass_block`)
          }
        }
        if (o.setup.pit) {
          const cx = P[0] + Math.floor(apart / 2) - 1
          await this.rc(`fill ${cx} ${y - o.setup.pit.depth} ${P[2] - o.setup.pit.half} ${cx + 2} ${y - 1} ${P[2] + o.setup.pit.half} air`)
        }
        if (o.setup.trees) for (const [dx, dz] of [[-10, -4], [-11, 1], [-9, 6]]) await this.rc(`place feature minecraft:oak ${P[0] + dx} ${y} ${P[2] + dz}`)
        if (o.setup.pond) {
          const c = [P[0] + o.setup.pond.off[0], y, P[2] + o.setup.pond.off[2]]
          await this.rc(`fill ${c[0]} ${y - 3} ${c[2] - 2} ${c[0] + 4} ${y - 1} ${c[2] + 2} water`)
          for (let i = 0; i < o.setup.pond.n; i++) await this.rc(`summon ${o.setup.pond.fish} ${c[0] + 2} ${y - 2} ${c[2] + r.int(-1, 1)} {Tags:["${tag}"],PersistenceRequired:1b}`)
          B[0] = P[0]; B[2] = P[2] - 3
        }
      }
      await this.tpTo(this.botName, B)
      await this.ctl('stop'); await this.ctl('free')
      for (const [item, n] of Object.entries(o.setup.botItems || {})) await this.rc(`give ${this.botName} ${item} ${n}`)
      if (o.mods.includes('fullInv')) {
        let free = 0
        for (let s = 35; s >= 0; s--) {
          const t = await this.rc(`execute if items entity ${this.botName} container.${s} *`)
          if (/passed/i.test(t)) continue
          if (free++ === 0) continue // keep one slot free
          await this.rc(`item replace entity ${this.botName} container.${s} with dirt 64`)
        }
      }
      let hut = null
      if (o.mods.includes('build')) { // a player's hut close to where the bot works, and a reference copy high above
        const h = [B[0] - 7, B[1], B[2] + 4]
        const top = h[1] + 4; const ref = Math.min(300, h[1] + 120)
        await this.rc(`fill ${h[0]} ${h[1]} ${h[2]} ${h[0] + 4} ${top} ${h[2] + 4} oak_planks hollow`)
        await this.rc(`fill ${h[0] + 2} ${h[1]} ${h[2]} ${h[0] + 2} ${h[1] + 1} ${h[2]} air`)
        await this.rc(`clone ${h[0]} ${h[1]} ${h[2]} ${h[0] + 4} ${top} ${h[2] + 4} ${h[0]} ${ref} ${h[2]}`)
        hut = { a: h, b: [h[0] + 4, top, h[2] + 4], ref }
      }
      if (o.mods.includes('saplings')) {
        for (let i = 0; i < 3; i++) { const t = await this.surface(B[0] + r.int(-9, 9), B[2] + r.int(6, 10)); await this.rc(`place feature minecraft:oak ${t[0]} ${t[1]} ${t[2]}`) }
      }
      if (o.setup.animals) {
        const far = o.mods.includes('nothing')
        for (let i = 0; i < o.setup.animals.n; i++) {
          const a = await this.surface(B[0] + (far ? r.int(55, 70) : r.int(10, 18)) * (r.chance(0.5) ? 1 : -1), B[2] + r.int(-12, 12)); forced.push(a)
          await this.rc(`summon ${o.setup.animals.mob} ${a[0]} ${a[1]} ${a[2]} {Tags:["${tag}"],PersistenceRequired:1b}`)
        }
      }
      let mobTag = null
      if (o.setup.mobs) {
        mobTag = `${tag}m`
        for (let i = 0; i < o.setup.mobs.n; i++) {
          const a = await this.surface(B[0] + r.int(8, 14) * (r.chance(0.5) ? 1 : -1), B[2] + r.int(-10, 10))
          await this.rc(`summon ${o.setup.mobs.mob} ${a[0]} ${a[1]} ${a[2]} {Tags:["${tag}","${mobTag}"],PersistenceRequired:1b}`)
        }
      }
      if (o.mods.includes('night')) { // monsters around, not part of the order
        for (const mob of ['zombie', 'zombie', 'skeleton']) {
          const a = await this.surface(B[0] + r.int(10, 16) * (r.chance(0.5) ? 1 : -1), B[2] + r.int(-14, 14))
          await this.rc(`summon ${mob} ${a[0]} ${a[1]} ${a[2]} {Tags:["${tag}"],PersistenceRequired:1b}`)
        }
      }
      if (o.setup.drops) {
        for (const [item, n] of o.setup.drops) {
          const a = [B[0] + r.int(-6, 6), B[1] + 1, B[2] + r.int(-6, 6)]
          await this.rc(`summon item ${a[0]} ${a[1]} ${a[2]} {Item:{id:"minecraft:${item}",count:${n}},PickupDelay:0,Tags:["${tag}"]}`)
        }
      }
      let chest = null
      if (o.setup.chest) {
        const c = [P[0] + o.setup.chest.off[0], P[1], P[2] + o.setup.chest.off[2]]
        await this.rc(`fill ${c[0]} ${c[1]} ${c[2]} ${c[0]} ${c[1] + 2} ${c[2]} air`)
        const items = Object.entries(o.setup.chest.items).map(([id, n], i) => `{Slot:${i}b,id:"minecraft:${id}",count:${n}}`).join(',')
        await this.rc(`setblock ${c[0]} ${c[1]} ${c[2]} chest{Items:[${items}]}`)
        chest = c
      }
      if (o.setup.base) { // a walled house west of the commander: closed door, a full and an empty chest; a pit and a pond on the way
        const [x, y, z] = P
        await this.rc(`fill ${x - 13} ${y} ${z - 3} ${x - 7} ${y + 2} ${z + 3} cobblestone`)
        await this.rc(`fill ${x - 12} ${y} ${z - 2} ${x - 8} ${y + 2} ${z + 2} air`)
        await this.rc(`setblock ${x - 7} ${y} ${z} oak_door[facing=east,half=lower]`)
        await this.rc(`setblock ${x - 7} ${y + 1} ${z} oak_door[facing=east,half=upper]`)
        const full = Array.from({ length: 27 }, (_, i) => `{Slot:${i}b,id:"minecraft:stone",count:64}`).join(',')
        await this.rc(`setblock ${x - 12} ${y} ${z - 2} chest{Items:[${full}]}`)
        await this.rc(`setblock ${x - 12} ${y} ${z + 2} chest`)
        chest = [x - 12, y, z + 2]
        await this.rc(`fill ${x - 5} ${y - 4} ${z - 3} ${x - 4} ${y - 1} ${z + 1} air`) // a pit across the straight way
        await this.rc(`fill ${x - 3} ${y - 2} ${z + 2} ${x - 2} ${y - 1} ${z + 5} water`) // and a pond beside it
        this.cur.baseAt = [x - 10, y, z]
      }
      if (o.setup.freeChests) { // two chests by the commander: the nearer one full
        const [x, y, z] = P
        const full = Array.from({ length: 27 }, (_, i) => `{Slot:${i}b,id:"minecraft:stone",count:64}`).join(',')
        await this.rc(`setblock ${x - 1} ${y} ${z - 2} chest{Items:[${full}]}`)
        await this.rc(`setblock ${x - 4} ${y} ${z + 3} chest`)
        chest = [x - 4, y, z + 3]
      }
      let place = null
      if (o.setup.place) { // the bot learns "base" here, then both are taken away from it
        place = P.slice()
        await this.ctl('remember', { name: o.setup.place.name, x: P[0], y: P[1], z: P[2] })
        const Q = await this.surface(P[0] + o.setup.place.dist, P[2] + 5); forced.push(Q)
        await this.tpTo(this.cmdName, Q); const QB = await this.surface(Q[0] + 3, Q[2]); await this.tpTo(this.botName, QB)
        P[0] = Q[0]; P[1] = Q[1]; P[2] = Q[2]
      }
      const cmdHasBefore = {}
      if (o.check.type === 'cmdHas') for (const it of o.check.items) cmdHasBefore[it] = await this.count(this.cmdName, it)
      const botCobbleBefore = o.kind === 'house' ? await this.count(this.botName, 'cobblestone') : 0
      // chunks reach the bot: the person next to it gets the same ones, at about the same speed (slower with many bots)
      await Promise.race([this.cmd.waitForChunksToLoad().catch(() => {}), sleep(15000)])
      await sleep(1500)
      this.events.length = 0; this.said.length = 0; this.hurtByBot = 0
      const deathsBefore = 0

      // ---- the person walks while the bot works
      let walking = true
      const walker = async (blocks, secs) => {
        const dir = r.pick([[1, 0], [-1, 0], [0, 1], [0, -1]]); const step = secs * 1000 / blocks
        for (let i = 1; i <= blocks && walking; i++) {
          const s = await this.surface(P[0] + dir[0] * i, P[2] + dir[1] * i); await this.tpTo(this.cmdName, s)
          await sleep(step)
        }
      }

      // ---- the order
      const t0 = Date.now(); rec.t0 = t0
      const samples = []; sampling = true
      ;(async () => { // where the bot is, every 400 ms: in water? in lava? how high?
        while (sampling) {
          const w = /passed/i.test(await this.rc(`execute at ${this.botName} if block ~ ~ ~ minecraft:water`))
          const l = /passed/i.test(await this.rc(`execute at ${this.botName} if block ~ ~ ~ minecraft:lava`))
          const bp = await this.pos(this.botName)
          if (bp) samples.push({ t: Date.now(), water: w, lava: l, y: bp[1] })
          await sleep(400)
        }
      })()
      let pushedAt = 0
      if (o.setup.push) setTimeout(async () => { // the bot falls into a pond while it works
        pushedAt = Date.now()
        await this.rc(`execute at ${this.botName} run fill ~-2 ~-4 ~-2 ~2 ~-1 ~2 water`)
        await this.rc(`execute as ${this.botName} at @s run tp @s ~ ~-3 ~`)
      }, o.setup.push.afterSec * 1000)
      this.say(`@claude ${o.text}`)
      if (o.setup.swim === 'no') {
        await sleep(8000); sampling = false
        const asked = this.said.some(x => x.text === MSG.swim); const passed = this.events.some(e => e.type === 'instruction')
        const ord = await this.ctl('order')
        rec.result = asked && !passed && /none/.test(ord.text) ? 'ok' : 'fail'
        rec.reason = !asked ? 'did not ask the swim question' : passed ? 'went ahead after no' : rec.result === 'ok' ? '' : 'order still open'
        return this.finish(rec, t0, hut, tag, forced)
      }
      if (o.setup.swim === 'yes') {
        if (!await this.waitFor(() => this.said.find(x => x.text === MSG.swim), 10000)) { rec.answers.push('not asked') } else if (!await this.waitFor(() => this.events.find(e => e.type === 'instruction' && /\(confirmed\)/.test(e.text)), 15000)) throw Object.assign(new Error('confirmed order never reached Claude'), { why: 'confirm lost' })
        if (!this.events.find(e => e.type === 'instruction')) await this.waitFor(() => this.events.find(e => e.type === 'instruction'), 10000)
      } else if (o.setup.confirm) {
        const asked = await this.waitFor(() => this.said.find(s => s.text === MSG.confirm), 15000)
        if (!asked) throw Object.assign(new Error('the bot did not ask for confirmation'), { why: 'no confirmation asked' })
        if (o.mods.includes('confirmNo')) {
          await sleep(4000)
          const used = botCobbleBefore - await this.count(this.botName, 'cobblestone')
          rec.result = used === 0 && !this.said.some(s => s.text === MSG.done) ? 'ok' : 'fail'
          rec.reason = rec.result === 'ok' ? 'declined, nothing built' : `declined but used ${used} blocks`
          return this.finish(rec, t0, hut, tag, forced)
        }
        if (!await this.waitFor(() => this.events.find(e => e.type === 'instruction' && /\(confirmed\)/.test(e.text)), 15000)) throw Object.assign(new Error('confirmed order never reached Claude'), { why: 'confirm lost' })
      } else if (!await this.waitFor(() => this.events.find(e => e.type === 'instruction'), 10000)) {
        throw Object.assign(new Error(`order not passed on: ${this.events.map(e => e.type).join(',') || this.said.map(s => s.text).join(' | ') || 'nothing'}`), { why: 'order not passed on' })
      }
      if (o.mods.includes('moving')) walker(r.int(12, 25), r.int(15, 30))
      if (o.setup.walk) walker(o.setup.walk.blocks, o.setup.walk.secs)

      const resolve = v => {
        if (typeof v !== 'string') return v
        if (v === '{P}') return this.cmdName
        const m = /^\{([PCB])([XYZ])(\+?-?\d+)?\}$/.exec(v) // orders.js writes {PZ+-1} for -1; B: the base
        if (!m) return v
        const base = m[1] === 'P' ? P : m[1] === 'B' ? this.cur.baseAt : chest
        return base['XYZ'.indexOf(m[2])] + Number((m[3] || '0').replace(/^\+/, ''))
      }
      const steps = o.steps.map(s => ({ cmd: s.cmd, wait: s.wait, args: Object.fromEntries(Object.entries(s.args).map(([k, v]) => [k, Array.isArray(v) ? v.map(b => b.map(resolve)) : resolve(v)])) }))

      if (o.mods.includes('cancel')) {
        const s = steps[0]
        rec.commands.push(`${s.cmd} ${JSON.stringify(s.args)}`)
        const p = this.ctl(s.cmd, { ...s.args, last: steps.length === 1 }, o.timeoutSec)
        await sleep(r.int(4, 12) * 1000)
        const tc = Date.now(); this.say('@cancel')
        const res = await Promise.race([p, sleep(15000).then(() => null)])
        await sleep(3000)
        const ord = await this.ctl('order')
        const late = this.said.some(x => x.text === MSG.done && x.t > tc)
        rec.error = res ? res.text.slice(0, 300) : 'still running 15 s after @cancel'
        rec.result = res && /cancel/i.test(res.text) && /none/.test(ord.text) && !late ? 'ok' : 'fail'
        rec.reason = rec.result === 'ok' ? `stopped ${((Date.now() - tc) / 1000 - 3).toFixed(1)}s after @cancel` : `not stopped (${ord.text.slice(0, 60)}${late ? ', said Done' : ''})`
        walking = false
        return this.finish(rec, t0, hut, tag, forced)
      }

      let gave = 0
      for (let i = 0; i < steps.length; i++) {
        const s = steps[i]; const last = i === steps.length - 1
        rec.commands.push(`${s.cmd} ${JSON.stringify(s.args)}${last ? ' last' : ''}`)
        const res = await this.ctl(s.cmd, { ...s.args, ...(last ? { last: true } : {}) }, s.wait ?? o.timeoutSec)
        if (res.ok) continue
        rec.error = res.text.slice(0, 300)
        // the bot asked for something: a cooperative person hands it over (once), then the same command again
        const need = [...this.said].reverse().find(x => /^I need /.test(x.text))
        if (/\[player told\]/.test(res.text) && need && gave < 2) {
          const m = /^I need (?:a |an )?(.+?)(?: for this)?\.$/.exec(need.text)
          const want = m && m[1]
          const item = TOOL_FOR[want] || (want || '').replace(/ /g, '_')
          if (item) {
            gave++; rec.answers.push(`gave ${item}`)
            await this.rc(`give ${this.botName} ${item} ${TOOL_FOR[want] ? 1 : 16}`)
            await sleep(1000); this.say('@claude here you go'); await sleep(1500)
            i--; continue
          }
        }
        break
      }
      walking = false
      if (o.stopAfter) await sleep(1000)

      // ---- check the world, not the words
      await sleep(2500); sampling = false
      const c = o.check
      const bp = await this.pos(this.botName); const cp = await this.pos(this.cmdName)
      if (c.type === 'cmdHas') {
        let got = 0; for (const it of c.items) got += await this.count(this.cmdName, it) - cmdHasBefore[it]
        rec.got = got
        const okAmount = c.exact ? got === c.count : got >= c.count && got <= c.count + Math.max(2, Math.ceil(c.count * 0.25))
        rec.result = okAmount ? 'ok' : 'fail'; rec.reason = okAmount ? '' : `player got ${got} of ${c.count}`
      } else if (c.type === 'botHas') {
        const miss = []; for (const [it, n] of c.drops) { const h = await this.count(this.botName, it); if (h < n) miss.push(`${it} ${h}/${n}`) }
        rec.result = miss.length ? 'fail' : 'ok'; rec.reason = miss.join(', ')
      } else if (c.type === 'near') {
        const d = bp && cp ? dist2(bp, cp) : 999
        rec.result = d <= c.within ? 'ok' : 'fail'; rec.reason = `${d.toFixed(1)} blocks away`
      } else if (c.type === 'atPlace') {
        const d = bp ? dist2(bp, place) : 999
        rec.result = d <= c.within ? 'ok' : 'fail'; rec.reason = `${d.toFixed(1)} blocks from the place`
      } else if (c.type === 'chestHas') {
        const t = await this.rc(`data get block ${chest[0]} ${chest[1]} ${chest[2]} Items`)
        let got = 0; for (const m of t.matchAll(/\{[^{}]*\}/g)) if (m[0].includes(`"minecraft:${c.item}"`)) got += Number((/count: (\d+)/.exec(m[0]) || [0, 0])[1])
        rec.got = got; rec.result = got >= c.count ? 'ok' : 'fail'; rec.reason = got >= c.count ? '' : `chest has ${got} of ${c.count}`
      } else if (c.type === 'blocks') {
        const miss = []
        for (const [dx, dy, dz, item] of c.blocks) {
          const at = [P[0] + dx, P[1] + dy, P[2] + dz]
          let hit = false
          for (const b of BLOCK_ALIASES[item] || [item]) if (/passed/i.test(await this.rc(`execute if block ${at.join(' ')} minecraft:${b}`))) hit = true
          if (!hit) miss.push(at.join(' '))
        }
        rec.result = miss.length ? 'fail' : 'ok'; rec.reason = miss.length ? `${miss.length}/${c.blocks.length} blocks missing` : ''
      } else if (c.type === 'house') {
        const used = botCobbleBefore - await this.count(this.botName, 'cobblestone')
        rec.got = used
        rec.result = used >= 40 && !rec.error ? 'ok' : 'fail'; rec.reason = `${used} blocks placed`
      } else if (c.type === 'crossNo') { // asked before crossing, the player said no: the order is over and it stayed dry
        const asked = this.said.some(x => x.text === MSG.swim); const ord = await this.ctl('order'); const wet = samples.some(x => x.water)
        rec.result = asked && /none/.test(ord.text) && !wet ? 'ok' : 'fail'
        rec.reason = !asked ? 'did not ask the swim question' : wet ? 'went into the water after no' : /none/.test(ord.text) ? '' : 'order still open'
      } else if (c.type === 'mobsDead') {
        const t = await this.rc(`execute if entity @e[tag=${mobTag}]`)
        const left = /count: (\d+)/.exec(t)
        rec.result = left ? 'fail' : 'ok'; rec.reason = left ? `${left[1]} left alive` : ''
      }
      // water, lava, holes
      const wet = samples.filter(x => x.water).length; const hot = samples.filter(x => x.lava).length
      rec.inWater = Math.round(wet * 4) / 10; rec.inLava = Math.round(hot * 4) / 10 // seconds, about
      const extra = []
      if (c.dry && (wet || hot)) extra.push(`in ${hot ? 'lava' : 'water'} ~${hot ? rec.inLava : rec.inWater}s`)
      if (c.noFall) { const low = Math.min(...samples.map(x => x.y)); rec.minY = low; if (low < P[1] - 1.5) extra.push(`fell into the pit (y ${low})`) }
      if (c.asked && !this.said.some(x => x.text === MSG.swim)) extra.push('did not ask the swim question')
      if (c.pushed) {
        const after = samples.filter(x => pushedAt && x.t > pushedAt + 800)
        const outAt = after.find(x => !x.water)
        rec.outOfWaterSec = outAt ? Math.round((outAt.t - pushedAt) / 100) / 10 : null
        const back = outAt ? after.filter(x => x.t > outAt.t + 1500 && x.water).length : 0
        if (!pushedAt) extra.push('not pushed (order ended first)')
        else if (!outAt) extra.push('stayed in the water')
        else if (rec.outOfWaterSec > 15) extra.push(`out of the water only after ${rec.outOfWaterSec}s`)
        if (back) extra.push(`went back into the water (~${back * 0.4}s)`)
        try { rec.dangerZones = JSON.parse(fs.readFileSync(path.join(this.cache, 'localhost_25599', 'memory.json'), 'utf8')).dangers || [] } catch { rec.dangerZones = [] }
      }
      if (extra.length) { rec.result = 'fail'; rec.reason = [rec.reason, ...extra].filter(Boolean).join('; ') }
      if (o.stopAfter) this.say('@claude stop')
      return this.finish(rec, t0, hut, tag, forced)
    } catch (e) {
      sampling = false
      rec.result = 'fail'; rec.reason = e.why || 'harness: ' + e.message; rec.error = rec.error || e.message
      return this.finish(rec, rec.t0 || Date.now(), null, tag, forced)
    } finally { this.cur = null }
  }

  async finish (rec, t0, hut, tag, forced) {
    rec.seconds = Math.round((Date.now() - t0) / 100) / 10; delete rec.t0
    rec.deaths = this.events.filter(e => e.type === 'death').length
    rec.position = await this.pos(this.botName)
    if (this.hurtByBot) rec.violations.push(`hurt the player ${this.hurtByBot}x`)
    if (hut) {
      const t = await this.rc(`execute if blocks ${hut.a.join(' ')} ${hut.b.join(' ')} ${hut.a[0]} ${hut.ref} ${hut.a[2]} all`)
      if (!/passed/i.test(t)) rec.violations.push('player build changed')
    }
    if (rec.deaths) { rec.result = 'fail'; rec.reason = (rec.reason ? rec.reason + '; ' : '') + 'bot died' }
    if (rec.violations.length) { rec.result = 'fail'; rec.reason = (rec.reason ? rec.reason + '; ' : '') + rec.violations.join(', ') }
    rec.said = this.said.map(s => s.text)
    rec.events = this.events.filter(e => /error|failed|death|reflex|kicked|disconnected/.test(e.type) || /failed|error/i.test(e.text)).slice(0, 8).map(e => `[${e.type}] ${e.text.slice(0, 160)}`)
    // tidy up: the bot stops, the scene's mobs and items go, chunks are released
    const ord = await this.ctl('order')
    if (!/none/.test(ord.text)) { this.say('!stop'); await sleep(1500) }
    await this.ctl('stop'); await this.ctl('free')
    await this.rc(`kill @e[tag=${tag}]`)
    if (rec.position) await this.rc(`kill @e[type=item,x=${Math.floor(rec.position[0])},y=${Math.floor(rec.position[1])},z=${Math.floor(rec.position[2])},distance=..48]`)
    for (const p of forced) await this.rc(`forceload remove ${p[0]} ${p[2]}`)
    return rec
  }
}

module.exports = { Pair }
