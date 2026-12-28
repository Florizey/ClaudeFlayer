'use strict'
// Writes down what a bot does, for every order, also those that work: where it is, its ways, what it picks up, throws and digs, and
// who is hurt by what. run.js loads it into every bot; it changes nothing. Read it with: node tests/training/report.js show <label> <id>
// One line each: <time in ms> <WHAT> ...   in results/work/<label>/<name>.trace
const fs = require('fs')
const Module = require('module')

const EVERY = 500 // ms between two positions, and only while it moves
if (process.env.TRAIN_TRACE && /main\.js$/.test(process.argv[1] || '')) {
  const load = Module._load; let done = false
  Module._load = function (name, ...rest) {
    const m = load.call(this, name, ...rest)
    if (name === 'mineflayer' && !done && m.createBot) { done = true; const create = m.createBot; m.createBot = o => { const bot = create(o); bot.once('spawn', () => { try { watch(bot) } catch (e) { console.log(`[training] not recorded: ${e.message}`) } }); return bot } }
    return m
  }
}
function watch (bot) {
  const file = `${process.env.TRAIN_TRACE}/${process.argv[4]}.trace`; let lines = []
  const flush = () => { if (lines.length) { const l = lines; lines = []; fs.appendFileSync(file, l.join('\n') + '\n') } }
  setInterval(flush, 1000).unref(); process.on('exit', flush)
  const w = text => lines.push(`${Date.now()} ${text}`)
  const at = p => p ? `${p.x.toFixed(1)},${p.y.toFixed(1)},${p.z.toFixed(1)}` : '?'
  const name = e => !e ? 'nobody' : e === bot.entity ? 'me' : e.username || e.name
  const block = p => (bot.blockAt(p) || {}).name
  const types = Object.values(((bot.registry.loginPacket || {}).dimensionCodec || {})['minecraft:damage_type'] || {}).find(Array.isArray) || []

  let last = 0; let was = ''
  bot.on('physicsTick', () => {
    if (Date.now() - last < EVERY) return
    const e = bot.entity; const keys = ['forward', 'back', 'left', 'right', 'jump', 'sneak'].filter(k => bot.getControlState(k)).join('+')
    const now = `${at(e.position)} ${keys}`; if (now === was) return
    last = Date.now(); was = now
    w(`AT ${at(e.position)}${e.onGround ? '' : ' air'}${e.isInWater ? ' water' : ''} yaw ${e.yaw.toFixed(1)} ${keys}`)
  })
  let way = ''
  bot.on('path_update', r => { const now = `${r.status} ${r.path.length} points ${r.path.slice(0, 4).map(p => at(p) + (p.toBreak && p.toBreak.length ? ' dig' : '') + (p.toPlace && p.toPlace.length ? ' place' : '')).join(' > ')}`; if (now !== way) w(`WAY ${way = now}`) })
  bot.on('path_reset', why => w(`WAY dropped: ${why}`))
  bot.on('goal_updated', g => w(`GOAL ${g ? `${g.constructor.name} ${[g.x, g.y, g.z].filter(n => n !== undefined).join(',')}` : 'none'}`))
  bot.on('forcedMove', () => w(`MOVED by the server to ${at(bot.entity.position)}`))
  bot.on('diggingCompleted', b => w(`DUG ${b.name} at ${at(b.position)}`))
  bot.on('blockPlaced', (a, b) => w(`PLACED ${b && b.name} at ${at(b && b.position)}`))
  bot._client.on('collect', p => { const what = bot.entities[p.collectedEntityId]; const it = what && what.getDroppedItem && what.getDroppedItem(); w(`PICKED UP by ${name(bot.entities[p.collectorEntityId])}: ${p.pickupItemCount} ${it ? it.name : '?'} at ${at(what && what.position)}`) })
  let throwing = false // tossStack may use toss
  for (const k of ['toss', 'tossStack']) if (bot[k]) { const f = bot[k]; bot[k] = async function (...a) { const own = !throwing; if (own) { throwing = true; w(`THROWS ${k === 'toss' ? `${a[2] || 1} ${(bot.registry.items[a[0]] || {}).name}` : `${a[0].count} ${a[0].name}`}`) } try { return await f.apply(this, a) } finally { if (own) throwing = false } } }
  let hp = bot.health
  bot.on('health', () => { if (bot.health !== hp) w(`HEALTH ${hp} -> ${bot.health}, food ${bot.food}`); hp = bot.health })
  bot._client.on('damage_event', d => { // cause ids are one higher, 0: nobody
    const e = bot.entities[d.entityId]; if (!e || !e.position || (e !== bot.entity && e.type !== 'player')) return
    w(`HURT ${name(e)} by ${(types[d.sourceTypeId] || {}).key || `type ${d.sourceTypeId}`} from ${name(d.sourceCauseId ? bot.entities[d.sourceCauseId - 1] : null)} at ${at(e.position)} in ${block(e.position)}, ${block(e.position.offset(0, 1, 0))}`)
  })
}
