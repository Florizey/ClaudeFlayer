'use strict'
// Placing blocks and building. Building a house/base/farm is a big task: filter.js asks for confirmation first.
module.exports = {
  triggers: /\b(build|place|put|house|home|base|wall|tower|bridge|shelter|hut|farm|pool|roof|floor)\b/i,
  settings: {
    placeReach: 4.3, // walk closer when a target block is further than this from the eyes
    house: { size: 5, height: 3, wall: 'cobblestone', door: 'oak_door', doorSide: 'south' }, // roof defaults to wall
    site: { size: 5, height: 4, radius: 16, minDist: 3 } // findsite: flat square, clear above, away from the player
  }
}
