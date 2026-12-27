'use strict'
// What the bot answers by itself, at once, without the agent. `sender_api.js reload` applies edits.
// Tone: never insult or mock the player, whatever they say; jokes are about the bot itself or about blocks. Anything about
// work (orders, progress) and about itself (health, items) is answered with facts, no jokes.

// ================================================================ small talk. in: text → out: a short playful line, or null. Every line has at most MAX_WORDS words (tests/check.js
// looks); picked at random, never the same twice in a row. What is not listed goes to the agent, who answers with `reply`
const MAX_WORDS = 5

// The whole message must match (greeting, bot name and punctuation are already gone), so orders never end up here.
const CASUAL = [
  [/(how are|how r|hows|how is) (you|u|ya|it going|life)( doing)?( today)?|how do you feel|(are )?you (ok|okay|good|alright)|whats? up|wassup|sup/, ['Blocky, but fine', 'Better than a creeper', 'Living the cubic dream', 'Still not in lava']],
  [/(are|r) (you|u) (an? )?(real )?(ai|bot|robot|machine|human|real|person|chatgpt|claude|alive|npc)( or .*)?|you(re| are) (an? )?(ai|bot|robot)( right)?/, ['100% bot, 0% sleep', 'Yep, AI. Beep boop', 'AI with a pickaxe']],
  [/how old (are|r) (you|u)|whats? (is )?your age|when (were you born|is your birthday)/, ['Younger than your cobblestone', 'Three creepers old', 'Age? I count ticks']],
  [/who (are|r) (you|u)|whats? (is )?your name|introduce yourself/, ['{bot}, professional block puncher', "{bot}. I fetch stuff"]],
  [/who (made|created|built|programmed) (you|u)|who(s| is) your (creator|owner|boss|dad|father|mom|mother)/, ['Someone with much patience', 'Crafted on a workbench']],
  [/where (are|r) (you|u) from|where do (you|u) (live|come from)/, ['Chunk zero, block zero', 'Next to your chest']],
  [/do (you|u) (like|love) (me|us)|(are we|we are) friends?|will you marry me|i (love|like) (you|u)/, ['You rank above diamonds', 'You had me at dirt']],
  [/do (you|u) (ever )?(sleep|eat|get tired|dream)|(are )?you (tired|hungry|sleepy)/, ['Sleep? Phantoms fear me', 'Only when bread appears']],
  [/(do (you|u) have|have you got|got) (feelings|emotions|friends|a (girlfriend|boyfriend|family|soul|heart))/, ['Just my trusty pickaxe', 'Yes, twenty half hearts']],
  [/whats? (is )?your (favou?rite|fav) (block|food|mob|thing|colou?r|item)|do (you|u) like (minecraft|dirt|creepers)/, ['Dirt. Underrated classic', 'Anything but creepers']],
  [/(are )?you (scared|afraid)( of .*)?|what are you (scared|afraid) of/, ['Creepers. Always creepers', 'Only of gravel']],
  [/(tell|say) (me )?(a joke|something funny)|make me laugh|joke/, ['My armor. Oh wait', 'Creeper walks in. Boom', 'My pathfinding skills']],
  [/(you(re| are)?|u r) (so |very |really )?(cool|funny|awesome|great|smart|cute|amazing|the best)|good (bot|boy|job)|i am proud of you/, ['Thanks! Blushing in pixels', 'Thank you :3']],
  [/(you(re| are)?|u r) (so |very |really )?(stupid|dumb|bad|useless|slow|ugly|annoying|an? idiot|trash|noob)|bad bot|noob/, ["Noted. I'll do better", 'Sorry, still learning blocks', "Fair. I'll improve"]],
  [/(thanks?|thank (you|u)|thx|ty)( so much| a lot| very much)?/, ['Anytime :3', 'Tips in diamonds, please']],
  [/(bye|goodbye|good ?night|gn|see (you|ya)|cya)( later| soon)?/, ['Mind the creepers', 'Bye! Lock your chest']]
]

// Far too serious for a block bot. TOPIC words are never about Minecraft; a "why/how/explain" question reaches this
// only after the agent judged that it has nothing to do with the game.
const TOPIC = /\b(game theory|quantum|relativity|philosoph\w*|calculus|algebra|geometry|physics|economics|psychology|astronomy|homework|essay|thesis|equation|theorem|meaning of life|black holes?)\b/i
const LECTURE = /^(can|could|would|will)? ?(you )?(please )?(explain|teach|define|describe|prove|solve|summari[sz]e|analy[sz]e|compare|write|translate|why|how (do|does|did|can|is|are|to)|what (is|are) the (difference|reason|purpose))\b/i
const PROFESSOR = ["I'm not a professor man", 'I only studied dirt', 'Ask a villager, maybe', 'My brain is cobblestone', 'Too deep, still at bedrock']

