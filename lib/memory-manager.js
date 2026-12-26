'use strict'
// Memory manager: loads, updates and saves cache/<host>_<port>/memory.json (one data file per server): places, protected zones, resources, last-seen players,
// items the bot dropped, player-placed blocks and notes. Writes are batched (3 s) and atomic (tmp file + rename).
const fs = require('fs')

module.exports = function createMemory (file) {
  let d = {}
  try { d = JSON.parse(fs.readFileSync(file, 'utf8')) } catch {}
  const m = {
    places: d.places || {}, // name -> { x, y, z, owner, note }
    zones: d.zones || [], // { name, owner, min:[x,y,z], max:[x,y,z] } never dig/place inside (+margin)
    resources: d.resources || {}, // block name -> [[x,y,z], ...] last seen
    players: d.players || {}, // name -> { pos:[x,y,z], dim, seen: iso }
    bases: d.bases || {}, // player -> { pos:[x,y,z], at, objects: { chest: [[x,y,z]...], door: [...] ... }, full: { 'x,y,z': ms } }
    dropped: d.dropped || [], // { item, count, player, pos:[x,y,z], at: iso } dropped by the bot, not picked up yet
    playerBlocks: new Set(d.playerBlocks || []), // "x,y,z" blocks players placed while the bot watched
    notes: d.notes || [],
    dangers: (d.dangers || []).filter(z => z.until > Date.now()), // { kind, pos:[x,y,z], r, until, cost } places it fell (water, holes), temporary
    route: d.route || null // { dim, entry:[x,y,z], cells:[[x,y,z], ...] } the staircase the bot went down (lib/stairs.js)
  }
  let timer = null
  m.flush = () => {
    clearTimeout(timer); timer = null
    const out = { places: m.places, bases: m.bases, zones: m.zones, resources: m.resources, players: m.players, dropped: m.dropped, notes: m.notes, dangers: m.dangers.filter(z => z.until > Date.now()), route: m.route, playerBlocks: [...m.playerBlocks].slice(-20000) }
    const text = JSON.stringify(out, null, 1).replace(/\[\s*(-?\d+),\s*(-?\d+),\s*(-?\d+)\s*\]/g, '[$1, $2, $3]')
    fs.writeFileSync(file + '.tmp', text)
    fs.renameSync(file + '.tmp', file)
  }
  // forget everything about this server
  m.clear = () => {
    clearTimeout(timer); timer = null
    Object.assign(m, { places: {}, bases: {}, zones: [], resources: {}, players: {}, dropped: [], notes: [], dangers: [], route: null })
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
    m.resources[name] = [...keep.values()].slice(-30)
    m.save()
  }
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
