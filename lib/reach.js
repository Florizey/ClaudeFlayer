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
module.exports = { digGoal }