// Questions about the work. The first kind is small talk while the bot has nothing to do.
const HOW_GOES = /(how is|hows) (it|that|everything|work|the \w+) (going|coming along|looking)/
const PROGRESS = /(any |whats? (is )?(the |your )?|how is (the |your )?|hows (the |your )?)?(progress|status|eta)( so far| report| update)?|any updates?|(are (you|we|u) |is it )(done|ready|finished|busy|working|still working)( yet| now| on it)?|(done|ready|finished) yet|how (much|many)( \w+)? (is |are |do you have )?left|how (much )?long(er)?( will it take| left)?|how far (are you|along)|what(s| are| is) (you|u|your) (doing|working on|task)( now| right now)?/

// in: message, orders (src/bot/orders.js) → out: a factual line, or null
function progress (text, orders) {
  const t = plain(text)
  const is = r => new RegExp(`^(?:${r.source})$`, 'u').test(t)
  const working = orders.busy()
  if (!is(PROGRESS) && !(working && is(HOW_GOES))) return null
  if (!working) return 'No active order. Ready for the next one.'
  const n = orders.waitingOrders(); const more = n > 0 ? ` ${n} more in the queue.` : ''
  const job = orders.job(); const a = (job && job.args) || {}
  if (a.giveArgs) return `Delivering ${a.giveArgs.count} ${a.giveArgs.item.replace(/[*|]\S*_/g, '')} now.${more}`
  const m = a.mineArgs || a
  return (m.done !== undefined && m.count ? `Progress: ${m.done}/${m.count} ${m.block || m.target || ''}`.trim() + '.' : 'Still working on it.') + more
}

