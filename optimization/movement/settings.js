'use strict'
// Walking: pathfinding style, doors, getting unstuck, following.
module.exports = {
  about: 'going places, coming to and following players, doors',
  help: {
    come: ['player=', 'walk up to them ("come here")'],
    follow: ['player=', 'keep following at 7 blocks'],
    goto: ['place=|player=|x= y= z=', 'walk there. place=base [player=]: the player\'s base (asks where it is if not known)'],
    walk: ['blocks= [dir=north]', 'a few steps'],
    look: ['player=|x= y= z=', 'turn the head']
  },
  triggers: /\b(go|goto|come|walk|follow|move|travel|return|stay|wait here)\b/i,
  settings: {
    sprint: true,
    // a player's base: place=base. names: what counts as "base"; answerSec: time to answer "Where is your base located?";
    // here: answers meaning "where I stand"; objects: what is noted there (memory.bases)
    base: {
      names: /^((my|the|our|his|her|their)\s+)?(base|home)$/i,
      answerSec: 60,
      here: /\b(here|my position|where i('?m| am| stand)|at me|near me|this (is it|place))\b/i,
      arriveRange: 6, radius: 24, maxEach: 32,
      objects: { chest: /^(chest|trapped_chest|barrel)$/, door: /_door$/, bed: /_bed$/, crafting_table: /^crafting_table$/, furnace: /^(furnace|blast_furnace|smoker)$/ }
    },
    parkour: true,
    thinkTimeoutMs: 5000, // how long the pathfinder may plan one route
    closeDoorsBehind: true,
    doorSearchRadius: 12, // look for a door this far away when a walk ends short of its goal
    retries: 3, // door / step-up attempts when a walk ends short of its goal
    stallSec: 6, // standing still this long during a walk: it is stuck (longer than thinkTimeoutMs)
    stallTries: 3, // step aside and try again this many times
    stepUpWhenStuck: true, // last resort: allow placing step blocks it carries (never next to builds)
    followDistance: 7, // rule 7
    comeRange: 2, // "come" stops this close to the player
    gotoRange: 1, // goto x y z stops this close (player= uses comeRange)
    reachTries: 4, // go after a player who keeps walking this many times
    // nothing found within the search range: walk this far away from players and builds and look again, `steps` times
    explore: { steps: 5, blocks: 10, walkTimeoutMs: 12000, lookMs: 700 },
    giveRange: 2, // distance to a player when handing items over
    // ---- water, lava, holes. Lava and fire are never walked through (pathfinder blocksToAvoid).
    waterCost: 40, // extra cost of each water step: routes go around water when they can
    waterCostSwim: 1, // ...once the player said yes to the swimming question (swim)
    maxDropDown: 3, // highest drop it walks down on purpose; also no long drops into water
    lavaEdgeCost: 30, // extra cost of a step next to lava (no walking along or jumping over lava when there is another way)
    holeEdgeCost: 10, // extra cost of a step at the edge of a hole...
    holeDepth: 4, // ...this deep or deeper
    // water and fall danger zones: where it fell in during a task, avoided for a while (kept in cache/<server>/memory.json)
    dangers: {
      radius: 2, // blocks around the spot
      minutes: 30, // how long a zone lasts
      cost: 60, // extra path cost of every step inside a zone (avoided when possible, not forbidden)
      fallBlocks: 4, // a fall this deep during a task marks the edge it fell from
      landRadius: 16, // how far it looks for dry land after falling into water
      getOutMs: 20000, // gives up swimming out after this long
      stuckMs: 2000, byHandMs: 3000, // swimming out: no closer to land after stuckMs → swim there by hand for byHandMs
      pondMax: 24, pondCells: 1200, // fell into water: the whole connected water (this far, this many columns) is avoided, not one spot
      surfaceStuckMs: 2500,
      idleWaterMs: 4000, // idle in the water this long: it gets out // low air and jumping has not lifted it a block after this long: swims to dry land instead
      noReflexTasks: /^(follow|come)$/ // following or coming to a player: water is the player's choice
    }
  }
}
