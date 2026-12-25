'use strict'
// Armor and weapons: what the bot wears and holds (rule 8: best of what it already carries).
module.exports = {
  about: 'armor, weapons, held items (best ones are used automatically)',
  help: {
    equip: ['item= [dest=hand|head|torso|legs|feet]', 'hold or wear it']
  },
  triggers: /\b(armor|armour|helmet|chestplate|leggings|boots|sword|weapon|equip|wear|hold)\b/i,
  settings: {
    autoArmor: true,
    armorTiers: ['netherite', 'diamond', 'iron', 'chainmail', 'turtle', 'golden', 'leather'], // best first
    weaponTiers: ['netherite', 'diamond', 'iron', 'stone', 'golden', 'wooden'], // best first
    weapons: /_sword$|_axe$/, // a sword beats an axe of the same tier
    swapDelayMs: 800 // wait after picking something up before re-checking armor
  }
}
