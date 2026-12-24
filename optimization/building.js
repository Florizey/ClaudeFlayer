'use strict'
// Placing blocks and building. Building a house/base/farm is a big task: filter.js asks for confirmation first.
module.exports = {
  about: 'Placing blocks, building houses and other structures.',
  triggers: /\b(build|place|put|house|home|base|wall|tower|bridge|shelter|hut|farm|pool|roof|floor)\b/i,
  brief: [
    'Orders marked "(confirmed)" were already confirmed by the player; just do them.',
    'House → `findsite player=<name> size=5` → `house x y z size= wall= door= name=<owner> house owner=<player>` (it becomes a protected zone).',
    'Missing blocks → `say msg=need item=<block>` and wait; never fetch extras it was not asked for.',
    'Custom shape → `build blocks=[[x,y,z,item],...] name= owner=`; big lists go in a JSON file: `blocks=@file.json`.'
  ],
  settings: {
    placeReach: 4.3, // walk closer when a target block is further than this from the eyes
    house: { size: 5, height: 3, wall: 'cobblestone', door: 'oak_door', doorSide: 'south' }, // roof defaults to wall
    site: { size: 5, height: 4, radius: 16, minDist: 3 } // findsite: flat square, clear above, away from the player
  }
}
