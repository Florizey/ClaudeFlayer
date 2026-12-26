'use strict'
// filter.js: the first stop for every chat message (bot.js calls it). It decides, without waking Claude:
//   ignore  - not an order (only messages that START with the prefix, default "@claude", count),
//             or harmless noise like "@claude thanks"
//   greet   - "@claude hello", "@claude hi Jarvis" → the bot greets back; a running order goes on
//   talk    - "@claude how are you?", "@claude explain me game theory" → a playful line from smalltalk.js, likewise
//   stop    - "!stop", "@claude stop", "@claude stay", "@claude stop following" → bot.js stops at once
//   cancel  - "@cancel", "@claude cancel"                                     → bot.js drops the order
//   reject  - harm to players (rule 3), obviously off-topic or too vague (rule 4)
//             → the bot answers with a message template; Claude is not woken
//   confirm - big task (rule 6), or into/under water (msg: 'swim') → the bot asks the player first; Claude only sees it after "yes"
//   order   - everything else; question: true when it only asks something (never needs a confirmation, never replaces an order)
//              → queued for Claude (wait.js), tagged with the names of the matching optimization/ folders
// Only obvious cases are decided here; anything unclear goes to Claude, who applies the rules itself.
// Edit the lists below to tune it; `node static-configs/ctl.js reload` applies the change without reconnecting.
const optimization = require('../optimization')
const smalltalk = require('./smalltalk')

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
  [/\b(delete|remove|forget|wipe|erase|clear|reset)\b.*\b(worlds?|servers?|memory|memories|everything|all (the )?(data|info\w*))\b/i, 'delete saved world data'], // cannot be undone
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
  if (/^@(cancel|cancle)\b/i.test(msg)) return { kind: 'cancel' }
  const m = msg.match(new RegExp(`^${esc(prefix)}(?![\\w])[\\s,:]*`, 'i'))
  if (!m) return { kind: 'ignore' }
  const text = msg.slice(m[0].length).trim()
  if (!text || NOISE.test(text)) return { kind: 'ignore', text }
  if (isGreeting(text, botName)) return { kind: 'greet', text }
  if (/^(cancel|cancle)\b/i.test(text)) return { kind: 'cancel', text }
  if (/^(stop|stay|stop following( me)?)[.!]*$/i.test(text)) return { kind: 'stop', how: `${prefix} ${text}`, text }
  if (isHarm(text, players)) return { kind: 'reject', reply: 'harm', reason: 'harm to players', text }
  const line = smalltalk.casual(text.replace(GREETING, ''), botName) || (smalltalk.tooSerious(text) && smalltalk.professor())
  if (line) return { kind: 'talk', line, text }
  if (OFF_TOPIC.some(r => r.test(text))) return { kind: 'reject', reply: offContext(text), reason: 'off-topic', text }
  if (VAGUE.test(text)) return { kind: 'reject', reply: offContext(text), reason: 'too vague', text }
  const playbooks = optimization.match(text)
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

module.exports = { classify, answer, offContext }
