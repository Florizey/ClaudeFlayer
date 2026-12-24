'use strict'
// Eating (automatic reflex) and asking players for food (rule 11).
module.exports = {
  about: 'Eating, and asking players for food.',
  triggers: /\b(food|eat|hungry|hunger|starving|feed)\b/i,
  brief: [
    'Eating is automatic. Hungry with no food → the bot asks players itself ("sorry ma boyz, ..."); nothing to do.',
    'A player offers or drops food → `collect item=<food>` (or `collect` for everything nearby).',
    '"are you hungry?" → answer is in `state` (food N); no chat needed beyond the order rules.'
  ],
  settings: {
    eatWhenFoodBelow: 14,
    eatWhenHealthBelow: 14, // also eat (food < 20) to heal when health is under this
    askFoodBelow: 6, // no food and hunger under this → ask players
    askFoodEverySec: 120,
    neverEat: ['rotten_flesh', 'spider_eye', 'poisonous_potato', 'pufferfish', 'suspicious_stew', 'chorus_fruit']
  }
}
