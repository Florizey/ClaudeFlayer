'use strict'
// Eating (automatic reflex) and asking players for food (rule 11).
module.exports = {
  triggers: /\b(food|eat|hungry|hunger|starving|feed)\b/i,
  settings: {
    eatWhenFoodBelow: 14,
    eatWhenHealthBelow: 14, // also eat (food < 20) to heal when health is under this
    askFoodBelow: 6, // no food and hunger under this → ask players
    askFoodEverySec: 120,
    neverEat: ['rotten_flesh', 'spider_eye', 'poisonous_potato', 'pufferfish', 'suspicious_stew', 'chorus_fruit']
  }
}
