'use strict'
// Numbers and block lists: ranges, timeouts, limits. No logic; the code reads them with ctx.opt('<task>'). Movement has its own
// settings, at the top of src/bot/movement.js.
// Saved edits are applied by themselves within 2 seconds. What one server overrides: src/cache/<bot>/<server>/settings.json.
module.exports = {
  // Looking around and answering.
  basics: {
    answerMax: 100, // characters of one `answer`
    nearbyRadius: 32 // `state` and `nearby` list players, mobs and items this close
  },

  // Placing blocks and building.
  building: {
    confirmBlocks: 64, // `build` with this many blocks or more asks the player first (rule 6)
    placeReach: 4.3, // walk closer when a target block is further than this from the eyes
    house: { size: 5, height: 3, wall: 'cobblestone', door: 'oak_door', doorSide: 'south' }, // roof defaults to wall
    site: { size: 5, height: 4, radius: 16, minDist: 3 } // findsite: flat square, clear above, away from the player
  },

  // Fighting: the defend/retreat reflexes and attack/hunt. Players are never attacked.
  combat: {
    onMobAttack: 'fight', // 'fight' back when a hostile mob hits the bot, or 'ignore'
    helpPlayers: true, // attack a hostile mob hurting a player the bot can clearly see
    helpRange: 32, // ...within this distance, with line of sight
    retreatHealthBelow: 6, // at or under this health, stop fighting and run to the nearest player
    retreatPlayerRange: 64,
    retreatTimeoutMs: 45000,

    aquatic: /^(cod|salmon|pufferfish|tropical_fish|squid|glow_squid|dolphin|drowned|guardian|elder_guardian|turtle|axolotl|tadpole|nautilus)$/, // attack/hunt: asks the swim question first
    ranged: /skeleton|stray|bogged|pillager|blaze|ghast|witch|drowned|breeze/, // mobs that hurt from afar
    meleeThreatRange: 6, // a melee mob this close to the bot is the attacker
    playerThreatRange: 5, // a melee mob this close to a hurt player is the attacker
    rangedThreatRange: 20,

    hitRange: 3.5, // swing when the target is this close
    wadeMs: 40000, // an animal in the water: waits so long on dry ground for it to come out, then goes in
    wadeRange: 8, // ...once it is this close to it
    sweepGuard: 3, // a player this close to the target: no sword (its sweep would hit them too), an axe or the hand
    swingMs: 600, // time between swings
    chaseDistance: 2,
    chaseStuckSec: 6, // no closer for so long: walks there like anywhere else, with step blocks if it has to
    chaseGiveUpSec: 15, // a mob it gets no closer to (fenced in, across water) for this long is left for another one
    fight: { maxDistance: 16, timeoutMs: 30000 }, // fighting back for itself
    guard: { maxDistance: 40, timeoutMs: 60000 }, // defending a player: no retreat; keep above helpRange
    attackSearchRange: 32, // `attack target=` looks this far
    drops: { cow: ['beef', 'leather'], mooshroom: ['beef', 'leather'], pig: ['porkchop'], sheep: ['mutton', '*_wool'], chicken: ['chicken', 'feather'], rabbit: ['rabbit', 'rabbit_hide', 'rabbit_foot'], cod: ['cod'], salmon: ['salmon'], squid: ['ink_sac'] }, // hunt: all of it goes to the player
    meat: { cow: 'beef', mooshroom: 'beef', pig: 'porkchop', sheep: 'mutton', chicken: 'chicken', rabbit: 'rabbit', cod: 'cod', salmon: 'salmon' }, // hunt
    dropDelayMs: 500, // drops appear a moment after the kill
    dryKills: 6, // hunt for one item: this many kills without any of it, then it gives up
    neverAttack: /^(player|players|me|him|her|them)$/i, // target words that mean a player
    lavaCost: 6, // getting out of lava or fire: every block of lava on the way to dry ground counts like this many blocks more
    // mobs it runs away from, whatever it is doing, and never fights
    avoid: {
      mobs: /^creeper$/,
      near: 8, // seen closer than this: it runs
      hears: 6, // around a corner: this close, and it can walk to the bot
      safe: 26, // far enough: a creeper follows up to 16 blocks, and then still walks to where it saw the bot last
      runTo: 34, replan: 6, // plans its way this far from them, and anew when they came this much further: else it stops all the time to think
      calmMs: 3000, // none of them near or coming closer for this long: they stopped following
      players: 8, // keeps this far from players meanwhile, so it does not lead them there
      stepCost: 10, // extra path cost of every step near one: later ways lead around it
      dig: [6, 40], // a staircase comes no closer to one than this if it can: extra cost of a step that does
      thinkMs: 1000, // plans the way out no longer than this
      work: [17, 10], // gathers what is at least this far from one (it notices a player from 16 blocks away), else this far
      pickUp: 32, // one this close: picks up every block at once, no groups: it may have to run and leave them
      elsewhere: 2, // had to run this often from the same place: looks for another one, away from them
      waitSec: 20, // everything there is closer than that: waits, this long in all
      // No way out (a tunnel, a cave): puts two blocks between them, a creeper that does not see it does not blow up. shutIn: fewer places
      // to go to than this is no way out; waitMs: stays behind them no longer than this;
      // digFrom: has too few blocks and none of them is this close yet: takes some out of the rock beside it
      wall: { shutIn: 60, waitMs: 12000, digFrom: 4, blocks: /^(dirt|cobblestone|cobbled_deepslate|stone|deepslate|andesite|diorite|granite|tuff|netherrack)$/ }
    }
  },

  // Armor and weapons: the best of what it already carries.
  equipment: {
    autoArmor: true,
    armorTiers: ['netherite', 'diamond', 'iron', 'chainmail', 'turtle', 'golden', 'leather'], // best first
    weaponTiers: ['netherite', 'diamond', 'iron', 'stone', 'golden', 'wooden'], // best first
    weapons: /_sword$|_axe$/, // a sword beats an axe of the same tier
    // @arm: what it makes for itself, in this order, and the iron each takes. The same of a better kind counts as well.
    kit: { iron_pickaxe: 3, shield: 1, iron_chestplate: 8, iron_leggings: 7, iron_helmet: 5, iron_boots: 4, iron_sword: 2, iron_axe: 3, iron_shovel: 1, iron_hoe: 2 },
    kitWood: 6, // logs for the handles, the shield and a table
    armAbove: 6 * 64, // an order of more ore than this: does it by itself before it starts
    swapDelayMs: 800 // wait after picking something up before re-checking armor
  },

  // Eating by itself, and asking players for food.
  // spots: places beside a bed it tries to walk to. night: from when to when the game lets players sleep. monsters: none this far to the side and up or down; fights: against so many
  sleep: { radius: 64, spots: 3, night: [12542, 23458], monsters: [8, 5], fights: 4 },

  food: {
    eatWhenFoodBelow: 14,
    eatWhenHealthBelow: 14, // also eat (food < 20) to heal when health is under this
    askFoodBelow: 6, // no food and hunger under this → ask players
    askFoodEverySec: 120,
    fetchRadius: 8, // hungry without food: pick up food lying this close
    fetchTimeoutMs: 8000,
    // "bring me some food": everything around the player (radius) and the bot (near). plants: gives: what drops; age: ripe from;
    // pick: with the hand, it stays; seed: planted again. On farmland, or in a pen: somebody's, it asks first
    gather: {
      radius: 64, near: 32, high: 14, maxPlants: 200, // high: at most this much above or below, unless it is under the open sky
      plants: {
        sweet_berry_bush: { gives: 'sweet_berries', age: 2, pick: true }, cave_vines: { gives: 'glow_berries', berries: true, pick: true }, cave_vines_plant: { gives: 'glow_berries', berries: true, pick: true },
        melon: { gives: 'melon_slice' }, carrots: { gives: 'carrot', age: 7, seed: 'carrot' }, potatoes: { gives: 'potato', age: 7, seed: 'potato' }, beetroots: { gives: 'beetroot', age: 3, seed: 'beetroot_seeds' }
      }
    },
    floatMs: 2500, // waits so long for meat in the water to come up, once
    penWalls: /fence|_wall$|_planks$|glass|bricks$|^cobblestone$|_door$|trapdoor|iron_bars|concrete$|_slab$|_stairs$|_wool$/, // what a pen is made of
    penCells: 700, // an animal that can reach fewer blocks than this, with something built around it, stands in a pen
    cooked: { beef: 'cooked_beef', porkchop: 'cooked_porkchop', mutton: 'cooked_mutton', chicken: 'cooked_chicken', rabbit: 'cooked_rabbit', cod: 'cooked_cod', salmon: 'cooked_salmon', potato: 'baked_potato' },
    // rounds: hunts again so often when something is missing. furnaces: at most this many at once, with at least perFurnace pieces each; search: a free one this close; lateMs: waits so much longer
    cook: { rounds: 2, furnaces: 3, perFurnace: 6, search: 24, lateMs: 15000, secMs: 1000 },
    neverEat: ['rotten_flesh', 'spider_eye', 'poisonous_potato', 'pufferfish', 'suspicious_stew', 'chorus_fruit']
  },

  // What it does with no order; paused by a player's stop until the next one. Action types:
  //   followNearestPlayer {distance, range} | lookAtNearestPlayer {range} | stayNear {player, distance}
  //   patrol {points: [[x,y,z], ...]} | standStill.
  idle: {
    startAfterSeconds: 5,
    climbAfterSeconds: 8, // cannot follow and is in a hole or cave: dig a staircase up
    reachAfterSeconds: 3, // cannot follow, but is in no hole: goes there with all means
    reachAgainSeconds: 30, // went to a player it cannot follow, in vain: again after so long, twice as long every time
    followRange: 48, // followNearestPlayer looks this far (an action's own range wins)
    actions: [
      { type: 'followNearestPlayer', distance: 7 }
    ],
    face: { range: 16 }, // standing by: looks at the face of the nearest player this close, and follows it
    // in the same place for afterSec without an order: a dance of lastSec, then a break of restMin minutes.
    // Still idle: again, and every break is twice as long as the one before. An order starts it all over. Never a jump
    dance: { afterSec: 60, beatMs: 420, lastSec: 5, restMin: 5 }
  },

  // Giving, collecting drops, chests, crafting.
  items: {
    // no free slot for what an order gets: asks the player whether it may drop one stack of these, never by itself
    junk: /^(dirt|coarse_dirt|cobblestone|cobbled_deepslate|stone|deepslate|andesite|diorite|granite|tuff|calcite|gravel|sand|red_sand|netherrack|basalt|blackstone|rotten_flesh|poisonous_potato|\w+_seeds)$/,
    // give: how long the player has to pick the items up after each drop. Too late → the bot takes them back and drops
    // them again (throwDistance: an item thrown at the face lands that many blocks away); after the last one it says `notReceived` with the coordinates. One number per drop.
    handover: { waitsMs: [3000, 5000, 5000, 5000], throwDistance: 3, trackRadius: 6, aimMs: 200, floatMs: 14000 }, // floatMs: what fell into the water comes up half a block a second
    collectRadius: 16,
    // standing by or following: what falls this close to it is picked up. waitsMs: a thrown item can be taken after two seconds
    closeBy: { range: 3, waitsMs: [500, 2500] },
    dropGiveUpSec: 5, // any drop, also after mining: skip it after this long without getting closer to it
    justNowSec: 5, // "collect the items": what it picked up by itself this long before is handed over too. Short: a tool it was given stays
    collectMax: 200, // drops picked up per collect: all that lies around; only a stop for a farm that never ends
    containers: /^(chest|trapped_chest|barrel)$/,
    containerSearch: 3, // a chest within this distance of the given spot counts
    knownChestRange: 96, // withdraw also goes to chests it has opened before, this far away
    freeChestSearch: 24, maxChests: 12, // no chest named: the nearest with room within this distance
    fullForgetMin: 30, // a chest found full is tried last for this long
    keepOnDeposit: /_sword$|_pickaxe$|_axe$|_shovel$/, // deposit item=all never stores these
    keepFoodOnDeposit: true,
    craftingTableSearch: 32, craftingTableHigh: 8, // tables and furnaces further up or down are not used
    badTableMin: 10, // no way to it: not tried again for so long
    craft: {
      confirm: /^(diamond|netherite)_|^(enchanting_table|beacon|jukebox)$/, // valuable: needs the player's yes first (policies.js asks already when the order names it)
      parts: /_planks$|^stick$/, // made on the way when missing
      gather: /^(?!stripped_)\w+_log$/, // cut by itself when missing
      common: /^cobblestone$/, // of parts that do the same: this one, found everywhere, not the one from deep down
      smelt: { iron_ingot: 'iron_ore', gold_ingot: 'gold_ore', copper_ingot: 'copper_ore' }, // missing: digs the ore and melts it
      gatherRounds: 6 // so often it goes for something that is missing
    },
    craftRetries: 3, craftSettleMs: 150, // a run that made nothing (ingredients left in the grid) is done again, this many times
  },

  // Places and notes: nothing to tune.
  memory: {},

  // Mining and gathering: the defaults for every block. A task with `blocks` (wood) overrides them for its blocks.
  mining: {
    searchRadius: 32, // look for blocks this far away (max= on the command overrides)
    // Many blocks: makes a better tool first when that saves time. makeSec: what one takes to make when it has everything, and when it
    // has to get that first; uses: how many blocks it lasts; gain: only when it is done in this share of the time; every: looks again after so many
    better: { from: 24, every: 32, gain: 0.8, makeSec: { have: 8, wooden: 30, stone: 60, iron: 420 }, uses: { wooden: 59, stone: 131, iron: 250, diamond: 1561 } },
    makeTools: ['wooden', 'stone', 'iron', 'diamond'], // what drops nothing by hand (stone, ores): it makes itself the first of these that will do
    groups: { // one word, several blocks: the nearest one of any kind
      wood: /^(?!stripped_)\w+_log$/, leaves: /_leaves$/,
      coal_ore: /^(deepslate_)?coal_ore$/, iron_ore: /^(deepslate_)?iron_ore$/, copper_ore: /^(deepslate_)?copper_ore$/,
      gold_ore: /^(deepslate_)?gold_ore$/, redstone_ore: /^(deepslate_)?redstone_ore$/, lapis_ore: /^(deepslate_)?lapis_ore$/,
      diamond_ore: /^(deepslate_)?diamond_ore$/, emerald_ore: /^(deepslate_)?emerald_ore$/, dirt: /^(dirt|grass_block)$/
    },
    onlyWith: { shears: /_leaves$/ }, // these drop themselves only when they are dug with it: makes one, or asks for one
    oneKind: ['wood', 'leaves'], // of these groups: stay with the first kind it got, so the player gets one stack
    recall: { range: 160, tries: 3 }, // nothing near: go to where it saw some before, this far, before searching
    // step blocks placed to get up a tree are taken down again, this far away at most
    stepBlocks: { range: 24, max: 40, kinds: /^(dirt|cobblestone|cobbled_deepslate|stone|deepslate|andesite|diorite|granite|tuff|netherrack|sand|gravel)$/ },
    besidePlayer: 5, // a player this close: goes some steps away before it digs a staircase down, not at their feet
    candidates: 80, // how many found blocks to consider per step
    candidatesMax: 600, // when all of those are protected: look at this many before giving up
    maxUnreachable: 15, // give up after this many blocks in a row it could not get to
    group: 6, // breaks this many blocks, then picks all of them up, then goes on
    collectBefore: 8, // the next tree is further away than this: picks up first what still lies at the last one
    pickupRadius: 5, // collect drops within this distance of the dug block
    dropSettleMs: 400, // a drop needs this long to appear and land
    pickupWaitMs: 700, // wait this long for a fresh drop to be picked up (the game allows it after 500)
    oldPickupWaitMs: 300, // the same for drops that have been lying there
    dropViewRadius: 24, // further away than this the bot cannot be sure a drop is gone: it goes there to look
    dropMaxAgeSec: 180, // long jobs: collect in between once a drop is this old (the game removes it after 300)
    // No ore to be seen, also not after walking around: a staircase down to where most of it lies, then a straight tunnel until some shows.
    // Measured on 50 places (ore per minute): iron 16, coal 45; a straight tunnel finds as much as a wave or side branches.
    // height, old: Minecraft up to 1.17. blocks: gives up after a tunnel this long. leg: plans this far at once. near: ore this close ends
    // it. wood: takes so many logs along for new pickaxes. onlySeen: n = for training, it knows only ore that lies bare at most n blocks away
    prospect: {
      height: { coal_ore: 45, iron_ore: 16, copper_ore: 48, lapis_ore: 0, gold_ore: -16, redstone_ore: -53, diamond_ore: -53 },
      old: { coal_ore: 45, iron_ore: 40, lapis_ore: 15, gold_ore: 29, redstone_ore: 12, diamond_ore: 12 },
      blocks: 320, leg: 16, near: 16, tries: 4, wood: 3, onlySeen: 0
    },
    nextNearLast: false, // true: take the block closest to the last one dug (finish one tree/vein first)
    treeThinkMs: 1000, // plan the way to a log of the tree it stands at no longer than this
    // Giant trees, 2 x 2 logs thick and at least this high: up a spiral staircase inside the trunk, one log in four is the stair. It goes
    // only as high as the order needs and leaves the stairs, or, when no more than `spare` logs would be left, takes all of it
    giant: { from: 10, highest: 40, spare: 24 },
    treeTries: 4, // this many logs of one tree in a row out of reach: on to the next tree

    // Every dig is checked: the server has to confirm that the block is gone, otherwise it is hit again.
    // lastUses: a tool that may break within so many blocks: waits for the server after each. The next block takes far longer by hand.
    // brokenMs: and so much longer, that the tool is gone is told a moment after the block
    dig: { tries: 3, answerMs: 400, retryMs: 150, standStillMs: 600, lastUses: 4, brokenMs: 60 },

    oldMaterials: { wood: 'axe', dirt: 'shovel', rock: 'pickaxe' }, // Minecraft 1.16

    // block → item it drops, for `bring`. Blocks not listed, or drops a version does not have: the block itself.
    drops: {
      stone: 'cobblestone',
      deepslate: 'cobbled_deepslate',
      grass_block: 'dirt',
      dirt_path: 'dirt',
      farmland: 'dirt',
      mycelium: 'dirt',
      podzol: 'dirt',
      coal_ore: 'coal',
      deepslate_coal_ore: 'coal',
      iron_ore: 'raw_iron',
      deepslate_iron_ore: 'raw_iron',
      copper_ore: 'raw_copper',
      deepslate_copper_ore: 'raw_copper',
      gold_ore: 'raw_gold',
      deepslate_gold_ore: 'raw_gold',
      nether_gold_ore: 'gold_nugget',
      redstone_ore: 'redstone',
      deepslate_redstone_ore: 'redstone',
      lapis_ore: 'lapis_lazuli',
      deepslate_lapis_ore: 'lapis_lazuli',
      diamond_ore: 'diamond',
      deepslate_diamond_ore: 'diamond',
      emerald_ore: 'emerald',
      deepslate_emerald_ore: 'emerald',
      nether_quartz_ore: 'quartz',
      clay: 'clay_ball',
      snow_block: 'snowball',
      glowstone: 'glowstone_dust'
    }
  },

  // Never break anything players built, or anything near it. Used by every dig, mine, place and walk.
  protection: {
    margin: 3, // blocks around anything player-built that are off-limits for digging
    zoneMargin: 6, // blocks around a remembered protected zone that are off-limits
    stepBlockMargin: 1, // a step-up block the bot places while walking may not touch a build
    underPlayer: { around: 1.5, deep: 5 }, // never digs the ground this close around and below the feet of a player
    cacheMs: 10000, // how long a "protected?" answer is reused

    // block names that are player-made (crafted, never generated by the world)
    artificial: /planks|_slab$|_stairs$|_fence|_wall$|_door$|trapdoor|glass|wool|carpet|bricks|brick_|concrete|terracotta|torch|lantern|chest|barrel|furnace|smoker|crafting_table|_bed$|ladder|_sign$|_hanging_sign|banner|bookshelf|lectern|anvil|hopper|dispenser|dropper|piston|observer|redstone|repeater|comparator|lever|_button$|pressure_plate|rail$|smooth_|polished_|chiseled_|cut_|stripped_|quartz|_block$|bell$|campfire|composter|cauldron|loom|cartography|fletching|smithing|stonecutter|grindstone|enchanting|brewing|beacon|flower_pot|candle|scaffolding|^target$|^tnt$|^cobblestone$|^sponge$|^jukebox$|note_block|^bed$|shulker_box|ender_chest|respawn_anchor|lodestone|crafter|decorated_pot|chain$|iron_bars|^glowstone$|sea_lantern|^bricks$|daylight_detector/,
    // exceptions: names that match `artificial` but also appear naturally in the world
    natural: /^(grass_block|snow_block|brown_mushroom_block|red_mushroom_block|mushroom_stem|magma_block|moss_block|packed_ice|blue_ice|dripstone_block|amethyst_block|budding_amethyst|bone_block|slime_block|honey_block|sculk|sculk_catalyst|nether_wart_block|warped_wart_block|dried_kelp_block|terracotta|(white|orange|yellow|red|brown|light_gray)_terracotta|raw_\w+_block|mud|packed_mud|calcite|tuff|basalt|polished_basalt|smooth_basalt|quartz_ore|nether_quartz_ore|(deepslate_)?redstone_ore)$/,
    // blocks without a collision box that still count as built
    builtNonSolid: /torch|rail|button|lever|pressure_plate|sign|carpet|redstone|flower_pot|candle/,
    // logs are natural when upright; lying sideways (axis x or z) they are almost always part of a build
    logs: /_log$|_wood$|_stem$|_hyphae$/,

    // Large oaks and cherries grow sideways branches. They are no build when all logs connected to them look like one wild tree:
    // at most one trunk on the ground, nothing sideways lying on something, enough leaves nobody placed, no log a player placed.
    tree: { maxLogs: 150, minLeaves: 6, ground: /^(grass_block|dirt|coarse_dirt|rooted_dirt|podzol|mycelium|mud|moss_block|snow_block|clay)$/ },
    ownPutMs: 3000, // a block the bot tried to put somewhere and that appears there within this time is its own, also when the server refused it first
    ownDigMs: 15000, // a block the bot dug itself and the server puts back within this time was not placed by a player

    // a sapling turning into a log = a growing tree: logs of that kind this close, at that moment, are not a build
    grown: { sapling: /_sapling$|_propagule$|_fungus$|azalea$/, reach: 5, withinMs: 1000 },

    // remembering blocks that players place while the bot watches
    playerPlaced: {
      maxPlayerDistance: 7, // a new block this close to a player (and closer to them than to the bot) is theirs
      ignore: /water|lava|fire|snow|vine|leaves|sand$|gravel|powder|bubble/, // blocks that appear on their own
      replaceable: /water|lava/ // a block placed into these still counts as placed into air
    }
  },

  // Cutting trees: overrides mining for every log.
  wood: {
    blocks: /_log$|_wood$|_stem$|_hyphae$/, // the blocks these values are for
    searchRadius: 48, // forests are often a bit away from the base
    nextNearLast: true, // finish the tree it is on before walking to the next one
    buried: 6, // logs more than this far below it and under rock are no trees: left alone
    maxUnreachable: 15, // tall tree tops it cannot reach count here
    pickupRadius: 6 // logs from high up fall further
  }
}
