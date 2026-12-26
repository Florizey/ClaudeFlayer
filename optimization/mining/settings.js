'use strict'
// Mining and gathering blocks. These are the defaults for every block; another task with a `blocks`
// regex (optimization/wood for logs) overrides them for its blocks.
module.exports = {
  about: 'digging, gathering, bringing blocks',
  help: {
    bring: ['player= block= count=|stacks= [item=]', 'gets what is missing and hands it over; the one command for "bring me N <block>". block=wood: any kind; planks work too'],
    mine: ['block= count=|stacks=', 'only gather'],
    dig: ['x= y= z=', 'one exact block; asks the player if it is part of a build'],
    findblock: ['block= [count=]', 'nearest positions'],
    tool: ['block=', 'which tool it needs, and whether it has one'],
    block: ['x= y= z=', 'what is there']
  },
  hints: ['Tool missing, nothing found: the bot searches further, asks or tells the player by itself.'],
  triggers: /\b(mine|dig|gather|get|bring|fetch|collect|stone|cobble(stone)?|dirt|sand|gravel|clay|ores?|coal|iron|gold|copper|diamonds?|redstone|lapis|emerald|stacks?)\b/i,
  settings: {
    searchRadius: 32, // look for blocks this far away (max= on the command overrides)
    heavy: 64, // this many blocks or more: ask for the right tool first (rule 10)
    groups: { wood: /^(?!stripped_)\w+_log$/ }, // block=wood: any kind, the nearest one
    candidates: 80, // how many found blocks to consider per step
    candidatesMax: 600, // when all of those are protected: look at this many before giving up
    maxUnreachable: 15, // give up after this many blocks it could not get to
    // Drops are collected after all blocks are dug, not after each one.
    pickupRadius: 5, // collect drops within this distance of the dug block
    dropSettleMs: 400, // a drop needs this long to appear and land
    pickupWaitMs: 700, // wait this long for a fresh drop to be picked up (the game allows it after 500)
    oldPickupWaitMs: 300, // the same for drops that have been lying there
    dropViewRadius: 24, // further away than this the bot cannot be sure a drop is gone: it goes there to look
    dropMaxAgeSec: 180, // long jobs: collect in between once a drop is this old (the game removes it after 300)
    nextNearLast: false, // true: take the block closest to the last one dug (finish one tree/vein first)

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
  }
}
