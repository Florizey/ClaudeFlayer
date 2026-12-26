'use strict'
// Fighting: the defend/retreat reflexes and the `attack` command. Rule 3: players are never attacked.
module.exports = {
  about: 'fighting mobs',
  help: {
    attack: ['target=<mob> [count=]', 'kill them; searches further away by itself'],
    hunt: ['target=<mob> count= player= [item=]', 'kill, collect the drops (default: meat) and hand them over']
  },
  hints: ['A player says a mob attacks them and the bot does nothing → attack.'],
  triggers: /\b(kill|attack|fight|hunt|slay|defend|protect|zombies?|skeletons?|creepers?|spiders?|endermen|enderman|phantoms?|witch|slimes?|pigs?|cows?|sheep|chickens?|mobs?|monsters?)\b/i,
  settings: {
    onMobAttack: 'fight', // 'fight' back when a hostile mob hits the bot, or 'ignore'
    helpPlayers: true, // attack a hostile mob hurting a player the bot can clearly see
    helpRange: 32, // ...within this distance, with line of sight
    retreatHealthBelow: 6, // at or under this health, stop fighting and run to the nearest player
    retreatPlayerRange: 64,
    retreatTimeoutMs: 45000,

    aquatic: /^(cod|salmon|pufferfish|tropical_fish|squid|glow_squid|dolphin|drowned|guardian|elder_guardian|turtle|axolotl|tadpole|nautilus)$/, // attack/hunt: asks the swim question first
    ranged: /skeleton|stray|bogged|pillager|blaze|ghast|witch|drowned|breeze/, // mobs that hurt from afar
    meleeThreatRange: 6, // a melee mob this close to the bot is the attacker
    playerThreatRange: 5, // a melee mob this close to a hurt player is the attacker
    rangedThreatRange: 20,

    hitRange: 3.5, // swing when the target is this close
    sweepGuard: 3, // a player this close to the target: no sword (its sweep would hit them too), an axe or the hand
    swingMs: 600, // time between swings
    chaseDistance: 2,
    chaseGiveUpSec: 15, // a mob it gets no closer to (fenced in, across water) for this long is left for another one
    fight: { maxDistance: 16, timeoutMs: 30000 }, // fighting back for itself
    guard: { maxDistance: 40, timeoutMs: 60000 }, // defending a player: no retreat; keep above helpRange
    attackSearchRange: 32, // `attack target=` looks this far
    meat: { cow: 'beef', mooshroom: 'beef', pig: 'porkchop', sheep: 'mutton', chicken: 'chicken', rabbit: 'rabbit', cod: 'cod', salmon: 'salmon' }, // hunt
    dropDelayMs: 500, // drops appear a moment after the kill
    neverAttack: /^(player|players|me|him|her|them)$/i // target words that mean a player
  }
}
