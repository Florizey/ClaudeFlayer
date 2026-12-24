'use strict'
// Armor and weapons: what the bot wears and holds (rule 8: best of what it already carries).
module.exports = {
  about: 'Wearing armor and picking weapons and tools from the inventory.',
  triggers: /\b(armor|armour|helmet|chestplate|leggings|boots|sword|weapon|equip|wear|hold)\b/i,
  brief: [
    'Armor is worn automatically (best tier carried). "wear/hold X" → `equip item=<name> dest=hand|head|torso|legs|feet`.',
    'Digging picks the best tool by itself; never craft extra tools for a job (rule 8) unless it needs one and has the materials.'
  ],
  settings: {
    autoArmor: true,
    armorTiers: ['netherite', 'diamond', 'iron', 'chainmail', 'turtle', 'golden', 'leather'], // best first
    weaponTiers: ['netherite', 'diamond', 'iron', 'stone', 'golden', 'wooden'], // best first
    weapons: /_sword$|_axe$/, // a sword beats an axe of the same tier
    swapDelayMs: 800 // wait after picking something up before re-checking armor
  }
}
