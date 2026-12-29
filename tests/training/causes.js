'use strict'
// Why did an order fail? Reads what record.js and the bot's log wrote down about it and names the signs of trouble: pulled back by the
// server, no answer to a craft, long falls, standing still, slow digging, the same thing over and over. report.js groups the failures by them.
const fs = require('fs')
const path = require('path')

// from when on something counts as a sign
const LIMITS = {
  pulls: 8, // times the server put the bot back where it was. Each teleport of the scene is one too, but those come before the order
  near: 3, // further than this: a teleport, no correction
  fall: 6, // blocks, not into water
  gap: 3, still: 15, stillShare: 0.3, stillLeast: 20, // seconds without a step, a block dug or placed: a pause from `gap` on; one long pause, or so much of the order in all of them
  digs: 15, digGap: 12, slow: 12, // blocks a minute, while it digs; only with so many blocks dug
  same: 4, alike: 12, // the same line in the log, with the same place / with other numbers
  water: 0.35, waterLeast: 20 // share of the order in the water, and seconds
}
// the most telling first: the first that fits is the cause, the others are shown with it.
const ORDER = ['died', 'pulled back', 'no answer', 'fell', 'going round in circles', 'standing still', 'in the water', 'digs slowly']
const NOT_REPEATED = /\[(said|chat|plan|order|progress|check|instruction|answer|idle)\]|looking further|needs a pickaxe|ended: |resuming/ // normal to come back
const WAITS = /cooking|waiting|sleep|\[said\]|\[confirm\]|\[order\] #\d+ (done|failed|partial|cancelled)/ // stands still with good reason

