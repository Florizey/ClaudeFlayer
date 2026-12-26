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
    giveRange: 2 // distance to a player when handing items over
  }
}
