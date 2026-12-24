'use strict'
// Orders about places, notes and saved server data. (Deleting a world also needs a yes: static-configs/filter.js.)
module.exports = {
  triggers: /\b(remember|forget|notes?|places?|this is my|where is|(delete|remove|wipe|erase|clear|reset)\b.*\b(worlds?|servers?|memory|memories|everything|all (the )?(data|info\w*)))\b/i,
  settings: {}
}
