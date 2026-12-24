'use strict'
// Fighting: the defend/retreat reflexes and the `attack` command. Rule 3: players are never attacked.
module.exports = {
  about: 'Fighting mobs, defending players, retreating at low health.',
  triggers: /\b(kill|attack|fight|hunt|slay|defend|protect|zombies?|skeletons?|creepers?|spiders?|endermen|enderman|phantoms?|witch|slimes?|pigs?|cows?|sheep|chickens?|mobs?|monsters?)\b/i,
  brief: [
    'Kill/attack a mob → `attack target=<mob name>` (e.g. zombie, pig). Never a player: the bot refuses anyway.',
    'A player says a mob is attacking them and the bot is not fighting → `attack target=<mob>`.',
    '"bring me its meat" after killing an animal → `collect item=<beef|porkchop|mutton|chicken>` then `give`.',
    'Defending players, fighting back and retreating are automatic; never restart a task paused by a fight.'
  ],
  settings: {
    onMobAttack: 'fight', // 'fight' back when a hostile mob hits the bot, or 'ignore'
    helpPlayers: true, // attack a hostile mob hurting a player the bot can clearly see
    helpRange: 16, // ...within this distance, with line of sight
    retreatHealthBelow: 6, // at or under this health, stop fighting and run to the nearest player
    retreatPlayerRange: 64,
    retreatTimeoutMs: 20000,

    ranged: /skeleton|stray|bogged|pillager|blaze|ghast|witch|drowned|breeze/, // mobs that hurt from afar
    meleeThreatRange: 6, // a melee mob this close to the bot is the attacker
    playerThreatRange: 5, // a melee mob this close to a hurt player is the attacker
    rangedThreatRange: 20,

    hitRange: 3.5, // swing when the target is this close
    swingMs: 600, // time between swings
    chaseDistance: 2,
    fight: { maxDistance: 16, timeoutMs: 30000 }, // fighting back for itself
    guard: { maxDistance: 24, timeoutMs: 60000 }, // defending a player: no retreat
    attackSearchRange: 32, // `attack target=` looks this far
    neverAttack: /^(player|players|me|him|her|them)$/i // target words that mean a player
  }
}
