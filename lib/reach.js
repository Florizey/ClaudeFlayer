'use strict'
// Where must the bot stand to dig a block? in: block position → out: a pathfinder goal.
// The library's own GoalLookAtBlock measures from the feet and adds the eye height the wrong way round, so nothing more
// than two blocks above the feet counts as reachable. This one measures from the eyes, like the game does.
const EYES = 1.6
const REACH = 4.4 // the game allows 4.5 in survival

function digGoal (goals, pos, world) {
  const goal = new goals.GoalLookAtBlock(pos, world, { reach: REACH, entityHeight: EYES })
  const seen = goal.isEnd
  goal.isEnd = node => {
    const d = Math.hypot(node.x - pos.x, node.y + EYES - pos.y - 0.5, node.z - pos.z) // eyes → middle of the block
    if (d > REACH) return false
    goal.reach = REACH + 2 * EYES // the distance is settled, the library only has to check that the block is in view
    try { return seen.call(goal, node) } finally { goal.reach = REACH }
  }
  return goal
}

// Where to stand to throw items to a player? in: their position, the height of the ground under them, the distance
// → out: a goal on their level (never down in a hole), that far away: a thrown item lands at their feet.
function throwGoal (goals, pos, ground, distance) {
  const goal = new goals.GoalNear(Math.floor(pos.x), ground, Math.floor(pos.z), distance)
  goal.isEnd = n => Math.abs(Math.hypot(n.x + 0.5 - pos.x, n.z + 0.5 - pos.z) - distance) <= 0.5 && n.y >= ground && n.y <= ground + 1
  goal.ring = distance
  return goal
}
module.exports = { digGoal, throwGoal }
