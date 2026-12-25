'use strict'
// Cutting trees. Overrides the settings of optimization/mining for every log/stem block.
module.exports = {
  about: 'trees, logs, planks: use the mining commands with block=wood, oak_log, planks ...',
  triggers: /\b(wood|woods|logs?|trees?|timber|lumber|planks?)\b/i,
  blocks: /_log$|_wood$|_stem$|_hyphae$/,
  settings: {
    searchRadius: 48, // forests are often a bit away from the base
    nextNearLast: true, // finish the tree it is on before walking to the next one
    maxUnreachable: 15, // tall tree tops it cannot reach count here
    pickupRadius: 6 // logs from high up fall further
  }
}
