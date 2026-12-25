'use strict'
// Orders about places, notes and saved server data. (Deleting a world also needs a yes: static-configs/filter.js.)
module.exports = {
  about: 'places, notes, saved data of each server',
  help: {
    remember: ['name= [player=|x= y= z=] [x2= y2= z2=] [owner= note=]', 'save a place; with a second corner it is also protected ("this is my house")'],
    forget: ['name=', 'delete one place and its zone'],
    places: ['', 'list'],
    note: ['text=', 'save a note'],
    notes: ['', 'list'],
    worlds: ['', 'servers with saved data'],
    forgetworld: ['[name=<host>:<port>]', 'delete ALL saved data of a server, asks first']
  },
  hints: ['"forget my house" → forget, never forgetworld. Unclear which world → say msg=cant.'],
  triggers: /\b(remember|forget|notes?|places?|this is my|where is|(delete|remove|wipe|erase|clear|reset)\b.*\b(worlds?|servers?|memory|memories|everything|all (the )?(data|info\w*)))\b/i,
  settings: {}
}
