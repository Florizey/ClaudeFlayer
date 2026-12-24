'use strict'
// What the bot has saved about each server, and deleting it on a player's order.
module.exports = {
  about: 'Saved data per server (world): listing and deleting it.',
  triggers: /\b(delete|remove|forget|wipe|erase|clear|reset)\b.*\b(worlds?|servers?|memory|memories|everything|all (the )?(data|info\w*))\b/i,
  brief: [
    'Each server has its own folder: places, protected zones, resources, players, notes, log. `worlds` lists them.',
    '"delete this world\'s information" (or no world named) → `forgetworld` (the server the bot is on).',
    'Another world named → `worlds`, then `forgetworld name=<host>:<port>`. Not clear which one it is → do not guess: `say msg=cant`.',
    'It cannot be undone: only for an order marked "(confirmed)"; otherwise `say msg=confirm to=<player>` first.',
    'One place only ("forget my house") → `forget name=<place>`, never `forgetworld`.'
  ],
  settings: {}
}
