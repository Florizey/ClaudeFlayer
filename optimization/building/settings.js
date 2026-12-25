'use strict'
// Placing blocks and building. Building a house/base/farm is a big task: filter.js asks for confirmation first.
module.exports = {
  about: 'placing blocks, houses and other structures',
  help: {
    house: ['player= [size= height= wall= roof= door= doorSide= name=] [x= y= z=]', 'box house on a flat spot it finds near the player; asks for confirmation and missing blocks'],
    build: ['blocks=[[x,y,z,item],...] [name= owner=]', 'any shape, in order (long: blocks=@file.json)'],
    place: ['item= x= y= z=', 'one block'],
    findsite: ['player= size=', 'a flat free spot']
  },
  triggers: /\b(build|place|put|house|home|base|wall|tower|bridge|shelter|hut|farm|pool|roof|floor)\b/i,
  settings: {
    confirmBlocks: 64, // `build` with this many blocks or more asks the player first (rule 6)
    placeReach: 4.3, // walk closer when a target block is further than this from the eyes
    house: { size: 5, height: 3, wall: 'cobblestone', door: 'oak_door', doorSide: 'south' }, // roof defaults to wall
    site: { size: 5, height: 4, radius: 16, minDist: 3 } // findsite: flat square, clear above, away from the player
  }
}
