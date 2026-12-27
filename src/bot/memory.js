'use strict'
// Reads and saves the bot's data. No behaviour here.
//   loadConfig            src/config: metadata.json (shared) + profiles/<bot>.json (this bot)
//   createMemory          memory.json of one server: places, builds, bases, chests, resources, dangers ...
//   createOrderLog        orders.json of one server: the last order IDs with their plan and check
//   createPlanCache       plans.json of one bot: plans that worked, so the agent is not asked twice
//   createMemo            answers kept while the program runs (recipes and item lists of this Minecraft version)
//   createWorlds          one folder per server: src/cache/<bot>/<host>_<port>/
//   createServerSettings  settings.json of one server, wins over tuning.js
//   createTuning          reads tuning.js and the movement settings for ctx.opt()
//
// Kept: what is slow to get and rarely changes. Never kept: health, inventory, positions of players and mobs in sight, and the
// result of the check before "Done"; those are always read from the game. Everything has a limit, and is thrown away when wrong.
const fs = require('fs')
const path = require('path')

const CONFIG = path.join(__dirname, '..', 'config')
const CACHE = path.join(__dirname, '..', 'cache')
const LIMITS = {
  resources: 40, perResource: 30, // kinds of blocks it remembers, places of each
  perStation: 20, // chests, crafting tables, furnaces
  playerBlocks: 20000, // blocks players placed; protection depends on them, so many
  orders: 100, // finished orders in orders.json
  plans: 200, planDays: 30, // plans of the agent; the one not used for the longest time goes first
  memo: 500
}

// ---------------------------------------------------------------- configuration
// in: bot name (its own profile when there is one, else the default profile) → out: metadata.json with account, owners,
// prefix and control.port of that profile. CLAUDEFLAYER_PORT, CLAUDEFLAYER_PREFIX and CLAUDEFLAYER_OWNERS=a,b win over the profile.
function loadConfig (botName = process.env.CLAUDEFLAYER_BOT) {
  const read = file => { try { return JSON.parse(fs.readFileSync(path.join(CONFIG, file), 'utf8')) } catch (e) { throw new Error(`${file}: ${e.message}`) } }
  const config = read('metadata.json')
  const own = botName && /^\w+$/.test(botName) && fs.existsSync(path.join(CONFIG, 'profiles', `${botName}.json`))
  const profile = read(`profiles/${own ? botName : config.defaultProfile}.json`)
  const owners = process.env.CLAUDEFLAYER_OWNERS ? process.env.CLAUDEFLAYER_OWNERS.split(',').map(s => s.trim()).filter(Boolean) : profile.owners
  delete config._description
  return {
    ...config,
    account: { username: botName || profile.username, auth: profile.auth },
    owners: owners || [],
    prefix: process.env.CLAUDEFLAYER_PREFIX || profile.prefix,
    control: { ...config.control, port: Number(process.env.CLAUDEFLAYER_PORT) || profile.port }
  }
}
// where a bot saves its data; CLAUDEFLAYER_CACHE: another folder instead of src/cache
const cacheDir = botName => path.join(process.env.CLAUDEFLAYER_CACHE || CACHE, botName)

