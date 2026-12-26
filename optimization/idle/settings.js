'use strict'
// What the bot does with no order (was idle.json). Paused by a player's stop until the next order.
// Action types: followNearestPlayer {distance, range} | lookAtNearestPlayer {range} | stayNear {player, distance}
//               patrol {points: [[x,y,z], ...]} | standStill
module.exports = {
  about: 'following the nearest player when there is no order',
  help: {
    idle: ['on=true|false', 'turn it on or off']
  },
  triggers: /\b(idle|by default|when (you are|you're) free)\b/i,
  settings: {
    startAfterSeconds: 5,
    climbAfterSeconds: 8, // cannot follow and is in a hole or cave: dig a staircase up
    followRange: 48, // followNearestPlayer looks this far (an action's own range wins)
    actions: [
      { type: 'followNearestPlayer', distance: 7 }
    ]
  }
}
