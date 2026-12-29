'use strict'
// Connects the bot to the server, watches the connection and reconnects. Rules: src/config/metadata.json `reconnect`
// (onKick, maxAttempts); the pause between attempts doubles from 5 to 60 seconds; an unsupported version is never retried.
const engine = require('./engine')

const VIEW_CHUNKS = 32 // ask for the most Minecraft allows; the server sends what it permits

// in: ctx (src/main.js), server { host, port, version }, its name, the bot's name, the settings of this server
module.exports = function createConnection (ctx, { server, serverName, username, serverSettings }) {
  const { log } = ctx
  let bot = null
  let spawned = false
  let timers = []
  let reconnectDelay = 5000
  let reconnectAttempts = 0
  let joins = 0
  let noReconnect = false
  const safe = fn => { try { const p = fn(); if (p && p.catch) p.catch(e => log('error', e.message)) } catch (e) { log('error', e.message) } }

  // ---------------------------------------------------------------- connecting
  async function start () {
    noReconnect = false
    let version = server.version
    if (!version || version === 'auto') { // asked on every connect: the server may have been updated
      try {
        const found = await engine.detect(server)
        version = found.version
        log('version', `the server runs ${found.name}, joining with ${version}`)
      } catch (e) {
        if (e.unsupported) noReconnect = true // trying again cannot help
        log(e.unsupported ? 'unsupported' : 'error', e.message || e.code || String(e), !!e.unsupported)
        return onEnd(e.unsupported ? 'unsupported version' : 'no connection')
      }
      if (noReconnect) return // quit was used meanwhile
    }
    bot = engine.createBot({ host: server.host, port: server.port, version, username, auth: ctx.config.account.auth, viewDistance: VIEW_CHUNKS })
    bot.once('spawn', onFirstSpawn)
    bot.on('chat', (u, m) => ctx.policies.onChat(ctx, u, m, false))
    bot.on('whisper', (u, m) => ctx.policies.onChat(ctx, u, m, true))
    bot.on('entityHurt', e => ctx.onHurt(e))
    bot.on('path_update', r => ctx.onPath(r))
    bot.on('blockUpdate', (a, b) => ctx.onBlockUpdate(a, b))
    bot.on('blockPlaced', (a, b) => ctx.onPlaced(a, b))
    bot._client.on('collect', p => { // before the engine: the packet says how many
      const who = bot.entities[p.collectorEntityId]; const what = bot.entities[p.collectedEntityId]
      const it = what && what.getDroppedItem && what.getDroppedItem()
      if (it && who && who.username) ctx.tally.onPickup(who.username, it.name, p.pickupItemCount || it.count)
    })
    for (const event of ['mount', 'dismount']) bot.on(event, () => ctx.boats.sit(bot))
    bot.on('entityMoved', e => { if (e === bot.vehicle) ctx.boats.sit(bot) })
    bot.on('entityDead', e => ctx.tally.onDead(e))
    bot.on('playerCollect', (collector, what) => {
      if (collector === bot.entity) ctx.scheduleArmor()
      const it = what && what.getDroppedItem && what.getDroppedItem()
      if (it) ctx.memory.pickedUp(it.name, what.position)
    })
    bot.on('death', () => { log('death', `died at ${ctx.pos()}`); ctx.orders.interrupt('died') })
    bot.on('kicked', r => {
      if (!ctx.config.reconnect.onKick) noReconnect = true
      log('kicked', typeof r === 'string' ? r : JSON.stringify(r), true)
    })
    bot.on('error', e => log('error', e.message, spawned))
    bot.on('end', onEnd)
  }

  // this server's own settings; "max" becomes its view distance in blocks
  function applyServerSettings () {
    const maxBlocks = Math.min(bot.game.serverViewDistance || 10, VIEW_CHUNKS) * 16
    try {
      const { created, values } = serverSettings.load(maxBlocks)
      ctx.tuning.setOverrides(values)
      log('settings', `${created ? 'created' : 'loaded'} settings.json of ${ctx.worldName}; max = ${maxBlocks} blocks`)
    } catch (e) { log('error', `settings.json of ${ctx.worldName} not applied: ${e.message}`) }
  }
  function onFirstSpawn () {
    spawned = true; reconnectDelay = 5000; reconnectAttempts = 0
    const place = bot.placeBlock // also the pathfinder's
    bot.placeBlock = (ref, face) => { if (ref && bot.heldItem) ctx.placing(ref.position.plus(face), bot.heldItem.name); return place(ref, face) }
    applyServerSettings()
    ctx.memo.clear() // another Minecraft version may have other recipes
    ctx.orders.setMoves()
    bot.pathfinder.thinkTimeout = ctx.opt('movement').thinkTimeoutMs
    ctx.touch()
    timers.push(setInterval(() => safe(ctx.dangerTick), 250))
    timers.push(setInterval(() => safe(ctx.idle.tick), 500))
    timers.push(setInterval(() => safe(ctx.boats.tick), 250))
    timers.push(setInterval(() => safe(() => ctx.memory.rememberPlayers(bot)), 2000))
    timers.push(setInterval(ctx.pumpChat, ctx.config.chat.minIntervalMs))
    setTimeout(ctx.scheduleArmor, 2000)
    ctx.orders.next() // orders that waited for the connection
    log('spawn', `joined ${serverName} as ${bot.username} (MC ${bot.version}) at ${ctx.pos()}`, joins++ > 0) // the first join is reported by start.js
  }

  // ---------------------------------------------------------------- the connection ended: reconnect or give up
  function onEnd (reason) {
    timers.forEach(clearInterval); timers = []
    const was = spawned
    const { maxAttempts } = ctx.config.reconnect
    spawned = false
    ctx.orders.interrupt('disconnected')
    if (noReconnect || reconnectAttempts >= maxAttempts) ctx.orders.stopAll('disconnected') // else they go on after the reconnect
    if (noReconnect) { log('disconnected', `${reason}; staying offline (use the connect command)`, was); return }
    if (++reconnectAttempts > maxAttempts) { log('disconnected', `${reason}; gave up after ${maxAttempts} attempts`, true); return }
    log('disconnected', `${reason}; reconnecting in ${reconnectDelay / 1000}s`, was)
    setTimeout(start, reconnectDelay)
    reconnectDelay = Math.min(reconnectDelay * 2, 60000)
  }
  // ends the process
  function shutdown () {
    noReconnect = true
    for (const kept of [ctx.memory, ctx.orderLog, ctx.plans]) try { kept.flush() } catch {}
    try { bot && bot.quit() } catch {}
    setTimeout(() => process.exit(0), 300)
  }

  return {
    get bot () { return bot },
    spawned: () => spawned,
    start,
    shutdown,
    applyServerSettings,
    quit: () => { noReconnect = true; if (bot) bot.quit('bye') },
    connect: () => { if (spawned) return 'already connected'; reconnectAttempts = 0; start(); return 'connecting' },
    status: () => `${spawned ? 'connected' : 'offline'} to ${serverName} (${server.host}:${server.port})`
  }
}