// ---------------------------------------------------------------- memory of one server
// Writes are batched (3 s) and atomic (tmp file + rename).
function createMemory (file) {
  let d = {}
  try { d = JSON.parse(fs.readFileSync(file, 'utf8')) } catch {}
  const m = {
    places: d.places || {}, // name -> { x, y, z, owner, note }
    zones: d.zones || [], // { name, owner, min:[x,y,z], max:[x,y,z] } never dig/place inside (+margin)
    resources: d.resources || {}, // block name -> [[x,y,z], ...] last seen
    players: d.players || {}, // name -> { pos:[x,y,z], dim, seen: iso }
    bases: d.bases || {}, // player -> { pos:[x,y,z], at, objects: { chest: [[x,y,z]...], door: [...] ... }, full: { 'x,y,z': ms } }
    stations: d.stations || {}, // chest, crafting_table, furnace -> [[x,y,z], ...] seen, newest last
    dropped: d.dropped || [], // { item, count, player, pos:[x,y,z], at: iso } dropped by the bot, not picked up yet
    playerBlocks: new Set(d.playerBlocks || []), // "x,y,z" blocks players placed while the bot watched
    notes: d.notes || [],
    dangers: (d.dangers || []).filter(z => z.until > Date.now()), // { kind, pos:[x,y,z], r, until, cost } places it fell (water, holes), temporary
    route: d.route || null // { dim, entry:[x,y,z], cells:[[x,y,z], ...] } the staircase the bot went down (stairs in movement.js)
  }
  let timer = null
  m.flush = () => {
    clearTimeout(timer); timer = null
    const out = { places: m.places, bases: m.bases, zones: m.zones, resources: m.resources, stations: m.stations, players: m.players, dropped: m.dropped, notes: m.notes, dangers: m.dangers.filter(z => z.until > Date.now()), route: m.route, playerBlocks: [...m.playerBlocks].slice(-LIMITS.playerBlocks) }
    const text = JSON.stringify(out, null, 1).replace(/\[\s*(-?\d+),\s*(-?\d+),\s*(-?\d+)\s*\]/g, '[$1, $2, $3]')
    fs.writeFileSync(file + '.tmp', text)
    fs.renameSync(file + '.tmp', file)
  }
  // forget everything about this server
  m.clear = () => {
    clearTimeout(timer); timer = null
    Object.assign(m, { places: {}, bases: {}, zones: [], resources: {}, stations: {}, players: {}, dropped: [], notes: [], dangers: [], route: null })
    m.playerBlocks.clear()
    fs.rmSync(file, { force: true })
  }
  m.save = () => { if (!timer) timer = setTimeout(m.flush, 3000) }
  m.addZone = z => { m.zones = m.zones.filter(o => o.name !== z.name); m.zones.push(z); m.save() }
  m.zoneAt = (p, margin = 0) => m.zones.find(z =>
    p.x >= z.min[0] - margin && p.x <= z.max[0] + margin &&
    p.y >= z.min[1] - margin && p.y <= z.max[1] + margin &&
    p.z >= z.min[2] - margin && p.z <= z.max[2] + margin)
  m.addResource = (name, positions) => {
    const keep = new Map((m.resources[name] || []).map(p => [p.join(','), p]))
    for (const p of positions) keep.set(`${p.x},${p.y},${p.z}`, [p.x, p.y, p.z])
    delete m.resources[name] // the last one used is the last one to be thrown away
    m.resources[name] = [...keep.values()].slice(-LIMITS.perResource)
    const names = Object.keys(m.resources)
    for (const n of names.slice(0, Math.max(0, names.length - LIMITS.resources))) delete m.resources[n]
    m.save()
  }
  // it is not there any more: never go there again
  m.forgetResource = (name, p) => { const l = m.resources[name]; if (l) { m.resources[name] = l.filter(q => q[0] !== p.x || q[1] !== p.y || q[2] !== p.z); m.save() } }
  m.addStation = (kind, p) => {
    const l = (m.stations[kind] || []).filter(q => q[0] !== p.x || q[1] !== p.y || q[2] !== p.z)
    m.stations[kind] = [...l, [p.x, p.y, p.z]].slice(-LIMITS.perStation); m.save()
  }
  m.forgetStation = (kind, p) => { m.stations[kind] = (m.stations[kind] || []).filter(q => q[0] !== p.x || q[1] !== p.y || q[2] !== p.z); m.save() }
  m.rememberPlayers = bot => {
    let moved = false
    for (const p of Object.values(bot.players)) {
      if (!p.entity || p.username === bot.username) continue
      const e = p.entity.position
      const pos = [Math.floor(e.x), Math.floor(e.y), Math.floor(e.z)]
      const old = m.players[p.username]
      if (!old || String(old.pos) !== String(pos)) moved = true
      m.players[p.username] = { pos, dim: bot.game.dimension, seen: new Date().toISOString() }
    }
    if (moved) m.save()
  }
  // a danger zone (fell into water / down a hole here): avoided by paths until it expires
  // wet: the zone counts only on water and its edge (a pond): the way around it stays cheap
  m.addDanger = ({ kind, pos, r, minutes, cost, wet = false }) => {
    const now = Date.now()
    m.dangers = m.dangers.filter(z => z.until > now && !(z.kind === kind && Math.hypot(z.pos[0] - pos[0], z.pos[1] - pos[1], z.pos[2] - pos[2]) < 1))
    m.dangers.push({ kind, pos, r, cost, wet, until: now + minutes * 60000 })
    m.dangers = m.dangers.slice(-50)
    m.save()
  }
  // path cost of a step at p: the zone's cost inside an active zone, else 0. wetAt(p): is p water or its edge (wet zones)
  m.dangerCost = (p, wetAt = null) => {
    let c = 0
    const now = Date.now()
    for (const z of m.dangers) {
      if (z.until > now && Math.abs(p.x - z.pos[0]) <= z.r && Math.abs(p.y - z.pos[1]) <= z.r + 1 && Math.abs(p.z - z.pos[2]) <= z.r && (!z.wet || (wetAt && wetAt(p)))) c = Math.max(c, z.cost)
    }
    return c
  }
  m.addDrop = drop => { m.dropped.push(drop); m.dropped = m.dropped.slice(-30); m.save(); return drop }
  m.removeDrop = drop => { if (m.dropped.includes(drop)) { m.dropped = m.dropped.filter(o => o !== drop); m.save() } }
  // somebody picked up an item: forget the drop it belongs to
  m.pickedUp = (item, p) => m.removeDrop(m.dropped.find(o => o.item === item && Math.hypot(o.pos[0] - p.x, o.pos[1] - p.y, o.pos[2] - p.z) < 4))
  return m
}

