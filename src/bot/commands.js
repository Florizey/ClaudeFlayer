'use strict'
// What the agent can call: each command with its arguments and what it does. How it is done: skills.js and movement.js. Also
// reads simple orders ("bring me 2 stacks of wood") straight into commands, so the agent is not needed for them.
// Never loads the behaviour code: listener_api.js prints this help. After an edit: sender_api.js reload.
//   about     one line: what the task is for
//   help      command -> [arguments, what it does]; hints: how to choose. Both are printed under a matching order: keep them short
//   triggers  regex on the order text: an order that matches gets the help of this task
const crypto = require('crypto')

const TASKS = {
  orders: {
    about: 'plans, the queue, talking to players',
    help: {
      plan: ['id= steps=[{"cmd":..,"args":{..}},...] [check=[..]]', 'all steps of an order at once; the bot runs and checks them, you hear again only on a problem'],
      queue: ['', 'orders running and waiting, with their IDs'],
      progress: ['id=', 'plan, step and check of one order'],
      say: ['msg=<key> [id=] [item=]', 'send a message; harm, unknown, cant, notFound also end that order'],
      reply: ['text= [id=]', 'answer casual talk: playful, at most 5 words; ends that order'],
      answer: ['text= [id=]', 'answer a question, one short factual line; running orders go on'],
      cancel: ['id=', 'end one order without a message'],
      stop: ['', 'stop everything, empty the queue, stay put until the next order'],
      state: ['', 'position, health, food, orders, nearby, inventory'],
      nearby: ['[radius=]', 'players, mobs and items around'],
      use: ['x= y= z=', 'right-click a door, lever or button'],
      press: ['keys=forward,jump face=north ms=800', 'raw keys, last resort'],
      playbooks: ['', 'list the tasks'],
      playbook: ['name=<task>', 'help of one task'],
      events: ['n=', 'what happened last'],
      status: ['', 'connected or not'],
      reload: ['', 'load changed files'],
      quit: ['', 'leave the server'],
      connect: ['', 'join again'],
      shutdown: ['', 'end the bot process']
    }
  },
  building: {
    about: 'placing blocks, houses and other structures',
    help: {
      house: ['player= [size= height= wall= roof= door= doorSide= name=] [x= y= z=]', 'box house on a flat spot it finds near the player; asks for confirmation and missing blocks'],
      build: ['blocks=[[x,y,z,item],...] [name= owner=]', 'any shape, in order (long: blocks=@file.json)'],
      place: ['item= x= y= z=', 'one block'],
      findsite: ['player= size=', 'a flat free spot']
    },
    triggers: /\b(build|place|put|house|home|base|wall|tower|bridge|shelter|hut|farm|pool|roof|floor)\b/i
  },
  combat: {
    about: 'fighting mobs',
    help: {
      attack: ['target=<mob> [count=] [baby=true]', 'kill them; searches further away by itself. Baby animals only with baby=true, only when the player asks for a baby. Never creepers'],
      hunt: ['target=<mob> count=<mobs>|items=<pieces> player= [item=]', 'kill, collect all drops and hand them over (items= counts pieces of item, default its meat)']
    },
    hints: ['A player says a mob attacks them and the bot does nothing → attack.'],
    triggers: /\b(kill|attack|fight|hunt|slay|defend|protect|zombies?|skeletons?|creepers?|spiders?|endermen|enderman|phantoms?|witch|slimes?|pigs?|cows?|sheep|chickens?|mobs?|monsters?|beef|meat|wool|leather|feathers?)\b/i
  },
  equipment: {
    about: 'armor, weapons, held items (best ones are used automatically)',
    help: {
      equip: ['item= [dest=hand|head|torso|legs|feet]', 'hold or wear it'],
      arm: ['', 'iron armor, iron tools and a shield for itself: gets the iron and wood for what is missing, makes it, puts it on. A player writes @arm. By itself before an order of more than 6 stacks of ore']
    },
    triggers: /\b(arm|armor|armour|helmet|chestplate|leggings|boots|sword|weapon|equip|wear|hold)\b/i
  },
  food: {
    about: 'gathering food, cooking. Eating is automatic; when hungry it asks for food and picks up what is dropped for it',
    help: {
      food: ['player= [count=pieces] [meat=true]', 'everything to eat within 64 blocks of the player, cooked, handed over: animals, berries, crops, what lies around. Asks before it takes what belongs to somebody'],
      cook: ['[item=<raw or cooked>|all] [count=] [player=]', 'cooks what it carries, hunts what is missing; finds or makes a furnace and fuel. With player= it is handed over']
    },
    triggers: /\b(food|eat|hungry|hunger|starving|feed|cook(ed)?|roast|grill|furnace|meat|steaks?)\b/i
  },
  idle: {
    about: 'following the nearest player when there is no order',
    help: {
      idle: ['on=true|false', 'turn it on or off']
    },
    triggers: /\b(idle|by default|when (you are|you're) free)\b/i
  },
  items: {
    about: 'giving, collecting, chests, crafting',
    help: {
      give: ['player= item= count=', 'hand over something it carries; checks that it was picked up'],
      collect: ['[item=] [radius=] [player=]', 'pick up items lying around; with player= they are handed over'],
      inventory: ['', 'what it carries'],
      drops: ['', 'items it dropped that nobody took, with coordinates'],
      deposit: ['[place=|x= y= z=] item=<name|all> [count=]', 'put into a chest (all keeps tools and food). No place: the nearest chest with room. place=base [player=]: a chest in the player\'s base; asks where it is if not known'],
      withdraw: ['[place=|x= y= z=] item= count=', 'take from a chest; no place: the nearest chest that has it'],
      craft: ['item= count=(items wanted, not recipe runs)', 'makes planks, sticks and a table itself and gets the wood for them. Other things missing: got by itself when they can be dug, else the error names them. Diamond and netherite things: asks the player first'],
      drop: ['item=<name|all> [count=]', 'drop on the spot']
    },
    triggers: /\b(give|drop|collect|pick up|chest|barrel|store|deposit|withdraw|take|craft|make|inventory)\b/i
  },
  memory: {
    about: 'places, notes, saved data of each server',
    help: {
      remember: ['name= [player=|x= y= z=] [x2= y2= z2=] [owner= note=]', 'save a place; with a second corner it is also protected ("this is my house")'],
      forget: ['name=', 'delete one place and its zone'],
      places: ['', 'list'],
      note: ['text=', 'save a note'],
      notes: ['', 'list'],
      worlds: ['', 'servers with saved data'],
      forgetworld: ['[name=<host>:<port>]', 'delete ALL saved data of a server, asks first']
    },
    hints: ['"forget my house" → forget, never forgetworld. Unclear which world → say msg=cant.'],
    triggers: /\b(remember|forget|notes?|places?|this is my|where is|(delete|remove|wipe|erase|clear|reset)\b.*\b(worlds?|servers?|memory|memories|everything|all (the )?(data|info\w*)))\b/i
  },
  mining: {
    about: 'digging, gathering, bringing blocks',
    help: {
      bring: ['player= block= count=|stacks= [item=]', 'gets what is missing and hands it over; the one command for "bring / gather / collect N <block>". block=wood: any kind; planks work too'],
      mine: ['block= count=|stacks=', 'only gather, keep it'],
      dig: ['x= y= z=', 'one exact block; asks the player if it is part of a build'],
      findblock: ['block= [count=]', 'nearest positions'],
      tool: ['block=', 'which tool it needs, and whether it has one'],
      block: ['x= y= z=', 'what is there']
    },
    hints: ['Tool missing, nothing found: the bot searches further, asks or tells the player by itself.'],
    triggers: /\b(mine|dig|gather|get|bring|fetch|collect|stone|cobble(stone)?|dirt|sand|gravel|clay|ores?|coal|iron|gold|copper|diamonds?|redstone|lapis|emerald|stacks?)\b/i
  },
  movement: {
    about: 'going places, coming to and following players, doors, boats',
    help: {
      come: ['player=', 'walk up to them ("come here")'],
      follow: ['player=', 'keep following at 7 blocks, until the next order'],
      goto: ['place=|player=|x= y= z=', 'walk there. place=base [player=]: the player\'s base (asks where it is if not known)'],
      walk: ['blocks= [dir=north]', 'a few steps'],
      look: ['player=|x= y= z=', 'turn the head'],
      climb: ['', 'out of a hole, cave or mine: back the way it came down, else a new staircase up'],
      stairs: ['depth=', 'only dig a staircase that many blocks down'],
      board: ['[player=]', 'sit in a boat near the player (done by itself when they sit in one)'],
      leave: ['', 'get out of the boat, or out of bed'],
      sleep: ['', 'lies down in the nearest empty bed, at night. It stays there until the morning, the next order or danger']
    },
    triggers: /\b(go|goto|come|walk|follow|move|travel|return|stay|wait here|boat|climb|sleep|bed|nap|wake)\b/i
  },
  protection: {
    about: 'never break what players built',
    help: {
      check: ['x= y= z=', 'free, or why it is protected'],
      zones: ['', 'list'],
      protect: ['name= x= y= z= x2= y2= z2= owner=', 'protect a box']
    },
    triggers: /\b(dig|break|destroy|remove|tear down|clear|tunnel|demolish)\b/i
  },
  wood: {
    about: 'trees, logs, planks: use the mining commands with block=wood, oak_log, planks ...',
    triggers: /\b(wood|woods|logs?|trees?|timber|lumber|planks?)\b/i
  }
}

const guides = {}
for (const [name, { about, help = {}, hints = [] }] of Object.entries(TASKS)) {
  guides[name] = [`# ${name}: ${about}`, ...Object.entries(help).map(([c, [args, does]]) => `${c}${args ? ' ' + args : ''} → ${does}`), ...hints.map(h => `- ${h}`)].join('\n')
}
// in: task name → out: { about, help, guide }; guide = the text the agent reads
function get (name) {
  if (!TASKS[name]) throw new Error(`no task "${name}". Tasks: ${Object.keys(TASKS).join(', ')}`)
  return { about: `${name}: ${TASKS[name].about}`, help: TASKS[name].help || {}, guide: guides[name] }
}
const described = Object.assign({}, ...Object.values(TASKS).map(t => t.help || {}))

// ================================================================ plans of the agent: is every step a command, with what it needs?
const NEEDS = {
  bring: ['block'], mine: ['block'], dig: ['x', 'y', 'z'], give: ['item'], craft: ['item'], deposit: ['item'], withdraw: ['item'], drop: ['item'], equip: ['item'],
  attack: ['target'], hunt: ['target'], place: ['item', 'x', 'y', 'z'], build: ['blocks'], remember: ['name'], forget: ['name'], note: ['text'],
  protect: ['name', 'x', 'y', 'z', 'x2', 'y2', 'z2'], use: ['x', 'y', 'z'], stairs: ['depth']
}
const FOR_PLAYER = ['bring', 'give', 'hunt', 'come', 'follow', 'house', 'board'] // player= is whoever gave the order, unless named
const NOT_A_STEP = ['plan', 'queue', 'progress', 'cancel', 'stop', 'answer', 'reply', 'events', 'status', 'reload', 'quit', 'connect', 'shutdown', 'playbook', 'playbooks']
// in: steps as the agent sent them, the player of the order → out: the same, complete; throws a text that says what is wrong
function complete (steps, player) {
  if (!Array.isArray(steps) || !steps.length) throw new Error('steps must be a list: [{"cmd":"bring","args":{"block":"wood","count":3}}]')
  if (steps.length > 40) throw new Error('at most 40 steps')
  return steps.map((s, i) => {
    const cmd = s && s.cmd; const args = { ...(s && s.args) }
    if (!described[cmd] || NOT_A_STEP.includes(cmd)) throw new Error(`step ${i + 1}: "${cmd}" is no command for a plan`)
    if (args.stacks !== undefined) { args.count = args.stacks * 64; delete args.stacks }
    if (args.count !== undefined && !(Number(args.count) > 0)) throw new Error(`step ${i + 1}: count=${args.count}`)
    if (cmd === 'follow' && i < steps.length - 1) throw new Error('follow goes on until the next order: it must be the last step')
    if (FOR_PLAYER.includes(cmd) && !args.player) args.player = player
    const missing = (NEEDS[cmd] || []).filter(k => args[k] === undefined || args[k] === '')
    if (missing.length) throw new Error(`step ${i + 1}: ${cmd} needs ${missing.join(', ')}`)
    return { cmd, args }
  })
}

// ================================================================ simple orders: read by code, strictly. Anything unclear → null, the agent reads it
const NUMBERS = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, twenty: 20, some: 8, 'a few': 4, 'a couple of': 2, 'a couple': 2, 'a dozen': 12, 'half a stack of': 32, 'half a stack': 32, 'a stack of': 64, 'a stack': 64 }
const NUM = `(?:(\\d+|${Object.keys(NUMBERS).sort((a, b) => b.length - a.length).join('|')}) (?:(stacks?)(?: of)? |(?:pieces?|blocks?|bits?) of )?)?`
const POLITE = /^(?:(?:hey|ok|okay|so|and|now|then|please|pls|plz|just|quickly) )+|(?: (?:please|pls|plz|now|quickly|thanks|thank you|thx|asap))+$/g
const ASKED = /^(?:can|could|would|will) (?:you|u) (?:please )?|^i (?:need|want)(?: you)? to |^go and |^go (?=(?:get|mine|kill|hunt|chop|cut|collect|gather|find|bring|fetch) )/
// what players call things → the block or item they mean
const WORDS = {
  wood: 'wood', log: 'wood', tree: null, leaves: 'leaves', leaf: 'leaves', timber: 'wood', stone: 'stone', rock: 'stone', cobble: 'stone', cobblestone: 'stone', plank: 'planks', wooden_plank: 'planks', wood_plank: 'planks',
  coal: 'coal', iron: 'raw_iron', iron_ore: 'raw_iron', raw_iron: 'raw_iron', copper: 'raw_copper', copper_ore: 'raw_copper', gold: 'raw_gold', gold_ore: 'raw_gold', coal_ore: 'coal', diamond: 'diamond', diamond_ore: 'diamond',
  redstone_dust: 'redstone', redstone_ore: 'redstone', lapis: 'lapis_lazuli', lapis_ore: 'lapis_lazuli', emerald_ore: 'emerald', clay: 'clay_ball', meat: null, food: null, raw_beef: 'beef', steak: 'cooked_beef', cooked_pork: 'cooked_porkchop', cooked_steak: 'cooked_beef', cooked_potato: 'baked_potato', pork: 'porkchop', raw_porkchop: 'porkchop',
  raw_chicken: 'chicken', raw_mutton: 'mutton', table: 'crafting_table', workbench: 'crafting_table', wool: 'white_wool', grass: null, door: 'oak_door'
}
const FROM_MOB = { beef: 'cow', leather: 'cow', porkchop: 'pig', mutton: 'sheep', white_wool: 'sheep', chicken: 'chicken', feather: 'chicken', rabbit: 'rabbit', rabbit_hide: 'rabbit' }
const FROM_ORE = { coal: 'coal_ore', raw_iron: 'iron_ore', raw_copper: 'copper_ore', raw_gold: 'gold_ore', diamond: 'diamond_ore', redstone: 'redstone_ore', lapis_lazuli: 'lapis_ore', emerald: 'emerald_ore', clay_ball: 'clay', cobblestone: 'stone', cobbled_deepslate: 'deepslate' }

const single = w => [w, w.replace(/ies$/, 'y'), w.replace(/(ch|sh|x|ss)es$/, '$1'), w.replace(/s$/, '')]
// in: words of the player → out: an item name of this version ("wood" and "planks" count too), or null
function itemOf (words, registry) {
  for (const w of single(words.trim().replace(/^(?:the|any|more|raw) (?=\w)/, m => m === 'raw ' ? m : '').replace(/ /g, '_'))) {
    if (w in WORDS) return WORDS[w]
    if (registry.itemsByName[w]) return w
  }
  return null
}
const mobOf = (words, registry) => single(words.trim().replace(/ /g, '_')).find(w => registry.entitiesByName[w] && !['player', 'item'].includes(w)) || null
// in: item → out: the step that gets it from the world and hands it over; null: code does not know how
// have(item): how many it carries. artificial: regex of names only players make (tuning.js protection)
function obtain (item, count, player, { registry, have = () => 0, artificial = /$^/, drops = {} }) {
  if (item === 'wood' || item === 'leaves' || item === 'planks' || /_planks$/.test(item)) return { cmd: 'bring', args: { player, block: item, count } }
  // bring also when it carries enough: it hands over what it has, and replaces what the way to the player costs
  if (item === 'stone' || FROM_ORE[item]) return { cmd: 'bring', args: { player, block: item === 'stone' ? 'stone' : FROM_ORE[item], count } }
  if (FROM_MOB[item] && have(item) < count) return { cmd: 'hunt', args: { player, target: FROM_MOB[item], items: count, item: item === 'white_wool' ? '*_wool' : item } }
  if (/^cooked_|^baked_potato$/.test(item)) return { cmd: 'cook', args: { item, count, player } }
  const block = registry.blocksByName[item]
  const itself = block && (block.drops || []).some(d => (typeof d === 'object' ? (d.drop.id ?? d.drop) : d) === registry.itemsByName[item].id)
  if (itself && block.diggable && !artificial.test(item) && !drops[item]) return { cmd: 'bring', args: { player, block: item, count } }
  return have(item) >= count ? { cmd: 'give', args: { player, item, count } } : null
}

const COMMAND_WORDS = 'bring|get|fetch|gather|collect|mine|dig up|dig|chop down|chop|cut down|cut|harvest|find|grab|give|hand|pass|need|kill|hunt|slay|attack|fight|craft|make|come|follow|go|walk|put|store|deposit|take|withdraw|drop|pick up|build|equip|remember|get in|get out'
const TO_ME = '(?: (?:to|for) me)?(?: here)?'
// Each entry: [pattern, (match, env) → step, list of steps, or null]. env: { player, registry, have, places, craftable ... }
const n = (num, stacks) => (num === undefined ? 1 : NUMBERS[num] ?? Number(num)) * (stacks ? 64 : 1)
const SIMPLE = [
  [/^(?:come|come here|come to me|come over(?: here)?|come back|get (?:over )?here|return to me|over here)$/, (m, e) => ({ cmd: 'come', args: { player: e.player } })],
  [/^(?:follow|follow me|come with me|stay with me)$/, (m, e) => ({ cmd: 'follow', args: { player: e.player } })],
  [/^(?:go|walk|goto|move|travel|run) (?:to )?(?:x ?)?(-?\d+)[ ,]+(?:y ?)?(-?\d+)[ ,]+(?:z ?)?(-?\d+)$/, m => ({ cmd: 'goto', args: { x: +m[1], y: +m[2], z: +m[3] } })],
  [/^(?:go|walk|goto|move|travel|run) (?:to )?(?:x ?)?(-?\d+)[ ,]+(?:z ?)?(-?\d+)$/, m => ({ cmd: 'goto', args: { x: +m[1], z: +m[2] } })],
  [/^(?:go|walk|run|return|go back) (?:to )?(?:my |the |our )?(?:home|base)$/, (m, e) => ({ cmd: 'goto', args: { place: 'base', player: e.player } })],
  [/^(?:go|walk|run|return|go back) to (?:my |the |our )?(.+)$/, (m, e) => { const p = e.places.find(k => k.toLowerCase() === m[1]); return p ? { cmd: 'goto', args: { place: p } } : null }],
  [/^(?:get|sit|hop|jump) (?:in|into|on) (?:the |a |my )?boat$/, (m, e) => ({ cmd: 'board', args: { player: e.player } })],
  [/^(?:get out(?: of (?:the )?boat)?|leave (?:the )?boat)$/, () => ({ cmd: 'leave', args: {} })],
  [/^(?:(?:go|get) (?:to )?(?:sleep|bed)|(?:go )?(?:take|have|get) (?:a |some )?(?:nap|sleep|rest)|sleep(?: (?:now|here|tonight|with me|(?:in|on) (?:the|a|your|that|this) (?:nearest |closest )?(?:empty )?bed))?|(?:lie|lay) down(?: (?:in|on) (?:the|a|your) bed)?|(?:get|hop|jump) (?:in|into) (?:the |a |your )?bed|use (?:the |a |your )?bed)$/, () => ({ cmd: 'sleep', args: {} })],
  [/^(?:wake up|get up|stand up|(?:get|come) out of (?:the |your )?bed|leave (?:the |your )?bed)$/, () => ({ cmd: 'leave', args: {} })],
  [/^(?:climb (?:out|up)|get out of (?:the |that )?(?:hole|cave|mine|pit))$/, () => ({ cmd: 'climb', args: {} })],
  [/^(?:pick up|collect|grab) (?:the |all |all the |these |those )?(?:items?|drops?|stuff|everything|loot)(?: (?:here|around|on the ground|from the ground|lying around))*$/, (m, e) => ({ cmd: 'collect', args: { player: e.player } })],
  [/^(?:put|store|deposit|stash|dump) (?:all |all of |everything|your |the |all your )*(?:stuff|items|inventory|things)?(?: (?:in|into|to) (?:the |my |a |any |nearest |the nearest )?(chest|barrel|base|home))?$/, (m, e) => ({ cmd: 'deposit', args: { item: 'all', ...(/base|home/.test(m[1]) ? { place: 'base', player: e.player } : {}) } })],
  [`^(?:put|store|deposit|stash) (?:the |your )?${NUM}(.+?) (?:in|into|to) (?:the |my |a |any |nearest |the nearest )?(chest|barrel|base|home)$`, (m, e) => {
    const item = itemOf(m[3], e.registry); if (!item || !e.have(item)) return null
    return { cmd: 'deposit', args: { item, ...(m[1] ? { count: n(m[1], m[2]) } : {}), ...(/base|home/.test(m[4]) ? { place: 'base', player: e.player } : {}) } }
  }],
  [`^(?:take|get|withdraw|grab|bring|bring me|get me) ${NUM}(.+?) (?:from|out of) (?:the |my |a |that |nearest |the nearest )?(?:chest|barrel)$`, (m, e) => {
    const item = itemOf(m[3], e.registry); if (!item || !e.registry.itemsByName[item]) return null
    return [{ cmd: 'withdraw', args: { item, count: n(m[1], m[2]) } }, { cmd: 'give', args: { player: e.player, item, count: n(m[1], m[2]) } }]
  }],
  [`^(?:kill|hunt|slay|attack|fight) (?:me )?(?:the |that |this |all |all the )?${NUM}(.+?)(?: (?:and bring|for) .*)?$`, (m, e) => {
    const young = /^baby /.test(m[3]); const target = mobOf(m[3].replace(/^baby /, ''), e.registry); if (!target) return null
    if (young) return { cmd: 'attack', args: { target, count: n(m[1], m[2]), baby: true } } // they drop nothing
    return e.animals[target] ? { cmd: 'hunt', args: { player: e.player, target, count: n(m[1], m[2]) } } : { cmd: 'attack', args: { target, count: n(m[1], m[2]) } }
  }],
  [`^(?:craft|make) (?:me )?${NUM}(.+?)${TO_ME}$`, (m, e) => {
    const item = itemOf(m[3], e.registry); const count = n(m[1], m[2])
    if (item === 'planks' || /_planks$/.test(item || '')) return { cmd: 'bring', args: { player: e.player, block: item, count } }
    return item && e.craftable(item) ? [{ cmd: 'craft', args: { item, count } }, { cmd: 'give', args: { player: e.player, item, count } }] : null
  }],
  [`^(?:drop|throw away|throw out) (?:the |your |all |all your )?${NUM}(.+?)$`, (m, e) => {
    if (/^(everything|all|it all|items|stuff|inventory)$/.test(m[3])) return { cmd: 'drop', args: { item: 'all' } }
    const item = itemOf(m[3], e.registry); return item && e.have(item) ? { cmd: 'drop', args: { item, ...(m[1] ? { count: n(m[1], m[2]) } : {}) } } : null
  }],
  [/^(?:arm(?: yourself| up)?|gear (?:yourself )?up)$/, () => ({ cmd: 'arm', args: {} })],
  [/^(?:equip|hold|wear|put on) (?:the |your |a |an )?(.+)$/, (m, e) => { const item = itemOf(m[1], e.registry); return item && e.have(item) ? { cmd: 'equip', args: { item, dest: /helmet/.test(item) ? 'head' : /chestplate/.test(item) ? 'torso' : /leggings/.test(item) ? 'legs' : /boots/.test(item) ? 'feet' : 'hand' } } : null }],
  [/^(?:bring|get|fetch|gather|collect|find|grab|give|hunt|need|want)(?: over)?(?: (?:me|us))? (?:(\d+) (?:pieces? of )?|(?:some|any|all(?: of)?(?: the)?|the|more|some more|a bit of|a lot of|lots of) )?(?:cooked )?(food|meat|something to eat|things to eat)(?: (?:to|for) (?:me|us))?(?: here)?$/, (m, e) => ({ cmd: 'food', args: { player: e.player, ...(m[1] && { count: +m[1] }), ...(m[2] === 'meat' && { meat: true }) } })],
  [/^(?:cook|roast|grill|fry|smelt)(?: me| us)?(?: (?:some|all(?: of)?|the|your|my|this|these|that|it|them|everything|meat|food|raw))+(?:,? (?:and |then )*(?:bring|give|hand)(?: (?:it|them|me|this|that|back|to))*)?$/, (m, e) => /^smelt/.test(m[0]) ? null : { cmd: 'cook', args: { item: 'all', player: e.player } }],
  [`^(?:cook|roast|grill|fry)(?: me| us)? (?:all |the |your |my )*${NUM}(.+?)(?:,? (?:and |then )*(?:bring|give|hand)(?: (?:it|them|me|this|that|back|to))*)?${TO_ME}$`, (m, e) => { const item = itemOf(m[3], e.registry); return item && /^(beef|porkchop|mutton|chicken|rabbit|cod|salmon|potato|cooked_.*|baked_potato)$/.test(item) ? { cmd: 'cook', args: { item, ...(m[1] && m[1] !== 'some' ? { count: n(m[1], m[2]) } : {}), player: e.player } } : null }],
  [/^(?:build|make|construct) (?:me )?(?:a |the )?(?:small |little |simple |tiny )?(?:house|hut|shelter|cabin)(?: (?:here|for me|near me))*$/, (m, e) => ({ cmd: 'house', args: { player: e.player } })],
  [/^(?:remember|save|this is|that is|here is) (?:this (?:place )?as |this is |that this is )?(?:my |our |the )?(base|home|house)(?: here)?$/, (m, e) => ({ cmd: 'remember', args: { name: `${e.player} base`, player: e.player, owner: e.player } })],
  [`^(?:bring|get|fetch|gather|collect|mine|dig up|dig|chop down|chop|cut down|cut|harvest|find|grab|give|hand|pass|need|want)(?: over)?(?: (?:me|us|be))? (?:the )?${NUM}(.+?)${TO_ME}$`, (m, e) => {
    const item = itemOf(m[3], e.registry); if (!item) return null
    const count = n(m[1], m[2])
    const step = obtain(item, count, e.player, e)
    if (step) return step
    return e.craftable(item) ? [{ cmd: 'craft', args: { item, count } }, { cmd: 'give', args: { player: e.player, item, count } }] : null
  }]
].map(([r, make]) => [r instanceof RegExp ? r : new RegExp(r), make])

// in: order text, env → out: steps, or null when any part of it is not simple. "3 wood and 5 stone" keeps the verb.
function direct (text, env) {
  const clean = t => { let was; do { was = t; t = t.replace(POLITE, '').replace(ASKED, '').trim() } while (t !== was); return t }
  const t = clean(String(text).toLowerCase().replace(/['’`]/g, '').replace(/^i (?:need|want) (?!to|you)/, 'bring me ').replace(/[.!?]+$/g, '').replace(/[^\p{L}\p{N}_,;& -]+/gu, ' ').replace(/\s+/g, ' ').trim())
  if (!t) return null
  const e = { places: [], animals: {}, have: () => 0, craftable: () => false, ...env }
  const one = part => {
    for (const [r, make] of SIMPLE) { const m = r.exec(part); if (m) { const s = make(m, e); if (s) return [].concat(s) } }
    return null
  }
  const whole = one(t)
  if (whole) return whole
  const parts = t.split(/ ?[,;] ?(?:and |then |and then )?| (?:and then|then|and|&) /).map(p => clean(p)).filter(Boolean)
  if (parts.length < 2 || parts.length > 6) return null
  const steps = []; let verb = ''
  for (const p of parts) {
    const m = new RegExp(`^(${COMMAND_WORDS})\\b(?: me\\b)?`).exec(p)
    if (m) verb = m[0]
    const s = one(p) || (!m && verb && one(`${verb} ${p}`))
    if (!s) return null
    steps.push(...s)
  }
  return steps
}

module.exports = {
  get,
  complete,
  direct,
  obtain,
  itemOf,
  described,
  names: () => Object.keys(TASKS),
  // in: order text → out: names of the tasks it is about
  match: text => Object.keys(TASKS).filter(k => TASKS[k].triggers && TASKS[k].triggers.test(text)),
  // changes when a command changes: plans saved before that are thrown away
  version: crypto.createHash('md5').update(JSON.stringify(described) + JSON.stringify(NEEDS)).digest('hex').slice(0, 8)
}
