'use strict'
// Everything about orders, from the moment the filter lets one in until it is done. in: ctx (src/main.js) → out: see the end.
//   dialog       questions to players and their answers, one at a time per player
//   queue        every order gets an ID; up to orders.queueMax wait here, one is worked on. The others are planned meanwhile
//   planning     simple orders by code (commands.js), known ones from the cache, the rest by the agent (`plan id= steps=`)
//   working      runs the steps, checks the result with the check of that ID, repairs; asks the agent again only when stuck
//   task runner  one task at a time; a reflex pauses it and resumes it afterwards
//   commands     what the agent sends (POST /cmd)
// An order: { id, player, text, state, by, steps, check, ... }. state: confirm → planning → planned → running → (problem) → end.
module.exports = function createOrders (ctx) {
  const { log, say, template, sleep } = ctx
  const MSG = () => ctx.config.messages
  const ORD = () => ctx.config.orders
  const queue = [] // accepted orders, the first one is worked on
  const waiting = new Set() // orders whose player still has to say yes
  const questions = new Map() // id → { id, player, text, until }: questions for the agent; they never wait in the queue
  let current = null // the order being worked on
  let blockedUntil = 0 // after a stop or cancel: late commands of the agent without an ID are refused
  let lastOrderPlayer = null // whom the bot goes back to when it is free
  const alive = o => !o.ended

  // ================================================================ dialog
  const dialog = [] // { player, kind: 'yesNo'|'text', msg, until, answer }
  const openFor = player => dialog.find(q => q.player === player && q.until < Infinity && q.answer === null)
  // in: who, message key → out: 'yes', 'no', or the text; null: no answer in time, or `still` turned false
  async function askPlayer (player, msg, { kind = 'yesNo', waitSec = ctx.config.chat.confirmWindowSec, still = () => true, vars } = {}) {
    const q = { player, kind, msg, until: Infinity, answer: null }
    dialog.push(q)
    try {
      while (dialog.find(x => x.player === player) !== q) { await sleep(100); if (!still()) return null }
      say(template(msg, vars), true)
      log('confirm', `asked ${player}: ${msg}`)
      q.until = Date.now() + waitSec * 1000
      while (q.answer === null && Date.now() < q.until && still()) await sleep(50)
      return q.answer
    } finally { dialog.splice(dialog.indexOf(q), 1) }
  }
  const giveAnswer = (player, text) => { const q = openFor(player); if (q) { q.answer = text; log('confirm', `${player} answered: ${text}`) } }

  // the running command asks; a reflex in between does not ask twice
  async function askDuring (msg, token, opts) {
    const o = current
    if (!o) return null
    const p = o.asked[msg] = o.asked[msg] || askPlayer(o.player, msg, { ...opts, still: () => alive(o) })
    let done = false; let a = null
    p.then(x => { a = x; done = true })
    while (!done) { await sleep(50); if (token) check(token) }
    delete o.asked[msg]
    if (a === null && alive(o)) {
      say(MSG()[opts && opts.kind === 'text' ? 'noAnswer' : 'noConfirmation'])
      end(o, 'cancelled', 'no answer')
    }
    if (token) check(token)
    return a
  }
  const askText = (msg, token, waitSec = 60) => askDuring(msg, token, { kind: 'text', waitSec })
  async function ask (msg, token) {
    const o = current
    if (await askDuring(msg, token) !== 'yes' || !alive(o)) return false
    if (msg === 'confirm') o.confirmed = true
    if (msg === 'swim') { o.swim = true; if (!reflex) setMoves(movesOpts) }
    return true
  }
  // into or under water: asked once per order. A big job: the same (rule 6)
  async function requireSwim (token) { if (current && !current.swim && !await ask('swim', token)) throw fail('the player did not want the bot in the water', { ends: true }) }
  async function requireConfirm (token) { if (current && !current.confirmed && !await ask('confirm', token)) throw fail('the player did not confirm', { ends: true }) }

  // ================================================================ queue
  const name = o => `#${o.id}`
  const position = o => `${o.at + 1 > o.todo.length ? o.todo.length : o.at + 1}/${o.todo.length}`
  // in: player, result of classify (policies.js)
  async function accept (player, r, whisper) {
    blockedUntil = 0
    const o = {
      id: ctx.orderLog.nextId(), player, text: r.text, whisper: !!whisper, playbooks: r.playbooks || [], came: Date.now(), state: 'confirm', by: '',
      steps: null, check: [], todo: [], at: 0, asked: {}, agentCalls: 0, repairs: 0, replans: 0, deaths: 0
    }
    log('order', `${name(o)} ${player}: ${r.text}`)
    waiting.add(o)
    try {
      const wants = r.kind === 'confirm' ? r.msg || 'confirm' : null // rule 6: asked first, before anything is planned
      if (wants && !await yes(o, wants, r.reason)) return
      if (wants) { o.confirmed = true; o.swim = wants === 'swim' }
      if (queue.length >= ORD().queueMax && !await yes(o, 'queueFull', 'the queue is full', { max: ORD().queueMax })) return
    } finally { waiting.delete(o) }
    if (!alive(o)) return
    const ahead = queue.filter(q => !q.openEnded).length
    queue.push(o)
    if (ahead) say(template('queued', { id: o.id, ahead }))
    plan(o)
  }
  async function yes (o, msg, why, vars) {
    const a = await askPlayer(o.player, msg, { still: () => alive(o), vars })
    if (a === 'yes') return true
    if (a === null && alive(o)) say(MSG().noConfirmation)
    end(o, 'declined', `${why}: ${a === 'no' ? 'the player said no' : 'no answer'}`)
    return false
  }
  // the order is over, however it went. It frees the bot for the next one
  function end (o, state, why = '') {
    if (o.ended) return
    o.ended = true; o.state = state
    const i = queue.indexOf(o)
    if (i >= 0) queue.splice(i, 1)
    if (['failed', 'partial'].includes(state)) keep(o, 'handed') // the player may still want it
    if (o === current) { current = null; cancelTask(why || state); dropSuspended(why || state); stopMotion(); setMoves() }
    ctx.orderLog.put({ id: o.id, player: o.player, text: o.text, by: o.by, steps: o.steps, check: o.check, state, why, sec: Math.round((Date.now() - (o.started || o.came)) / 1000), agentCalls: o.agentCalls, repairs: o.repairs, at: new Date().toISOString() })
    log('order', `${name(o)} ${state}${why ? `: ${why}` : ''}`)
    setImmediate(next)
  }
  const openOrder = id => {
    const o = [...queue, ...waiting].find(x => x.id === Number(String(id).replace('#', '')))
    if (!o) throw new Error(`no open order ${id}. Open: ${queue.map(name).join(', ') || 'none'}`)
    return o
  }

  // ================================================================ planning
  const env = player => ({
    player,
    registry: ctx.bot.registry,
    have: item => ctx.countItem(item),
    places: Object.keys(ctx.memory.places),
    artificial: ctx.opt('protection').artificial,
    drops: ctx.opt('mining').drops,
    animals: ctx.opt('combat').drops,
    craftable: item => ctx.memo(`recipe ${item}`, () => { const it = ctx.bot.registry.itemsByName[item]; return !!it && ctx.bot.recipesAll(it.id, null, true).length > 0 })
  })
  const byCode = o => { try { return ctx.commands.direct(o.text, env(o.player)) } catch (e) { log('error', `reading "${o.text}": ${e.message}`); return null } }
  function plan (o) {
    o.state = 'planning'
    const steps = byCode(o)
    if (steps) return setPlan(o, { steps }, 'code')
    const kept = ctx.plans.get(o.text, o.player)
    if (kept) { try { return setPlan(o, kept, 'cache') } catch (e) { ctx.plans.drop(o.text); log('order', `${name(o)} old plan dropped: ${e.message}`) } }
    askAgent(o, 'instruction', `${o.whisper ? '(whisper) ' : ''}${o.text}${o.confirmed ? ' (confirmed)' : ''}`)
  }
  // in: what the agent, the cache or the code thought of → checked, completed, with its check. Throws what is wrong
  function setPlan (o, { steps, check: own }, by) {
    const list = ctx.commands.complete(steps, o.player)
    const checks = own && own.length ? ctx.checks.valid(own) : ctx.checks.design(ctx, list)
    const again = ['problem', 'running', 'needs'].includes(o.state)
    if (!again) Object.assign(o, { steps: list, check: checks, by, state: 'planned' })
    o.next = { steps: list, check: checks } // taken over by `work`
    o.askedAt = null
    log('plan', `${name(o)} by ${by}: ${list.map(short).join(' → ')} | check: ${checks.map(ctx.checks.text).join('; ') || 'none'}`)
    if (o === current && o.state === 'running') cancelTask('new plan')
    if (current && current.openEnded && queue[1] === o) end(current, 'done', 'the next order')
    next()
    return `${name(o)} planned: ${list.length} step${list.length > 1 ? 's' : ''}; you hear again only on a problem`
  }
  const short = s => `${s.cmd}(${Object.entries(s.args).map(([k, v]) => k === 'player' ? '' : `${k}=${typeof v === 'object' ? '…' : v}`).filter(Boolean).join(' ')})`
  // wakes the agent; the bot's state goes with it (server.js), the help of the tasks too (listener_api.js)
  function askAgent (o, type, text) {
    o.agentCalls++; o.askedAt = Date.now()
    log(type, `${name(o)} ${o.player}: ${text}${o.playbooks.length ? ` [playbooks: ${o.playbooks.join(', ')}]` : ''}`, true)
  }
  // a question of a player; running orders go on
  function askQuestion (player, text, playbooks) {
    const q = { id: ctx.orderLog.nextId(), player, text, until: Date.now() + 120000 }
    for (const [id, x] of questions) if (x.until < Date.now()) questions.delete(id)
    questions.set(q.id, q)
    log('question', `#${q.id} ${player}: ${text} → answer id=${q.id} text="..." (short, facts from the state; not about Minecraft: say id=${q.id} msg=unknown)${playbooks.length ? ` [playbooks: ${playbooks.join(', ')}]` : ''}`, true)
  }
  // the bot told the player what it needs, and they write something that is no new order: the agent reads it
  function tellAgent (player, text) {
    const o = current
    if (!o || o.player !== player || o.state !== 'needs' || byCode({ text, player })) return false
    o.state = 'problem'
    askAgent(o, 'answer', `${text} (answer to: ${o.need}; order: ${o.text}) → plan id=${o.id} steps=[...]`)
    return true
  }
  // no word from the agent for too long
  setInterval(() => {
    for (const o of [...queue]) {
      if (!o.askedAt || Date.now() - o.askedAt < ORD().agentWaitSec * 1000) continue
      say(template('cant')); end(o, 'failed', 'no plan from the agent')
    }
  }, 500).unref()

  // ================================================================ working
  let working = false
  async function next () {
    if (working || !ctx.spawned()) return
    working = true
    try {
      while (queue.length && ctx.spawned() && queue[0].next) {
        const o = current = queue[0]
        try { await work(o) } catch (e) { log('error', `${name(o)}: ${e.stack || e.message}`); if (alive(o)) { say(template('cant')); end(o, 'failed', e.message) } }
      }
    } finally { working = false }
    if (!queue.length && !task) tidyUp()
  }
  async function work (o) {
    o.started = Date.now(); o.state = 'running'; lastOrderPlayer = o.player
    ctx.idle.onOrder()
    const now = o.by === 'code' && byCode(o) // read again: it may carry other things now than when it was planned
    if (now) { o.steps = ctx.commands.complete(now, o.player); o.next = { steps: o.steps, check: ctx.checks.design(ctx, o.steps) } }
    carriedBefore = carriedBefore || ctx.carried()
    while (alive(o)) {
      if (o.next) {
        o.todo = o.next.steps; o.check = o.next.check; o.at = 0; o.next = null
        ctx.checks.begin(ctx, o)
      }
      const problem = await runSteps(o) || (alive(o) && !o.next ? await ctx.checks.test(ctx, o) : null)
      if (!alive(o)) return
      if (o.next) continue // the agent sent a new plan meanwhile
      if (!problem) return finish(o)
      log('check', `${name(o)} ${problem.text}`)
      await repair(o, problem)
    }
  }
  // → null when all steps are through, else { text, redo? }
  async function runSteps (o) {
    for (; o.at < o.todo.length; o.at++) {
      const step = o.todo[o.at]
      let tries = 0
      for (;;) {
        const args = structuredClone(step.args)
        const ack = setTimeout(() => acknowledge(o), 700) // not when it fails at once (missing tool ...)
        try {
          const r = await runStep(step.cmd, args, o)
          if (args.result && args.result.got < args.result.total) o.partial = o.short ? { got: o.short.got + args.result.got, total: o.short.total } : args.result
          log('progress', `${name(o)} ${position(o)} ${short(step)}: ${String(r).split('\n')[0].slice(0, 160)}`)
          acknowledge(o)
          if (o.next) return null // a new plan replaces the steps that are left
          break
        } catch (e) {
          if (!alive(o) || o.next) return null
          const why = e.message
          if (/^cancelled \((died|disconnected)/.test(why)) { // its things may be gone: this step from the start
            if (!await backAgain(o) || ++o.deaths > ORD().stepTries) return { text: `step ${position(o)} ${short(step)}: ${why}` }
            continue
          }
          log('progress', `${name(o)} ${position(o)} ${short(step)} failed: ${why}`)
          if (o.short && !e.ends && !e.told) { o.partial = o.short; return { text: why } } // the rest cannot be had
          if (e.told || e.ends) { end(o, 'failed', why); return null } // the player knows
          if (e.reply && ['need', 'needTool'].includes(e.reply.msg)) { if (await waitForItem(o, e.reply)) continue; return null }
          if (e.reply) { say(template(e.reply.msg, e.reply)); end(o, 'failed', why); return null }
          if (++tries >= ORD().stepTries || e.final) return { text: `step ${position(o)} ${short(step)}: ${why}` }
          await sleep(500)
        } finally { clearTimeout(ack) }
      }
    }
    return null
  }
  async function runStep (cmd, args, o) {
    for (let t = 0; reflex && t < 1200; t++) { await sleep(100); if (!alive(o)) throw new Error('cancelled') } // a fight, eating ...: short
    if (ctx.bot.vehicle && !ctx.boats.stays.test(cmd)) await ctx.boats.leave()
    if (ctx.skills.instant[cmd]) return ctx.skills.instant[cmd](args)
    return runTask(cmd, ctx.skills.tasks[cmd], args)
  }
  // "OK" once per order, as soon as work on it really starts
  function acknowledge (o) { if (alive(o) && !o.acked && !dialog.length) { o.acked = true; if (!o.understood) say(MSG().ok) } }
  async function backAgain (o) {
    for (let t = 0; t < 600 && alive(o); t++) { if (ctx.spawned() && ctx.bot.health > 0) { await sleep(1500); return alive(o) } await sleep(500) }
    return false
  }
  // It told the player what is missing. Anything new in the inventory: it tries again. → false: the order ended
  async function waitForItem (o, reply) {
    const text = template(reply.msg, reply)
    if (o.need !== text) { o.need = text; o.needUntil = Date.now() + ORD().needWaitSec * 1000; say(text) }
    o.state = 'needs'
    const count = () => ctx.spawned() ? Object.values(ctx.carried()).reduce((a, b) => a + b, 0) : 0
    let had = count()
    while (alive(o) && o.state === 'needs' && !o.next) {
      await sleep(300)
      const now = count()
      if (now > had) { await sleep(700); o.state = 'running'; return alive(o) && !o.next }
      had = now
      if (Date.now() > o.needUntil) { say(MSG().noAnswer); end(o, 'cancelled', `no answer to: ${text}`) }
    }
    while (alive(o) && o.state === 'problem' && !o.next) await sleep(200) // the agent reads what the player wrote
    if (alive(o)) o.state = 'running'
    return false
  }
  // The diagram's way back from the check to the plan: first by code (get what is missing), then by the agent
  async function repair (o, problem) {
    // fewer than asked: one more try to get the rest, then the player hears how many it is
    const giveUp = () => { say(template('partial', o.partial)); return end(o, 'partial', problem.text) }
    if (o.partial && (!o.partial.more || o.short || !problem.redo)) return giveUp()
    if (problem.redo && o.repairs < ORD().repairs) {
      if (o.partial) { o.short = o.partial; o.partial = null }
      o.repairs++; o.todo = ctx.commands.complete(problem.redo, o.player); o.at = 0
      log('plan', `${name(o)} repair ${o.repairs}: ${o.todo.map(short).join(' → ')}`)
      return
    }
    if (o.by === 'cache' && !o.replans) ctx.plans.drop(o.text)
    if (o.replans >= ORD().replans) { say(template('cant')); return end(o, 'failed', problem.text) }
    o.replans++; o.state = 'problem'
    askAgent(o, 'problem', `${o.text} | ${problem.text} → plan id=${o.id} steps=[what is left to do], or say id=${o.id} msg=cant`)
    while (alive(o) && !o.next) await sleep(200)
    if (alive(o)) o.state = 'running'
  }
  function finish (o) {
    if (o.partial) { say(template('partial', o.partial)); return end(o, 'partial') }
    if (!o.understood) say(MSG().done, true)
    // what it had to get for itself is no leftover
    keep(o, 'has')
    if (o.by === 'agent' && !o.replans && !o.repairs && !o.confirmed) ctx.plans.put(o.text, o.player, { steps: o.steps, check: o.check })
    end(o, 'done')
  }
  // nothing left to do: throw out what the orders left behind
  // what a check names, of this kind, is not thrown out
  function keep (o, is) { if (carriedBefore && ctx.spawned()) for (const c of o.check) if (c.is === is) for (const [item, n] of Object.entries(ctx.carried())) if (ctx.fits(c.item)(item)) carriedBefore[item] = n }
  let carriedBefore = null // what it carried before the first of these orders
  function tidyUp () {
    const before = carriedBefore; carriedBefore = null
    if (before && ctx.spawned() && ctx.skills.tasks.tidy) startTask('tidy', { before })
  }

  // ---- what players say
  function playerStop (username, how) {
    const agentWaits = queue.some(o => o.agentCalls) // it only needs to know when it was involved
    if (agentWaits) blockedUntil = Date.now() + 20000
    stopAll(`${how} from ${username}`, true)
    say(MSG().ok)
    log('stop', `${how} from ${username}: everything stopped, idle paused`, agentWaits)
  }
  // which: an ID, 'all', or nothing (the one being worked on, else the last one)
  function playerCancel (username, which) {
    const list = which === 'all' ? [...queue, ...waiting] : which ? [...queue, ...waiting].filter(o => o.id === Number(which)) : [[...waiting].find(o => o.player === username) || queue[0]].filter(Boolean)
    if (!list.length) { if (task) { cancelTask(`cancelled by ${username}`); say(MSG().ok) } else log('cancel', `${username}: nothing to cancel`); return }
    say(MSG().ok)
    for (const o of list) {
      const agentWaits = !!o.askedAt
      if (o.agentCalls) blockedUntil = Date.now() + 20000
      end(o, 'cancelled', `by ${username}`)
      if (agentWaits) log('cancel', `${name(o)} was cancelled by ${username}: do not plan it`, true)
    }
  }

  // ================================================================ movement profile of the current task (movement.js profiles)
  let movesOpts = {}
  function setMoves (opts = {}) { movesOpts = opts; if (ctx.bot && ctx.bot.pathfinder) ctx.bot.pathfinder.setMovements(ctx.makeMoves(opts)) }

  // ================================================================ task runner
  let task = null // { name, fn, args, token }
  let suspended = null // a task paused by a reflex
  let reflex = null // { name, id, ... }
  let reflexSeq = 0
  let lastCommandAt = Date.now()

  // An error that already knows what to tell the player: reply = { msg, item }; told = the player knows; ends = the order is over
  const fail = (text, { reply, told, ends } = {}) => Object.assign(new Error(text), { reply, told, ends })
  function check (token) { if (token.cancelled) throw new Error(`cancelled (${token.reason})`) }
  function stopMotion () {
    const bot = ctx.bot
    if (!bot || !bot.pathfinder) return
    try { bot.pathfinder.setGoal(null) } catch {}
    try { bot.stopDigging() } catch {}
    try { bot.clearControlStates() } catch {}
  }
  function cancelTask (reason) {
    if (!task) return
    task.token.cancelled = true; task.token.reason = reason
    task = null
    stopMotion()
  }
  // everything: the task and all orders. pauseIdle: a player said stop, so it stays put until the next order
  function stopAll (reason, pauseIdle = false) {
    if (pauseIdle) ctx.idle.pause()
    for (const o of [...waiting, ...queue].reverse()) end(o, 'cancelled', reason)
    cancelTask(reason); dropSuspended(reason); reflex = null
    carriedBefore = null
    stopMotion(); setMoves()
    lastCommandAt = Date.now()
  }
  // only what it is doing now, not the orders: death, a lost connection. The order starts its step again
  function interrupt (reason) { cancelTask(reason); dropSuspended(reason); reflex = null; lastCommandAt = Date.now() }
  const isCurrent = token => !!(task && task.token === token)
  // Whoever waits for a task paused by a reflex waits on `promise`: it settles with the result of the resumed run
  function makeSuspension (t) {
    const s = { name: t.name, fn: t.fn, args: t.args }
    s.promise = new Promise((resolve, reject) => { s.resolve = resolve; s.reject = reject })
    s.promise.catch(() => {})
    return s
  }
  function dropSuspended (reason) {
    if (!suspended) return
    suspended.reject(new Error(`cancelled (${reason})`))
    suspended = null
  }
  async function runTask (name, fn, args) {
    cancelTask(`replaced by ${name}`)
    dropSuspended(`replaced by ${name}`)
    stopMotion(); setMoves() // ends idle movement; this order may swim, the one before not
    const token = { cancelled: false, reason: '' }
    task = { name, fn, args, token }
    lastCommandAt = Date.now()
    try {
      return await fn(args, token)
    } catch (e) {
      if (token.suspension) return await token.suspension.promise // paused by a reflex: follow the resumed run
      throw e
    } finally {
      if (isCurrent(token)) task = null
      if (!task && !reflex) setMoves() // a cancelled task that finishes late must not change the movements of the next one
      lastCommandAt = Date.now()
    }
  }
  const startTask = (name, args = {}) => runTask(name, ctx.skills.tasks[name], args).catch(e => log('task', `${name}: ${e.message}`)) // the bot's own idea, not an order
  function beginReflex (name, text) {
    if (task) {
      if (!suspended) suspended = makeSuspension(task)
      task.token.suspension = suspended
      task.token.cancelled = true; task.token.reason = `reflex:${name}`
      task = null
    }
    stopMotion(); setMoves()
    reflex = { name, id: ++reflexSeq }
    log('reflex', text)
    return reflex.id
  }
  function endReflex (why) {
    if (!reflex) return
    log('reflex', `${reflex.name} ended: ${why}`)
    reflex = null
    stopMotion()
    lastCommandAt = Date.now()
    if (suspended) {
      const s = suspended; suspended = null
      log('task', `resuming ${s.name}`)
      runTask(s.name, s.fn, s.args).then(s.resolve, s.reject)
    }
  }

  // ================================================================ commands
  const orderLine = o => `${name(o)} ${o.state}${o.state === 'running' && o.todo[o.at] ? ` ${position(o)} ${short(o.todo[o.at])}` : ''} | ${o.player}: ${o.text}`
  const queueText = () => queue.map(orderLine).join('\n') || 'none'
  // a message about an order or a question: which one? Without id: the question asked last, else the running order
  function about (id) {
    if (id !== undefined) { const q = questions.get(Number(String(id).replace('#', ''))); return q ? { q } : { o: openOrder(id) } }
    const q = [...questions.values()].filter(x => x.until > Date.now()).pop()
    return q ? { q } : { o: current || queue[0] }
  }
  // the agent wants the player's yes before it plans: it hears again only after "yes"
  function agentAsks (o, msg) {
    if (!o || !['planning', 'problem'].includes(o.state)) throw new Error('only for an order that waits for your plan')
    o.askedAt = null
    askPlayer(o.player, msg, { still: () => alive(o) }).then(a => {
      if (!alive(o)) return
      if (a !== 'yes') { if (a === null) say(MSG().noConfirmation); return end(o, 'declined', a === null ? 'no confirmation' : 'the player said no') }
      o.confirmed = true; if (msg === 'swim') o.swim = true
      askAgent(o, 'instruction', `${o.text} (confirmed)`)
    })
    return 'asked; you hear again after a yes'
  }
  const close = ({ q, o }, state, why) => { if (q) questions.delete(q.id); else if (o) end(o, state, why) }
  const ENDS = ['harm', 'unknown', 'outOfContext', 'cant', 'notFound', 'done']
  const CORE = {
    plan: ({ id, steps, check }) => { const o = openOrder(id); if (o.state === 'confirm') throw new Error('the player has not confirmed it yet'); return setPlan(o, { steps, check }, 'agent') },
    queue: queueText,
    progress: ({ id }) => {
      const o = queue.find(x => x.id === Number(id)); const old = !o && ctx.orderLog.get(id)
      if (!o && !old) throw new Error(`no order #${id}`)
      const x = o || old
      return `${o ? orderLine(o) : `#${old.id} ${old.state}${old.why ? ` (${old.why})` : ''} | ${old.player}: ${old.text}`}\nplan (${x.by || 'none yet'}): ${(x.steps || []).map(short).join(' → ')}\ncheck#${x.id}: ${(x.check || []).map(ctx.checks.text).join('; ') || 'none'}`
    },
    say: ({ id, msg, text, ...vars }) => {
      const a = about(id); const small = ctx.smalltalk()
      if (['confirm', 'protected', 'swim'].includes(msg)) return agentAsks(a.o, msg)
      const asked = (a.q || a.o || { text: '' }).text
      let line = msg ? null : text
      if (msg === 'unknown' && small.lecture(asked)) line = small.professor()
      else if (msg) line = template(msg === 'unknown' ? ctx.policies.offContext(asked) : msg, vars)
      if (line == null) throw new Error(`unknown message key "${msg}". Keys: ${Object.keys(MSG()).join(', ')}`)
      say(line)
      if (ENDS.includes(msg)) close(a, 'failed', `the agent said ${msg}`)
      return 'sent'
    },
    // casual talk: a playful line; its length is checked here
    reply: ({ id, text }) => {
      const { words, MAX_WORDS } = ctx.smalltalk(); const n = words(text ?? '')
      if (!n || n > MAX_WORDS) throw new Error(`${n} words; a reply has 1 to ${MAX_WORDS}`)
      say(text); close(about(id), 'done', 'small talk'); return 'sent'
    },
    answer: ({ id, text }) => {
      const max = ctx.opt('basics').answerMax; text = String(text ?? '').trim()
      if (!text || text.length > max) throw new Error(`${text.length} characters; an answer has 1 to ${max}`)
      const a = about(id)
      say(text); if (a.q || (a.o && a.o.state === 'planning')) close(a, 'done', 'answered')
      return 'sent'
    },
    cancel: ({ id }) => { const o = openOrder(id); end(o, 'cancelled', 'by the agent'); return `${name(o)} cancelled` },
    stop: () => { stopAll('stop command', true); return 'stopped; idle paused until the next order' },
    state: () => ctx.stateText(),
    playbooks: () => ctx.commands.names().map(n => ctx.commands.get(n).about).join('\n'),
    playbook: ({ name }) => ctx.commands.get(name).guide,
    events: ({ n = 30 }) => ctx.events(n),
    status: () => ctx.connection.status(),
    reload: () => ctx.reload(),
    quit: () => { stopAll('quit'); ctx.connection.quit(); return 'disconnected (process keeps running; use connect)' },
    connect: () => ctx.connection.connect(),
    shutdown: () => { ctx.connection.shutdown(); return 'bot stopped' },
    worlds: () => ctx.worlds.list().map(n => n + (n === ctx.worldName ? ' (current)' : '')).join('\n') || 'none'
  }
  // One command. With id= it becomes the plan of that order; without, it runs at once when no order does (tests, the agent's own errands)
  async function handleCommand ({ cmd, args = {}, wait }) {
    if (current && args.id !== undefined && !CORE[cmd]) { const { id, ...rest } = args; return CORE.plan({ id, steps: [{ cmd, args: rest }] }) }
    for (const o of queue) if (o.askedAt && Number(args.id) === o.id) o.askedAt = Date.now() // the agent is on it
    if (CORE[cmd]) return CORE[cmd](args)
    if (!ctx.spawned()) throw new Error('bot is not connected to the server')
    if (args.id !== undefined) { const { id, ...rest } = args; return CORE.plan({ id, steps: [{ cmd, args: rest }] }) }
    if (ctx.skills.instant[cmd]) return ctx.skills.instant[cmd](args)
    const fn = ctx.skills.tasks[cmd]
    if (!fn) throw new Error(`unknown command ${cmd}. Commands: ${[...Object.keys(CORE), ...Object.keys(ctx.skills.instant), ...Object.keys(ctx.skills.tasks)].join(', ')}`)
    if (Date.now() < blockedUntil && !queue.length) throw new Error('refused: the player just stopped or cancelled the order; do not continue it')
    if (current) throw new Error(`order ${name(current)} is running: use plan id= steps=[...]`)
    if (args.stacks !== undefined) { args.count = args.stacks * 64; delete args.stacks }
    let late = false
    const p = runTask(cmd, fn, args)
    p.then(r => { if (late) log('task', `${cmd} done: ${r}`, true) }, e => { if (late) log('task', `${cmd} failed: ${e.message}`, !/^cancelled/.test(e.message)) })
    const TIMEOUT = Symbol('timeout')
    const r = await Promise.race([p, sleep((wait ?? 60) * 1000).then(() => TIMEOUT)])
    if (r !== TIMEOUT) return r
    late = true
    return `${cmd} running; you hear when it is done`
  }

  return {
    // for policies.js, connection.js, server.js and chat.js
    accept, askQuestion, tellAgent, giveAnswer, wants: player => { const q = openFor(player); return q ? q.kind : null },
    playerStop, playerCancel, handleCommand, setMoves, next, interrupt, stopAll,
    job: () => task || suspended,
    current: () => current,
    waitingOrders: () => queue.length - (current ? 1 : 0),
    busy: () => queue.length > 0,
    // for skills.js, movement.js, reflexes.js: becomes part of ctx
    shared: {
      task: () => task, startTask, reflex: () => reflex, beginReflex, endReflex, check, stopMotion, fail,
      taskText: () => task ? task.name : suspended ? `${suspended.name} (paused by reflex)` : 'none',
      lastCommandAt: () => lastCommandAt, touch: () => { lastCommandAt = Date.now() },
      // with a token, only the task that owns it may change movements
      setMoves: (opts = {}, token) => { if (token && !isCurrent(token)) return; setMoves(opts) },
      getMoves: () => movesOpts,
      ask, askText, requireConfirm, requireSwim,
      swimAllowed: () => !!(current && current.swim),
      hasOrder: () => !!current,
      orderPlayer: () => current && current.player,
      lastOrderPlayer: () => lastOrderPlayer,
      understood: () => { if (current) { current.acked = current.understood = true; say(MSG().understood) } },
      ordersText: queueText,
      // the running task goes on until the next order (follow)
      openEnded: () => {
        if (!current) return
        current.openEnded = true
        if (queue[1] && queue[1].next) end(current, 'done', 'the next order')
      },
      followed: () => task && /^(follow|come)$/.test(task.name) ? task.args.player : null,
      freeToRide: () => !reflex && (!task || task.name === 'follow') && !(ctx.idle && ctx.idle.isPaused()),
      orderNeedsLand: () => !!task && !ctx.boats.stays.test(task.name),
      setIdle: on => { ctx.idle.setEnabled(on); lastCommandAt = Date.now(); if (!on) stopMotion(); return on }
    }
  }
}
