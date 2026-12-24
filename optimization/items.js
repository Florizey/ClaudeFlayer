'use strict'
// Handling items: giving, collecting drops, chests, crafting.
module.exports = {
  about: 'Giving, collecting, storing in chests and crafting items.',
  triggers: /\b(give|drop|collect|pick up|chest|barrel|store|deposit|withdraw|take|craft|make|inventory)\b/i,
  brief: [
    'Give what it already carries → `give player= item= count=`. Not carried and minable → `bring` (see mining).',
    'Pick up items lying around → `collect item=<name>` or `collect` for all.',
    'Store → `deposit place=<chest name>|x y z item=<name|all>` (tools and food stay with the bot). Take → `withdraw ... item= count=`.',
    'Craft → `craft item= count=` (walks to a crafting table if the recipe needs one). Missing ingredients → `say msg=need item=<ingredient>`.'
  ],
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