// ---------------------------------------------------------------- small files, written whole
function jsonFile (file, empty) {
  let data = empty
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')) } catch {}
  let timer = null
  const flush = () => {
    clearTimeout(timer); timer = null
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file + '.tmp', JSON.stringify(data, null, 1)); fs.renameSync(file + '.tmp', file)
  }
  return { data, flush, save: () => { if (!timer) timer = setTimeout(flush, 1000) } }
}

// ---------------------------------------------------------------- orders: the ID counter, and what each ID was
// The ID only ever grows, also over restarts. An entry: { id, player, text, by, steps, check, state, sec, at }
function createOrderLog (file) {
  const f = jsonFile(file, { last: 0, orders: [] })
  return {
    nextId: () => { f.data.last++; f.save(); return f.data.last },
    put: entry => {
      f.data.orders = [...f.data.orders.filter(o => o.id !== entry.id), entry].slice(-LIMITS.orders); f.save()
    },
    get: id => f.data.orders.find(o => o.id === Number(id)),
    recent: (n = 10) => f.data.orders.slice(-n),
    flush: f.flush
  }
}

// ---------------------------------------------------------------- plans that worked
// The key is the text of the order, so the same words get the same plan. Only saved after its check passed; thrown away the
// first time it fails, when it was not used for `planDays`, or when the commands changed (`version`).
function createPlanCache (file, version) {
  const f = jsonFile(file, { version, plans: {} })
  if (f.data.version !== version) Object.assign(f.data, { version, plans: {} })
  const key = text => String(text).toLowerCase().replace(/[^\p{L}\p{N}_ -]+/gu, ' ').replace(/\s+/g, ' ').trim()
  const swap = (x, from, to) => JSON.parse(JSON.stringify(x).split(JSON.stringify(from)).join(JSON.stringify(to)))
  const old = Date.now() - LIMITS.planDays * 86400000
  for (const [k, p] of Object.entries(f.data.plans)) if (p.used < old) delete f.data.plans[k]
  return {
    // → { steps, check } for this player, or null
    get: (text, player) => {
      const p = f.data.plans[key(text)]
      if (!p) return null
      p.used = Date.now(); p.times++; f.save()
      return swap({ steps: p.steps, check: p.check }, '{player}', player)
    },
    // a plan with coordinates the player did not say belongs to that one moment
    put: (text, player, { steps, check }) => {
      if (/"(x|y|z|blocks)":/.test(JSON.stringify(steps)) && !/-?\d+[ ,]+-?\d+/.test(text)) return false
      const all = f.data.plans; const k = key(text)
      all[k] = { ...swap({ steps, check }, player, '{player}'), used: Date.now(), times: 0 }
      const keys = Object.keys(all).sort((a, b) => all[a].used - all[b].used)
      for (const o of keys.slice(0, Math.max(0, keys.length - LIMITS.plans))) delete all[o]
      f.save(); return true
    },
    drop: text => { if (f.data.plans[key(text)]) { delete f.data.plans[key(text)]; f.save() } },
    size: () => Object.keys(f.data.plans).length,
    flush: f.flush
  }
}

