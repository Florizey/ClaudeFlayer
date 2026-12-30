'use strict'
// The first stop for every chat message: decides what happens with it, without waking the agent. The same rules in words: filter.md.
// Every message ends in one of these:
//   ignore   not for the bot, or harmless noise
//   deny     harm to players, off-topic, too vague → a short "sorry" (metadata.json messages)
//   answer   greetings, small talk, facts about itself and its work (chat.js)
//   confirm  big job, or into water → the player is asked first; it goes on only after "yes"
//   stop / cancel  done at once
//   order    everything else → gets an ID and goes on to src/bot/orders.js: planned by code, or by the agent (listener_api.js)
// Only obvious cases are decided here; anything unclear goes to the agent. `sender_api.js reload` applies edits.
const commands = require('../bot/commands')
const chat = require('./chat')

// ================================================================ classify: what kind of message is it?
// ---- rule 3: never harm players. A harm verb aimed at a person word or at a player who is online.
const HARM_VERB = /\b(kill|murder|attack|hurt|harm|hit|punch|shoot|slay|burn|trap|grief|damage|fight|stab|drown|explode|blow\s+up|knock\s*back)\b\s+(?:the\s+|a\s+|an\s+|that\s+|this\s+)?([\w.]+)/i
const PEOPLE = new Set(['me', 'him', 'her', 'them', 'us', 'player', 'players', 'everyone', 'everybody', 'people', 'someone', 'somebody', 'anyone', 'all', 'human', 'humans'])

