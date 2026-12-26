'use strict'
// Digs one block and makes sure it is really gone. bot.dig is done as soon as its own time is over, without asking the
// server: the server may put the block back (hit too early, still sliding or falling), and other code may interrupt it.
// in: block, token → out: nothing, the block is gone. Throws when the server keeps refusing it. Tuning: mining settings `dig`.
module.exports = function (ctx, S) {
  const { sleep, check, log } = ctx
  const FALLS = /sand$|gravel$|concrete_powder$/
  const solid = b => !!b && b.boundingBox !== 'empty'

  // what the server says about the block: its answer, or what the bot sees when no answer comes
  function answer (pos, ms) {
    const bot = ctx.bot; const event = `blockUpdate:${pos}`
    return new Promise(resolve => {
      const done = b => { clearTimeout(timer); bot.removeListener(event, onUpdate); resolve(b) }
      const onUpdate = (old, now) => { if (now) done(now) }
      const timer = setTimeout(() => done(bot.blockAt(pos)), ms)
      bot.on(event, onUpdate)
    })
  }

  return async function digSure (block, token) {
    const bot = ctx.bot; const s = S('mining').dig; const pos = block.position
    for (let i = 1; ; i++) {
      for (let t = 0; t < s.standStillMs && bot.entity.onGround === false && !bot.entity.isInWater; t += 50) await sleep(50) // in the air digging takes five times as long
      check(token)
      const now = bot.blockAt(pos)
      if (i > 1 && !solid(now)) return
      const tool = bot.pathfinder.bestHarvestTool(now || block)
      if (tool) await bot.equip(tool, 'hand')
      check(token)
      ctx.digging(block)
      let why = 'the server put it back'
      try {
        await bot.dig(now || block, true)
        if (FALLS.test(block.name)) return // the next one falls into its place
        const left = await answer(pos, s.answerMs)
        if (!left || left.type !== block.type) return // gone, or something else fell into its place
      } catch (e) {
        check(token)
        if (!/aborted/i.test(e.message)) throw e
        why = 'interrupted'
      }
      check(token)
      log('dig', `${block.name} at ${pos.x},${pos.y},${pos.z} is still there (${why}), try ${i}/${s.tries}`)
      if (i >= s.tries) throw new Error(`${block.name} at ${pos.x},${pos.y},${pos.z} does not break`)
      while (ctx.isEating()) await sleep(200)
      await sleep(s.retryMs)
    }
  }
}
