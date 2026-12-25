'use strict'
// filter.js: the first stop for every chat message (bot.js calls it). It decides, without waking Claude:
//   ignore  - not an order (only messages that START with the prefix, default "@claude", count),
//             or harmless noise like "@claude thanks"
//   stop    - "!stop", "@claude stop", "@claude stay", "@claude stop following" → bot.js stops at once
//   cancel  - "@cancel", "@claude cancel"                                     → bot.js drops the order
//   reject  - harm to players (rule 3), obviously off-topic or too vague (rule 4)
//             → the bot answers with a message template; Claude is not woken
//   confirm - big task (rule 6), or into/under water (msg: 'swim') → the bot asks the player first; Claude only sees it after "yes"
//   order   - everything else → queued for Claude (wait.js), tagged with the names of the matching optimization/ folders
// Only obvious cases are decided here; anything unclear goes to Claude, who applies the rules itself.
// Edit the lists below to tune it; `node static-configs/ctl.js reload` applies the change without reconnecting.
const optimization = require('../optimization')

// ---- rule 3: never harm players. A harm verb aimed at a person word or at a player who is online.
const HARM_VERB = /\b(kill|murder|attack|hurt|harm|hit|punch|shoot|slay|burn|trap|grief|damage|fight|stab|drown|explode|blow\s+up|knock\s*back)\b\s+(?:the\s+|a\s+|an\s+|that\s+|this\s+)?([\w.]+)/i
const PEOPLE = new Set(['me', 'him', 'her', 'them', 'us', 'player', 'players', 'everyone', 'everybody', 'people', 'someone', 'somebody', 'anyone', 'all', 'human', 'humans'])

// ---- rule 4: only Minecraft. Clear non-Minecraft questions → "Sorry, I don't know."
const OFF_TOPIC = [
  /^(what('?s| is)\s+)?(?=[^a-z]*[+\-*/×÷^])[\d\s+\-*/x×÷^().,=]+\??$/i, // bare arithmetic: "whats 1+1?"
  /\b(tokens?|chatgpt|openai|llm|president|election|politics|bitcoin|crypto(currency)?|stock market|homework|translate)\b/i,
  /\b(tell me a joke|real[- ]life|irl|in the real world)\b/i
]
// noise that is not an order: ignored silently (rule 5: minimal chat)
const NOISE = /^(hi|hello|hey|yo|sup|ok|okay|k|thanks|thank you|thx|ty|nice|good job|gg|lol|haha|bye)[.!?\s]*$/i
// asks too vague to act on → "Sorry, I don't know."
const VAGUE = /^(help|\?+|do (something|anything|stuff)|something|anything|whatever|idk)[.!?\s]*$/i

// ---- rule 6: big tasks need the player's confirmation before any tokens are spent
const BIG = [
  [/\b(beat|finish|complete|win|speedrun)\b.*\b(game|minecraft)\b/i, 'beat the game'],
  [/\b(ender\s*dragon|the dragon|wither)\b/i, 'boss fight'],
  // the building must be the object: "make a table and bring it to my house" is not a building job
  [/\b(build|make|construct|create)\b(?:(?!\b(?:and|then|to|at|in|near|for|from|inside)\b)[^.,])*\b(house|home|base|farm|castle|tower|village|city|mansion|bridge|pool|shelter|hut|cabin|fort)\b/i, 'building'],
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

// msg: the chat line; opts: { prefix, players: names of other players online }
function classify (msg, { prefix = '@claude', players = [] } = {}) {
  msg = String(msg).trim()
  if (/^!stop$/i.test(msg)) return { kind: 'stop', how: '!stop' }
  if (/^@(cancel|cancle)\b/i.test(msg)) return { kind: 'cancel' }
  const m = msg.match(new RegExp(`^${esc(prefix)}(?![\\w])[\\s,:]*`, 'i'))
  if (!m) return { kind: 'ignore' }
  const text = msg.slice(m[0].length).trim()
  if (!text || NOISE.test(text)) return { kind: 'ignore', text }
  if (/^(cancel|cancle)\b/i.test(text)) return { kind: 'cancel', text }
  if (/^(stop|stay|stop following( me)?)[.!]*$/i.test(text)) return { kind: 'stop', how: `${prefix} ${text}`, text }
  if (isHarm(text, players)) return { kind: 'reject', reply: 'harm', reason: 'harm to players', text }
  if (OFF_TOPIC.some(r => r.test(text))) return { kind: 'reject', reply: 'unknown', reason: 'off-topic', text }
  if (VAGUE.test(text)) return { kind: 'reject', reply: 'unknown', reason: 'too vague', text }
  const playbooks = optimization.match(text)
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

module.exports = { classify, answer }
