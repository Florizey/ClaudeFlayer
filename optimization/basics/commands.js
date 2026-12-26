'use strict'
// Talking to players, the order itself, looking around, raw controls.
// Help: settings.js. Apply edits with `ctl.js reload`.
module.exports = function (ctx, actions) {
  const { goals, Vec3, sleep } = ctx
  const { B, v } = actions

  return {
    // may take time; cancelled by stop, paused by reflexes
    tasks: {
      async eval ({ code }, token) {
        if (!ctx.config.control.allowEval) throw new Error('eval disabled (config control.allowEval)')
        const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor
        const out = await new AsyncFunction('bot', 'ctx', 'goals', 'Vec3', 'sleep', 'token', code)(B(), ctx, goals, Vec3, sleep, token)
        return out === undefined ? 'ok' : String(typeof out === 'object' ? JSON.stringify(out) : out).slice(0, 2000)
      }
    },
    // answer immediately
    instant: {
      state: () => ctx.stateText(),
      nearby: ({ radius }) => ctx.nearbyText(radius),
      say: args => {
        if (args.msg === 'unknown' && ctx.smalltalk().lecture(ctx.orderWords())) args = { text: ctx.smalltalk().professor(), over: true }
        else if (args.msg === 'unknown') args = { ...args, msg: ctx.offContext() } // a question or something else
        const out = args.msg ? ctx.template(args.msg, args) : args.text
        if (out == null) throw new Error(`unknown message key "${args.msg}". Keys: ${Object.keys(ctx.config.messages).join(', ')}`)
        ctx.say(out)
        if ((args.msg === 'unknown' || args.over || args.msg === 'outOfContext') && ctx.openQuestion()) { ctx.closeQuestion(); return 'sent; the order goes on' }
        if (['ok', 'understood'].includes(args.msg)) ctx.acked()
        const to = args.to || ctx.orderPlayer()
        if (to && ['confirm', 'protected'].includes(args.msg)) ctx.setAwaitConfirm(to, args.msg)
        // a question to the player: keep the order and let that player answer without being told "busy"
        if (to && ['confirm', 'protected', 'need', 'needTool'].includes(args.msg)) ctx.setAwaitReply(to)
        // the order is over: free the bot for other players at once
        if (['harm', 'unknown', 'outOfContext', 'cant', 'notFound', 'done'].includes(args.msg) || args.over) ctx.endOrder(`said ${args.msg || 'a joke'}`)
        return 'sent'
      },
      // small talk: a playful line of Claude; the length limit is checked here
      reply: ({ text }) => {
        const { words, MAX_WORDS } = ctx.smalltalk()
        const n = words(text ?? '')
        if (!n || n > MAX_WORDS) throw new Error(`${n} words; a reply has 1 to ${MAX_WORDS}`)
        ctx.say(text)
        if (ctx.openQuestion()) { ctx.closeQuestion(); return 'sent; the order goes on' }
        ctx.endOrder('small talk')
        return 'sent'
      },
      // a question about the game or the bot's work. Asked during an order: the order goes on; else the question was the order
      answer: ({ text }) => {
        const max = ctx.opt('basics').answerMax
        text = String(text ?? '').trim()
        if (!text || text.length > max) throw new Error(`${text.length} characters; an answer has 1 to ${max}`)
        ctx.say(text)
        if (ctx.openQuestion()) { ctx.closeQuestion(); return 'sent; the order goes on' }
        ctx.endOrder('answered')
        return 'sent'
      },
      chat: ({ text }) => { ctx.say(text); return 'sent' },
      // current order (whose task the bot is working on); free = the order is finished, accept new ones
      order: () => ctx.orderText(),
      free: () => { ctx.endOrder('freed by Claude'); return 'free' },
      // a player's stop: stop everything and stay put (no idle following) until the next order
      stop: () => { ctx.stopAll('stop command', true); return 'stopped; idle paused until next order' },
      // right-click a block within reach (door, lever, button)
      use: async ({ x, y, z }) => {
        const b = B().blockAt(v(x, y, z))
        if (!b) throw new Error('not loaded')
        await B().activateBlock(b); await sleep(300)
        return `${b.name} ${JSON.stringify(B().blockAt(b.position).getProperties())}`
      },
      // raw keys: face=north|south|east|west keys=forward,jump,sprint ms=800
      press: async ({ keys = 'forward', ms = 800, face }) => {
        const YAW = { north: 0, west: Math.PI / 2, south: Math.PI, east: -Math.PI / 2 }
        if (face !== undefined) { if (!(face in YAW)) throw new Error('face: north/south/east/west'); await B().look(YAW[face], 0, true) }
        const list = String(keys).split(',').map(k => k.trim())
        ctx.touch()
        for (const k of list) B().setControlState(k, true)
        await sleep(Math.min(ms, 5000))
        for (const k of list) B().setControlState(k, false)
        await sleep(300)
        return `at ${ctx.pos()} facing ${ctx.facing()}`
      },
      playbooks: () => ctx.optimization.names().map(n => ctx.optimization.get(n).about).join('\n'),
      playbook: ({ name }) => { const b = ctx.optimization.get(name); return b.guide }
    }
  }
}