// lines: [{ t, text }] of the log, trace: [{ t, text }] of the recording, both of this order → { numbers, signs: [{ sign, text }] }
function examine ({ log, trace, deaths = 0 }) {
  const first = log.find(l => /\[order\] #\d+ [^ ]+: /.test(l.text)); const from = first ? first.t : trace.length ? trace[0].t : 0
  const ends = log.filter(l => /\[order\] #\d+ (done|failed|partial|cancelled|declined)/.test(l.text)); const to = ends.length ? ends[ends.length - 1].t + 1000 : Math.max(from, ...log.slice(-1).map(l => l.t), ...trace.slice(-1).map(l => l.t))
  const L = log.filter(l => l.t >= from && l.t <= to); const T = trace.filter(l => l.t >= from && l.t <= to); const sec = Math.max(1, (to - from) / 1000)
  const signs = []; const sign = (name, text) => signs.push({ sign: name, text })
  const place = text => { const m = /(-?[\d.]+),(-?[\d.]+),(-?[\d.]+)/.exec(text); return m && m.slice(1).map(Number) }
  const before = t => { let r = ''; for (const l of L) { if (l.t > t + 999) break; if (!/\[(said|chat|plan)\]/.test(l.text)) r = l.text } return r.slice(0, 90) } // the log has whole seconds

  let pulls = 0; let firstPull = 0; let fall = 0; let fallAt = 0; let groundAt = 0; let wet = 0; let ground = null; let last = null; let lastAt = null; let hurtBy = ''; const deadBy = []
  const busy = [from]; const dug = []; const digging = new Set() // pauses that end with a block dug: it was at work on it
  for (const { t, text } of T) {
    if (/^AT /.test(text)) {
      const p = place(text); const air = / air/.test(text); const water = / water/.test(text)
      if (!last || p.some((v, i) => v !== last[i])) busy.push(t)
      if (water && lastAt) wet += Math.min(2000, t - lastAt)
      if (water) ground = null // a fall ends there without harm
      else if (!air) { if (ground && ground[1] - p[1] > fall) { fall = Math.round(ground[1] - p[1]); fallAt = groundAt } ground = p; groundAt = t } else if (ground && p[1] > ground[1]) { ground = p; groundAt = t }
      last = p; lastAt = t
    } else if (/^MOVED/.test(text)) {
      const p = place(text); if (last && p && Math.hypot(...p.map((v, i) => v - last[i])) <= LIMITS.near) { if (!pulls++) firstPull = t } else { ground = null; last = p }
    } else if (/^DIGS/.test(text)) busy.push(t)
    else if (/^DUG/.test(text)) { if (t - busy[busy.length - 1] <= LIMITS.digGap * 1000) digging.add(t); busy.push(t); dug.push(t) } else if (/^PLACED/.test(text)) busy.push(t)
    else if (/^HURT me/.test(text)) hurtBy = (/ by (?:minecraft:)?(\S+)(?: from (\S+))?/.exec(text) || []).slice(1).filter(x => x && x !== 'nobody').join(' from ')
    else if (/^HEALTH .* -> 0,/.test(text)) { deadBy.push(hurtBy || 'unknown'); ground = null }
  }
  busy.push(to)
  if (deaths > 0 || deadBy.length) sign('died', `by ${[...new Set(deadBy)].join(', ') || 'something that was not recorded'}`)
  if (pulls >= LIMITS.pulls) sign('pulled back', `${pulls} times by the server, first after: ${before(firstPull)}`)
  const silent = L.filter(l => /did not fire within timeout/.test(l.text)); if (silent.length) sign('no answer', `${silent.length} times from the server: ${silent[0].text.slice(0, 80)}`)
  if (fall >= LIMITS.fall) sign('fell', `${fall} blocks, after: ${before(fallAt)}`)

  const same = {}; const alike = {}
  for (const { text } of L) if (!NOT_REPEATED.test(text)) { same[text] = (same[text] || 0) + 1; const k = text.replace(/-?\d+(\.\d+)?/g, 'N'); alike[k] = (alike[k] || 0) + 1 }
  const most = o => Object.entries(o).sort((a, b) => b[1] - a[1])[0] || ['', 0]
  const [a, an] = most(same); const [b, bn] = most(alike); const loop = an >= LIMITS.same ? [a, an] : bn >= LIMITS.alike ? [b, bn] : null
  if (loop) sign('going round in circles', `${loop[1]} times: ${loop[0].slice(0, 90)}`)

  let still = 0; let longest = 0; let longAt = 0
  for (let i = 1; i < busy.length; i++) { const gap = (busy[i] - busy[i - 1]) / 1000; if (gap <= LIMITS.gap || digging.has(busy[i]) || WAITS.test(before(busy[i - 1]))) continue; still += gap; if (gap > longest) { longest = gap; longAt = busy[i - 1] } }
  if (longest >= LIMITS.still || (still >= LIMITS.stillLeast && still / sec >= LIMITS.stillShare)) sign('standing still', `${Math.round(still)} of ${Math.round(sec)} s, ${Math.round(longest)} s at once after: ${before(longAt)}`)
  if (wet / 1000 >= LIMITS.waterLeast && wet / 1000 / sec >= LIMITS.water) sign('in the water', `${Math.round(wet / 1000)} of ${Math.round(sec)} s`)
  let digs = 0; let digMs = 0; for (let i = 1; i < dug.length; i++) if (dug[i] - dug[i - 1] <= LIMITS.digGap * 1000) { digs++; digMs += dug[i] - dug[i - 1] }
  const speed = digs >= LIMITS.digs ? Math.round(60000 * digs / Math.max(1, digMs)) : null
  if (speed !== null && speed < LIMITS.slow) sign('digs slowly', `${speed} blocks a minute`)

  signs.sort((x, y) => ORDER.indexOf(x.sign) - ORDER.indexOf(y.sign))
  return { sec: Math.round(sec), pulls, fall, still: Math.round(still), speed, digs, digSec: Math.round(digMs / 1000), signs }
}

// all that was written down of one order: { log, trace, other } with the times in ms; null: not there any more
function recorded (r, dir) {
  const f = path.join(dir, `${r.by}.log`); if (!r.by || !fs.existsSync(f)) return null
  const day = new Date(r.from).toDateString(); const log = []; const trace = []
  for (const l of fs.readFileSync(f).subarray(r.logFrom, r.logTo).toString('utf8').split('\n')) {
    const m = /^(\d\d:\d\d:\d\d) (.*)/.exec(l); if (!m) continue
    let t = Date.parse(`${day} ${m[1]}`); if (t < r.from - 3600000) t += 86400000 // past midnight
    log.push({ t, text: m[2] })
  }
  const g = path.join(dir, `${r.by}.trace`)
  if (fs.existsSync(g)) for (const l of fs.readFileSync(g, 'utf8').split('\n')) { const i = l.indexOf(' '); const t = Number(l.slice(0, i)); if (t >= r.from && t <= r.to) trace.push({ t, text: l.slice(i + 1) }) }
  return { log, trace }
}
// result of an order → its signs, or null when nothing is recorded. The run saves them (r.signs), older results are read again
function signsOf (r, dir) {
  if (r.signs) return r.signs
  const rec = recorded(r, dir); return rec && examine({ ...rec, deaths: r.deaths })
}

// what it ended with, for failures without any sign: without places and numbers, so that the same ones come together
const ending = r => { const w = String(r.why || '').replace(/^world: |; world: .*|\(it said Done\)/g, '').replace(/#?-?\d+(\.\d+)?/g, 'N').replace(/\b(T\w+?[ab])\b/g, 'the player').trim(); return /^not finished/.test(w) ? 'too slow: still at work when the time was over' : w.slice(0, 80) || 'something is wrong in the world' }
// Orders of the scoring set stay closed: nobody may tune on their failures, so only how many there are
const isScore = r => /^score/.test(r.id)
// → [{ cause, list: [{ r, signs }] }], the biggest group first
function groups (all, dirOf) {
  const g = {}
  for (const r of all) if (!r.ok && !r.broke && !isScore(r)) { const s = signsOf(r, dirOf(r)); const cause = s && s.signs.length ? s.signs[0].sign : `no sign; ${ending(r)}`; (g[cause] = g[cause] || []).push({ r, s }) }
  return Object.entries(g).map(([cause, list]) => ({ cause, list })).sort((a, b) => b.list.length - a.list.length)
}
// the whole text for a run: numbers over all orders, then the failures by cause, then trouble in orders that worked all the same
function text (all, dirOf) {
  const open = all.filter(r => !r.broke && !isScore(r)); const closed = all.filter(r => !r.broke && isScore(r) && !r.ok).length
  const seen = open.map(r => ({ r, s: signsOf(r, dirOf(r)) })).filter(x => x.s); const out = []
  if (closed) out.push(`${closed} scoring orders failed; their causes are not shown: nothing is tuned on them`)
  if (!open.length) return out.join('\n')
  if (!seen.length) return [...out, 'causes: nothing is recorded any more'].join('\n')
  const sum = f => seen.reduce((n, x) => n + (f(x.s) || 0), 0); const digSec = sum(s => s.speed === null ? 0 : s.digSec)
  out.push(`signs in ${seen.length} orders: standing still ${Math.round(100 * sum(s => s.still) / Math.max(1, sum(s => s.sec)))} % | digging ${digSec ? `${Math.round(60 * sum(s => s.speed === null ? 0 : s.digs) / digSec)} blocks/min` : '-'} | pulled back by the server ${sum(s => s.pulls)} times in ${seen.filter(x => x.s.pulls >= LIMITS.pulls).length} orders | longest fall ${Math.max(...seen.map(x => x.s.fall))}`)
  for (const { cause, list } of groups(open, dirOf)) {
    out.push(`\n${list.length} × ${cause}`)
    for (const { r, s } of list) out.push(`  ${r.id} (${r.kind}, ${Math.round(r.sec)} s) ${s && s.signs.length ? s.signs.map((x, i) => i ? `${x.sign}: ${x.text}` : x.text).join(' | ') : r.why.slice(0, 160)}`)
  }
  const quiet = {}; for (const { r, s } of seen) if (r.ok) for (const x of s.signs) (quiet[x.sign] = quiet[x.sign] || []).push(`${r.id}: ${x.text}`)
  if (Object.keys(quiet).length) out.push('\nin orders that worked all the same:', ...Object.entries(quiet).sort((a, b) => b[1].length - a[1].length).map(([k, l]) => `  ${l.length} × ${k}, e.g. ${l[0].slice(0, 150)}`))
  return out.join('\n')
}
// one short line for todo.md
const short = (r, dir) => { if (isScore(r)) return ''; const s = signsOf(r, dir); return s && s.signs.length ? `${s.signs[0].sign} ${s.signs[0].text}` : '' }

module.exports = { LIMITS, examine, recorded, signsOf, groups, text, short, isScore }
