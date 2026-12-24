'use strict'
// Handling items: giving, collecting drops, chests, crafting.
module.exports = {
  triggers: /\b(give|drop|collect|pick up|chest|barrel|store|deposit|withdraw|take|craft|make|inventory)\b/i,
  settings: {
    collectRadius: 8,
    collectMax: 30, // drops picked up per collect
    containers: /^(chest|trapped_chest|barrel)$/,
    containerSearch: 3, // a chest within this distance of the given spot counts
    keepOnDeposit: /_sword$|_pickaxe$|_axe$|_shovel$/, // deposit item=all never stores these
    keepFoodOnDeposit: true,
    craftingTableSearch: 32
  }
}
