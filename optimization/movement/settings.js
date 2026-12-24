'use strict'
// Walking: pathfinding style, doors, getting unstuck, following.
module.exports = {
  triggers: /\b(go|goto|come|walk|follow|move|travel|return|stay|wait here)\b/i,
  settings: {
    sprint: true,
    parkour: true,
    thinkTimeoutMs: 5000, // how long the pathfinder may plan one route
    closeDoorsBehind: true,
    doorSearchRadius: 12, // look for a door this far away when a walk ends short of its goal
    retries: 3, // door / step-up attempts when a walk ends short of its goal
    stepUpWhenStuck: true, // last resort: allow placing step blocks it carries (never next to builds)
    followDistance: 7, // rule 7
    comeRange: 2, // "come" stops this close to the player
    gotoRange: 1, // goto x y z stops this close (player= uses comeRange)
    giveRange: 2 // distance to a player when handing items over
  }
}
