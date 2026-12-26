'use strict'
// Questions about the bot itself, answered by code with facts, at once, also in the middle of an order: health, food,
// position, what it carries, what it has collected. in: text → out: a line, or null (then Claude answers: bot.js, `answer`).
// Which messages are questions at all: filter.js. How the work goes: smalltalk.js progress(). `ctl.js reload` applies edits.
const plain = text => text.toLowerCase().replace(/['’`]/g, '').replace(/[^\p{L}\p{N}_]+/gu, ' ').trim()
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
  const t = plain(text).replace(/^(?:(?:hey|and|so|ok|okay|please) )+/, '').replace(/^(?:(?:can|could|would|will) you )?(?:please )?(?:tell|show) me /, '')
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
  const sameThing = !what || (fits && fits(w && w.block === 'wood' ? 'oak_log' : thing || '')) || (thing && what.replace(/s$/, '') === thing.replace(/_/g, ' '))
  if (verb && verb !== 'carrying' && thing && w.done !== undefined && sameThing) {
    if (w.target) return `${w.done} of ${w.count || 1} ${w.target} so far.`
    const got = w.before === undefined ? 0 : Math.max(0, (inv[w.item] || 0) - w.before)
    const early = a.mineArgs && a.count ? Math.max(0, a.count - w.count) : 0 // carried before the work began
    const lying = w.done - got // dug, still on the ground
    return `Collected ${got + early} of ${early + (w.count || 1)} ${w.block}${lying > 0 ? `, ${lying} more to pick up` : ''}.`
  }
  if (!what) return verb ? (Object.keys(inv).length ? `Carrying ${list(inv)}.` : 'Nothing yet.') : null
  if (!fits) return null
  const have = only(fits); return Object.keys(have).length ? `I have ${list(have)}.` : `I have no ${what}.`
}
module.exports = { facts }
