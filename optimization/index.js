'use strict'
// Playbook loader. Every other .js file in this folder is one job: how the bot does it and what it avoids.
//
// A playbook is a plain object:
//   about     one line: what the job is
//   triggers  regex on the order text; filter.js tags matching orders with the playbook's name
//   blocks    (optional) regex on block names; mine/bring use this playbook's settings for those blocks
//   brief     "situation → what to do" lines for Claude; wait.js prints them under a matching order
//   settings  numbers, lists and rules the bot code reads while doing the job
//
// Files reload automatically when edited while the bot runs (bot.js watches them); `node static-configs/ctl.js reload` also works.
const fs = require('fs')
const path = require('path')

const DIR = __dirname
const books = {}
const names = () => fs.readdirSync(DIR).filter(f => f.endsWith('.js') && f !== 'index.js').map(f => f.slice(0, -3)).sort()

// A broken edit keeps the previous version loaded (require throws before books[name] is replaced).
function load (name) {
  const file = path.join(DIR, `${name}.js`)
  delete require.cache[require.resolve(file)]
  books[name] = require(file)
  return books[name]
}
function loadAll () { for (const n of names()) load(n); return Object.keys(books) }
loadAll()

function get (name) {
  if (!books[name]) throw new Error(`no playbook optimization/${name}.js`)
  return books[name]
}

module.exports = {
  get,
  names: () => Object.keys(books),
  settings: name => get(name).settings || {},
  reload: loadAll,
  // names of the playbooks whose triggers match an order text
  match: text => Object.keys(books).filter(n => books[n].triggers && books[n].triggers.test(text)),
  // settings for mining one block type: mining.js defaults, overridden by the playbook whose `blocks` matches
  forBlock: block => {
    const special = Object.keys(books).find(n => n !== 'mining' && books[n].blocks && books[n].blocks.test(block))
    return { ...module.exports.settings('mining'), ...(special ? books[special].settings : {}) }
  },
  // call onChange(name, error) whenever a playbook file changes on disk
  watch: onChange => {
    for (const n of names()) {
      fs.watchFile(path.join(DIR, `${n}.js`), { interval: 2000 }, () => {
        try { load(n); onChange(n) } catch (e) { onChange(n, e) }
      })
    }
  }
}
