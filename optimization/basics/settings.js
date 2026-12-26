'use strict'
// Looking around.
module.exports = {
  about: 'talking, the current order, looking around',
  help: {
    say: ['msg=<key> [to=] [item=]', 'send a message (text= for free text); done, harm, unknown, cant, notFound also end the order'],
    reply: ['text=', 'answer casual talk: playful, at most 5 words; ends the order'],
    answer: ['text=', 'answer a question about the game or its work, one short factual line; a running order goes on'],
    state: ['', 'position, health, food, order, nearby, inventory'],
    nearby: ['[radius=]', 'players, mobs and items around'],
    order: ['', 'whose order is running'],
    free: ['', 'end the order without a message'],
    stop: ['', 'stop everything, stay put until the next order'],
    use: ['x= y= z=', 'right-click a door, lever or button'],
    press: ['keys=forward,jump face=north ms=800', 'raw keys, last resort'],
    playbooks: ['', 'list the tasks'],
    playbook: ['name=<task>', 'help of one task'],
    events: ['n=', 'what happened last'],
    status: ['', 'connected or not'],
    reload: ['', 'load changed files'],
    quit: ['', 'leave the server'],
    connect: ['', 'join again'],
    shutdown: ['', 'end the bot process']
  },
  settings: {
    answerMax: 100, // characters of one `answer`
    nearbyRadius: 32 // `state` and `nearby` list players, mobs and items this close
  }
}
