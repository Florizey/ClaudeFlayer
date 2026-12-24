'use strict'
// What the bot does with no order (was idle.json). Paused by a player's stop until the next order.
// Action types: followNearestPlayer {distance, range} | lookAtNearestPlayer {range} | stayNear {player, distance}
//               patrol {points: [[x,y,z], ...]} | standStill
module.exports = {
  triggers: /\b(idle|by default|when (you are|you're) free)\b/i,
  settings: {
    startAfterSeconds: 5,
    actions: [
      { type: 'followNearestPlayer', distance: 7, range: 48 }
    ]
  }
}