let last = ''
function pick (lines) {
  const fresh = lines.filter(l => l !== last)
  last = fresh[Math.floor(Math.random() * fresh.length)]
  return last
}
const plain = text => text.toLowerCase().replace(/['’`]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

// in: message without greeting; name of the bot → out: line or null
function casual (text, botName = '') {
  const names = ['claude', 'bot', 'buddy', 'bro', 'man', 'dude', botName.toLowerCase()].filter(Boolean)
  const find = t => CASUAL.find(([r]) => new RegExp(`^(?:${r.source})$`, 'u').test(t))
  const all = plain(text).replace(/^(and|so|but|well|oh) /, '')
  let t = all // the same without a name in front or behind: "jarvis, how are you", "how are you bro"
  for (const n of names) { if (t.startsWith(`${n} `)) t = t.slice(n.length + 1); if (t.endsWith(` ${n}`)) t = t.slice(0, -n.length - 1) }
  const hit = find(all) || find(t)
  return hit ? pick(hit[1]).replace('{bot}', botName || 'A bot') : null
}
const words = text => String(text).trim().split(/\s+/).filter(w => /[\p{L}\p{N}]/u.test(w)).length // ":3" is one too

// ================================================================ facts about itself: health, food, position, what it carries and has collected. in: text → out: a line, or null
const plainName = text => text.toLowerCase().replace(/['’`]/g, '').replace(/[^\p{L}\p{N}_]+/gu, ' ').trim()
const ASK = '(?:(?:whats?|what is|what are|how is|hows|how much|how many|how|show|check|tell me|show me) )?(?:is |are )?(?:me )?(?:(?:your|ur|the) )?(?:current )?'
const TAIL = '(?: (?:do you have|have you got|you have|you got|have you|are you|is|at|on|left|now|right|currently|like|level|points?|status|so far|already|yet|in total|with you|on you|remaining|exactly|bro|bot))*'
const rx = s => new RegExp(`^(?:${s})$`, 'u')
const HEALTH = rx(`${ASK}(?:health ?(?:bar)?|hp|hearts?|life ?bar)${TAIL}|how healthy are you${TAIL}|are you (?:hurt|injured|low|dying|low on (?:health|hp))${TAIL}`)
const FOOD = rx(`${ASK}(?:hunger ?(?:bar)?|food ?(?:bar|level)|saturation)${TAIL}|how hungry are you${TAIL}`)
const WHERE = rx(`where (?:are|r) (?:you|u)${TAIL}|${ASK}(?:position|location|coords?|cords?|coordinates)${TAIL}`)
const HAND = rx(`what(?:s| is| are)? (?:you |it )?(?:holding|in your hands?)${TAIL}`)
const CARRY = rx(`what (?:do|have|are) you (?:have|got|carrying|carry)(?: in your (?:inventory|inv))?${TAIL}|${ASK}(?:in )?(?:your )?(?:inventory|inv|items)${TAIL}`)
const HAVE = /^(?:do you have|have you got|you got|got|are you carrying)(?: (?:a|an|any|some|enough|the))? (.+?)(?: (?:left|now|right now|with you|on you|in your (?:inventory|inv)|already|yet))*$/
const DID = '(?:collect|gather|min|cut|chop|g[oe]t|gott|found|find|bring|brought|harvest|dig|dug|pick|obtain|kill|have|had)\\w*(?: up| down)?'
const COUNT = new RegExp(`^how (?:many|much)(?: of)?(?: the)?(?: (.+?))?? (?:(?:do|did|have|has|are|is) )?(?:you|u|we)(?: (?:have|already|got))*(?: (${DID}|carrying))?${TAIL}$`)

// in: a word of the player → out: does an item (name) belong to it; null: no such thing. "logs", "wood", "axe", "oak log"
function matcher (word, registry) {
  if (/^wood(en)?( logs?)?$/.test(word)) return n => /_(log|wood|stem)$/.test(n)
  if (/^food$/.test(word)) return n => !!registry.foodsByName[n]
  const forms = [word, word.replace(/s$/, ''), word.replace(/es$/, ''), word.replace(/ies$/, 'y')].map(w => w.replace(/ /g, '_'))
  const fits = n => forms.some(w => n === w || n.endsWith(`_${w}`))
  return Object.keys(registry.itemsByName).some(fits) ? fits : null
}
// info: { bot, pos, job: the running job ({ args }) or null }
function facts (text, { bot, pos, job }) {
  const t = plainName(text).replace(/^(?:(?:hey|and|so|ok|okay|please) )+/, '').replace(/^(?:(?:can|could|would|will) you )?(?:please )?(?:tell|show) me /, '')
  const inv = {}
  for (const i of bot.inventory.items()) inv[i.name] = (inv[i.name] || 0) + i.count
  const list = o => { const e = Object.entries(o).sort((a, b) => b[1] - a[1]); return e.slice(0, 8).map(([n, c]) => `${c} ${n}`).join(', ') + (e.length > 8 ? ` and ${e.length - 8} more kinds` : '') }
  const only = fits => Object.fromEntries(Object.entries(inv).filter(([n]) => fits(n)))
  if (HEALTH.test(t)) return bot.health === undefined ? null : `Health: ${Math.ceil(bot.health)}/20.`
  if (FOOD.test(t)) return bot.food === undefined ? null : `Food: ${bot.food}/20.`
  if (WHERE.test(t)) return `I'm at ${pos.split(',').join(' ')}.`
  if (HAND.test(t)) return bot.heldItem ? `Holding ${bot.heldItem.name}.` : 'Holding nothing.'
  if (CARRY.test(t)) return Object.keys(inv).length ? `Carrying ${list(inv)}.` : 'Carrying nothing.'
  let m = HAVE.exec(t)
  if (m) {
    const fits = matcher(m[1], bot.registry); if (!fits) return null
    const have = only(fits); return Object.keys(have).length ? `Yes, ${list(have)}.` : `No, no ${m[1]}.`
  }
  m = COUNT.exec(t)
  if (!m) return null
  const [, what, verb] = m
  const fits = what && matcher(what, bot.registry)
  const a = (job && job.args) || {}
  const w = a.giveArgs ? null : a.mineArgs || a
  const thing = w && (w.item || w.block || w.target)
  const sameThing = !what || (fits && fits(w && w.block === 'wood' ? 'oak_log' : String(thing || '').replace('*', 'oak'))) || (thing && what.replace(/s$/, '') === thing.replace(/_/g, ' '))
  if (verb && verb !== 'carrying' && thing && w.done !== undefined && sameThing) {
    if (w.target) return `${w.done} of ${w.count || 1} ${w.target} so far.`
    const mine = new RegExp(`^${String(w.item).replace(/\*/g, '\\w*')}$`)
    const got = w.before === undefined ? 0 : Math.max(0, Object.entries(inv).reduce((n, [k, c]) => n + (mine.test(k) ? c : 0), 0) - w.before)
    const early = a.mineArgs && a.count ? Math.max(0, a.count - w.count) : 0 // carried before the work began
    const lying = w.done - got // dug, still on the ground
    return `Collected ${got + early} of ${early + (w.count || 1)} ${w.block}${lying > 0 ? `, ${lying} more to pick up` : ''}.`
  }
  if (!what) return verb ? (Object.keys(inv).length ? `Carrying ${list(inv)}.` : 'Nothing yet.') : null
  if (!fits) return null
  const have = only(fits); return Object.keys(have).length ? `I have ${list(have)}.` : `I have no ${what}.`
}

module.exports = {
  facts,
  MAX_WORDS,
  words,
  casual,
  progress,
  tooSerious: text => TOPIC.test(text),
  lecture: text => TOPIC.test(text) || LECTURE.test(text),
  professor: () => pick(PROFESSOR),
  lines: () => [...CASUAL.flatMap(([, l]) => l), ...PROFESSOR]
}