// in: how many answers to keep → out: (key, make) → the answer, made only the first time; .clear() on a new Minecraft version
function createMemo (max = LIMITS.memo) {
  const kept = new Map()
  const memo = (key, make) => {
    if (kept.has(key)) return kept.get(key)
    const v = make(); kept.set(key, v)
    if (kept.size > max) kept.delete(kept.keys().next().value)
    return v
  }
  memo.clear = () => kept.clear()
  return memo
}

// ---------------------------------------------------------------- one folder per server
// (":" is not allowed in Windows file names, so localhost:8888 becomes localhost_8888.)
function createWorlds (cacheDir) {
  const folderName = (host, port) => {
    host = String(host).toLowerCase()
    if (host === '127.0.0.1' || host === '::1') host = 'localhost' // same machine, same folder
    return `${host.replace(/[^a-z0-9.-]/g, '_')}_${port}`
  }
  const list = () => fs.readdirSync(cacheDir, { withFileTypes: true }).filter(d => d.isDirectory() && /_\d+$/.test(d.name)).map(d => d.name)
  return {
    folderName,
    list,
    dir: name => path.join(cacheDir, name),
    // "localhost:8888" or "localhost_8888" → an existing folder name; anything else is refused,
    // so a delete can never reach outside the server folders
    find: text => {
      const m = /^(.+)[:_](\d+)$/.exec(String(text).trim())
      const name = m && folderName(m[1], m[2])
      if (!name || !list().includes(name)) throw new Error(`no saved data for "${text}". Known: ${list().join(', ') || 'none'}`)
      return name
    },
    remove: name => fs.rmSync(path.join(cacheDir, name), { recursive: true, force: true })
  }
}

// ---------------------------------------------------------------- settings of one server
// { "<task>": { "<setting>": value } }, created from src/config/server-settings.json on the first visit.
// "max" = as far as this server shows the world (its view distance, in blocks).
function createServerSettings (file, templateFile) {
  const read = f => JSON.parse(fs.readFileSync(f, 'utf8'))
  return {
    // → { created, values }; throws when settings.json is not valid JSON
    load: maxBlocks => {
      const created = !fs.existsSync(file)
      if (created) fs.copyFileSync(templateFile, file)
      const values = read(file)
      delete values._description
      for (const task of Object.values(values)) {
        for (const k of Object.keys(task)) if (task[k] === 'max') task[k] = maxBlocks
      }
      return { created, values }
    }
  }
}

// ---------------------------------------------------------------- tuning
// tuning.js, plus the movement settings, which stand in movement.js
function createTuning (file = path.join(CONFIG, 'tuning.js'), movement = path.join(__dirname, 'movement.js')) {
  const load = () => ({ ...require(file), movement: require(movement).settings })
  let values = load()
  let overrides = {} // task → settings of the current server
  let merged = {} // task → values + overrides, built when first asked for
  const known = name => { if (!values[name]) throw new Error(`no task "${name}" in tuning.js`) }
  const opt = name => { known(name); return merged[name] || (merged[name] = { ...values[name], ...overrides[name] }) }
  const reload = () => { // a broken edit keeps the previous values
    const id = require.resolve(file); const old = require.cache[id]
    delete require.cache[id]
    try { values = load(); merged = {} } catch (e) { require.cache[id] = old; throw e }
  }
  return {
    opt,
    reload,
    setOverrides: o => { for (const n of Object.keys(o)) known(n); overrides = o; merged = {} },
    // values for mining one block type: mining's own, overridden by the task whose `blocks` matches
    forBlock: block => {
      const special = Object.keys(values).find(n => n !== 'mining' && values[n].blocks && values[n].blocks.test(block))
      return { ...opt('mining'), ...(special ? opt(special) : {}) }
    },
    // calls onChange(error) whenever the file changes on disk
    watch: onChange => fs.watchFile(file, { interval: 2000 }, () => { try { reload(); onChange() } catch (e) { onChange(e) } })
  }
}

module.exports = { LIMITS, loadConfig, cacheDir, createMemory, createOrderLog, createPlanCache, createMemo, createWorlds, createServerSettings, createTuning }
