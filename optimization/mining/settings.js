'use strict'
// Mining and gathering blocks. These are the defaults for every block; another task with a `blocks`
// regex (optimization/wood for logs) overrides them for its blocks.
module.exports = {
  triggers: /\b(mine|dig|gather|get|bring|fetch|collect|stone|cobble(stone)?|dirt|sand|gravel|clay|ores?|coal|iron|gold|copper|diamonds?|redstone|lapis|emerald|stacks?)\b/i,
  settings: {
    searchRadius: 32, // look for blocks this far away (max= on the command overrides)
    candidates: 80, // how many found blocks to consider per step
    maxUnreachable: 15, // give up after this many blocks it could not get to
    pickupRadius: 5, // collect drops within this distance of the dug block
    nextNearLast: false, // true: take the block closest to the last one dug (finish one tree/vein first)

    // block → item it drops, for `bring` (Minecraft 1.17+). Blocks not listed drop themselves.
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