// ---- rule 4: only Minecraft. Clearly something else → offContext() picks the answer
const OFF_TOPIC = [
  /^(what('?s| is)\s+)?(?=[^a-z]*[+\-*/×÷^])[\d\s+\-*/x×÷^().,=]+\??$/i, // bare arithmetic: "whats 1+1?"
  /\b(tokens?|chatgpt|openai|llm|president|election|politics|bitcoin|crypto(currency)?|stock market|translate)\b/i,
  /\b(real[- ]life|irl|in the real world)\b/i
]
// noise that is not an order: ignored silently (rule 5: minimal chat)
const NOISE = /^(ok|okay|k|nice|gg|lol|haha)[.!?\s]*$/i
// asks too vague to act on → offContext() picks the answer
const VAGUE = /^(help|\?+|do (something|anything|stuff)|something|anything|whatever|idk)[.!?\s]*$/i

// a greeting, alone or with a name; "hello, bring me wood" stays an order
const GREETING = /^(?:hi+|hello+|hey+|hiya|heya|yo|sup|howdy|greetings|good (?:morning|day|afternoon|evening))\b[\s,.!?]*/i
const GREETED = new Set(['', 'there', 'again', 'claude', 'bot', 'buddy', 'friend', 'mate', 'bro', 'dude', 'man'])
// a question, with or without "?"
const QUESTION = /\?\s*$|^(who|whom|whose|what|when|where|why|how|which|is|are|am|was|were|does|did)(\b|s\b)|^do (you|i|we|they)\b/i

// Asks for an answer, not for work: "how many logs do you have", "tell me your health". "can you bring me wood?" is work.
const TELL = /^((can|could|would|will) (you|u) )?(please )?(tell|show) me (?=(your|ur|the|how|what|where|who|why|when|which|if)\b)/i
const ASKS = /^(who|whom|whose|what|when|where|why|how|which|is|are|am|was|were|does|did|do|have|has|had|got)(\b|s\b)/i
const SUGGESTS = /^(how|what) about\b|^why (don'?t|not|won'?t)\b|^(do|have) (it|this|that|a|an|the|some|me|my)\b/i
function isQuestion (text) {
  const t = text.replace(GREETING, '').replace(/['’]s\b/, 's')
  return TELL.test(t) || (ASKS.test(t) && !SUGGESTS.test(t))
}

// ---- rule 6: big tasks need the player's confirmation before any tokens are spent
const BIG = [
  [/\b(beat|finish|complete|win|speedrun)\b.*\b(game|minecraft)\b/i, 'beat the game'],
  [/\b(ender\s*dragon|the dragon|wither)\b/i, 'boss fight'],
  // the building must be the object: "make a table and bring it to my house" is not a building job
  [/\b(build|make|construct|create)\b(?:(?!\b(?:and|then|to|at|in|near|for|from|inside)\b)[^.,])*\b(house|home|base|farm|castle|tower|village|city|mansion|bridge|pool|shelter|hut|cabin|fort)\b/i, 'building'],
  [/\b(craft|make|create)\b(?:(?!\b(?:and|then|with|using|from)\b)[^.,])*\b(diamond|netherite|enchant(ing|ment) table|beacon|jukebox)\b/i, 'valuable item'],
  [/\b(expedition|explore|adventure)\b/i, 'expedition'],
  [/\b(find|locate|go to|travel to|enter)\b.*\b(stronghold|fortress|end portal|ancient city|mansion|monument|bastion|nether|the end)\b/i, 'long trip'],
  [/\b(delete|remove|forget|wipe|erase|clear|reset)\b.*\b(worlds?|servers?|memory|memories|everything|all (the |your )?(data|info\w*))\b/i, 'delete saved world data'], // cannot be undone
  [/\b(strip\s*mine|branch\s*mine|clear (the |this )?(area|forest|chunk))\b/i, 'large job']
]

// ---- water: the bot is a bad swimmer. An order that sends it into or under water asks first (message "swim").
const WATER = /\b(fish(es)?|cod|salmon|pufferfish|tropical fish|squids?|glow squids?|dolphins?|drowned|guardians?|turtles?|axolotls?|tadpoles?|swim(ming)?|dive|diving|underwater|ocean|sea|lake|river|pond|shipwreck|coral|kelp|seagrass|sponges?|water)\b/i

// ---- answers to the bot's confirmation question
const YES = /^(yes|y|yeah|yep|sure|ok|okay|continue|go|do it)[.!]*$/i
const NO = /^(no|n|nope|cancel|stop|don'?t)[.!]*$/i

const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function isHarm (text, players) {
  const m = text.match(HARM_VERB)
  if (!m) return false
  const target = m[2].toLowerCase()
  return PEOPLE.has(target) || players.some(n => n.toLowerCase() === target)
}

function isGreeting (text, botName) {
  const m = text.match(GREETING)
  if (!m) return false
  const name = text.slice(m[0].length).replace(/[\s,.!?:;)(3]+$/, '').toLowerCase()
  return GREETED.has(name) || (name.length >= 3 && botName.toLowerCase().startsWith(name)) // "Jarvi" is Jarvis too
}

// in: a message the bot has no use for → out: the message key of the answer
const offContext = text => QUESTION.test(text.replace(GREETING, '')) || OFF_TOPIC[0].test(text) ? 'unknown' : 'outOfContext'

// msg: the chat line; opts: { prefix, players: names of other players online, botName }
function classify (msg, { prefix = '@claude', players = [], botName = '' } = {}) {
  msg = String(msg).trim()
  if (/^!stop$/i.test(msg)) return { kind: 'stop', how: '!stop' }
  const which = t => (/#?(\d+)/.exec(t) || /\b(all)\b/i.exec(t) || [])[1] // "@cancel 5", "@cancel all"
  if (/^@(cancel|cancle)\b/i.test(msg)) return { kind: 'cancel', which: which(msg) }
  if (/^@arm[.!]*$/i.test(msg)) return { kind: 'order', text: 'arm yourself', playbooks: commands.match('armor') }
  const m = msg.match(new RegExp(`^${esc(prefix)}(?![\\w])[\\s,:]*`, 'i'))
  if (!m) return { kind: 'ignore' }
  const text = msg.slice(m[0].length).trim()
  if (!text || NOISE.test(text)) return { kind: 'ignore', text }
  if (isGreeting(text, botName)) return { kind: 'greet', text }
  if (/^(cancel|cancle)\b/i.test(text)) return { kind: 'cancel', which: which(text), text }
  if (/^(stop|stay|stop following( me)?)[.!]*$/i.test(text)) return { kind: 'stop', how: `${prefix} ${text}`, text }
  if (isHarm(text, players)) return { kind: 'reject', reply: 'harm', reason: 'harm to players', text }
  const line = chat.casual(text.replace(GREETING, ''), botName) || (chat.tooSerious(text) && chat.professor())
  if (line) return { kind: 'talk', line, text }
  if (OFF_TOPIC.some(r => r.test(text))) return { kind: 'reject', reply: offContext(text), reason: 'off-topic', text }
  if (VAGUE.test(text)) return { kind: 'reject', reply: offContext(text), reason: 'too vague', text }
  const playbooks = commands.match(text)
  if (isQuestion(text)) return { kind: 'order', question: true, text, playbooks }
  if (WATER.test(text)) return { kind: 'confirm', reason: 'water', msg: 'swim', text, playbooks }
  const big = BIG.find(([r]) => r.test(text))
  if (big) return { kind: 'confirm', reason: big[1], text, playbooks }
  return { kind: 'order', text, playbooks }
}

// 'yes', 'no' or null: a reply to the bot's confirmation question
function answer (msg) {
  msg = String(msg).trim()
  return YES.test(msg) ? 'yes' : NO.test(msg) ? 'no' : null
}

// ================================================================ onChat: acts on it
// in: ctx (src/main.js), who, what they wrote, was it a whisper
function onChat (ctx, username, message, whisper) {
  const { bot, config, log, say, template, orders } = ctx
  if (!bot || username === bot.username) return
  const msg = String(message).trim()
  log('chat', `${username}${whisper ? ' (whisper)' : ''}: ${msg}`)
  if (config.owners.length && !config.owners.includes(username)) return
  const players = Object.keys(bot.players).filter(n => n !== bot.username)
  const r = classify(msg, { prefix: config.prefix, players, botName: bot.username })
  if (r.kind === 'stop' && r.how === '!stop') return orders.playerStop(username, '!stop')

  // ---- the player answers a question of the bot
  const wants = r.kind === 'stop' || r.kind === 'cancel' ? null : orders.wants(username)
  if (wants === 'text') return orders.giveAnswer(username, (r.text || msg).replace(new RegExp(`^${esc(config.prefix)}\\s*`, 'i'), '').trim())
  if (wants === 'yesNo') {
    const a = answer(msg) || (r.text ? answer(r.text) : null) // "yes" or "@claude yes"
    if (a) return orders.giveAnswer(username, a)
  }

  // ---- answered by code
  if (r.kind === 'ignore') return
  if (['talk', 'order', 'confirm', 'reject'].includes(r.kind)) { // facts about itself and its work, not jokes
    const line = (r.kind !== 'reject' && chat.facts(r.text, { bot, pos: ctx.pos(), job: orders.job() })) || (r.kind !== 'confirm' && chat.progress(r.text, orders))
    if (line) return say(line)
  }
  if (r.kind === 'talk') return say(r.line)
  if (r.kind === 'greet') return say(template('hello', { player: username }))
  if (r.kind === 'cancel') return orders.playerCancel(username, r.which)
  if (r.kind === 'stop') return orders.playerStop(username, r.how)
  if (r.kind === 'reject') { say(template(r.reply)); log('denied', `${username}: ${r.text} (${r.reason})`); return } // no tokens spent

  // ---- an order or a question
  if (answer(r.text)) return // a yes or no that nobody asked for
  if (r.question) return orders.askQuestion(username, r.text, r.playbooks)
  if (orders.tellAgent(username, r.text)) return
  return orders.accept(username, r, whisper)
}

module.exports = { classify, answer, offContext, onChat }
