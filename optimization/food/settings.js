'use strict'
// Eating (automatic reflex) and asking players for food (rule 11).
module.exports = {
  about: 'eating, automatic; when hungry it asks for food and picks up what is dropped for it',
  triggers: /\b(food|eat|hungry|hunger|starving|feed)\b/i,
  settings: {
    eatWhenFoodBelow: 14,
    eatWhenHealthBelow: 14, // also eat (food < 20) to heal when health is under this
    askFoodBelow: 6, // no food and hunger under this → ask players
    askFoodEverySec: 120,
    fetchRadius: 8, // hungry without food: pick up food lying this close
    fetchTimeoutMs: 8000,
    neverEat: ['rotten_flesh', 'spider_eye', 'poisonous_potato', 'pufferfish', 'suspicious_stew', 'chorus_fruit']
  }
}
