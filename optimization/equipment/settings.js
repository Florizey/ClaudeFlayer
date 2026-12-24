'use strict'
// Armor and weapons: what the bot wears and holds (rule 8: best of what it already carries).
module.exports = {
  triggers: /\b(armor|armour|helmet|chestplate|leggings|boots|sword|weapon|equip|wear|hold)\b/i,
  settings: {
    autoArmor: true,
    armorTiers: ['netherite', 'diamond', 'iron', 'chainmail', 'turtle', 'golden', 'leather'], // best first
    weaponTiers: ['netherite', 'diamond', 'iron', 'stone', 'golden', 'wooden'], // best first
    weapons: /_sword$|_axe$/, // a sword beats an axe of the same tier
    swapDelayMs: 800 // wait after picking something up before re-checking armor
  }
}
