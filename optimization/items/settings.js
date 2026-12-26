'use strict'
// Handling items: giving, collecting drops, chests, crafting.
module.exports = {
  about: 'giving, collecting, chests, crafting',
  help: {
    give: ['player= item= count=', 'hand over something it carries; checks that it was picked up'],
    collect: ['[item=] [radius=]', 'pick up items lying around'],
    inventory: ['', 'what it carries'],
    drops: ['', 'items it dropped that nobody took, with coordinates'],
    deposit: ['[place=|x= y= z=] item=<name|all> [count=]', 'put into a chest (all keeps tools and food). No place: the nearest chest with room. place=base [player=]: a chest in the player\'s base; asks where it is if not known'],
    withdraw: ['place=|x= y= z= item= count=', 'take from a chest'],
    craft: ['item= count=(items wanted, not recipe runs)', 'makes planks, sticks and a table itself and gets the wood for them. Other things missing: the error names them, get them (mine ...) and craft again. Diamond and netherite things: asks the player first'],
    drop: ['item=<name|all> [count=]', 'drop on the spot']
  },
  triggers: /\b(give|drop|collect|pick up|chest|barrel|store|deposit|withdraw|take|craft|make|inventory)\b/i,
  settings: {
    // give: how long the player has to pick the items up after each drop. Too late → the bot takes them back and drops
    // them again (throwDistance: an item thrown at the face lands that many blocks away); after the last one it says `notReceived` with the coordinates. One number per drop.
    handover: { waitsMs: [3000, 5000, 5000, 5000], throwDistance: 3, trackRadius: 6, aimMs: 200 },
    collectRadius: 8,
    dropGiveUpSec: 5, // any drop, also after mining: skip it after this long without getting closer to it
    collectMax: 30, // drops picked up per collect
    containers: /^(chest|trapped_chest|barrel)$/,
    containerSearch: 3, // a chest within this distance of the given spot counts
    freeChestSearch: 24, maxChests: 12, // no chest named: the nearest with room within this distance
    fullForgetMin: 30, // a chest found full is tried last for this long
    keepOnDeposit: /_sword$|_pickaxe$|_axe$|_shovel$/, // deposit item=all never stores these
    keepFoodOnDeposit: true,
    craftingTableSearch: 32,
    craft: {
      confirm: /^(diamond|netherite)_|^(enchanting_table|beacon|jukebox)$/, // valuable: needs the player's yes first (filter.js asks already when the order names it)
      parts: /_planks$|^stick$/, // made on the way when missing
      gather: /^(?!stripped_)\w+_log$/, // cut by itself when missing
      gatherRounds: 3
    },
    craftRetries: 3, craftSettleMs: 150, // a run that made nothing (ingredients left in the grid) is done again, this many times
  }
}
