'use strict'
// Cutting trees. Overrides mining.js settings for every log/stem block.
module.exports = {
  about: 'Cutting trees and bringing wood.',
  triggers: /\b(wood|woods|logs?|trees?|timber|lumber|planks?)\b/i,
  blocks: /_log$|_wood$|_stem$|_hyphae$/,
  brief: [
    '"wood" / "logs" without a type → the nearest kind: `findblock block=oak_log` (then birch_log, spruce_log, jungle_log, acacia_log, dark_oak_log, mangrove_log, cherry_log).',
    'Remembered tree spots: `findblock` falls back to them; notes may say where the forest is (`notes`).',
    '"N stacks of wood" → logs: count = N × 64. A stack or more → `tool block=oak_log`; no axe → `say msg=needTool item=axe`.',
    '"planks" → bring logs first, then `craft item=oak_planks count=<logs>` (1 log = 4 planks), then `give`.',
    'Sideways logs are treated as built (protected); never cut them.'
  ],
  settings: {
    searchRadius: 48, // forests are often a bit away from the base
    nextNearLast: true, // finish the tree it is on before walking to the next one
    maxUnreachable: 15, // tall tree tops it cannot reach count here
    pickupRadius: 6 // logs from high up fall further
  }
}
