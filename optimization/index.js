'use strict'
// Task loader. Every folder here is one task, always with the same files:
//   guide.md     what Claude reads: the commands and "situation → what to do" (first line: "# name: summary").
//                wait.js prints it under a matching order.
//   settings.js  { triggers, blocks, settings }
//                  triggers  regex on the order text; filter.js tags matching orders with the task's name
//                  blocks    regex on block names; mine/bring use this task's settings for those blocks
//                  settings  numbers, lists and rules the bot code reads: ctx.opt('<task>')
//   commands.js  the code of the task's commands (ctx, actions, tasks) → { tasks, instant, quickWait }
// All three are optional. To add a task, add a folder and restart (or `ctl.js reload`).
// guide.md and settings.js reload by themselves when edited; commands.js needs `ctl.js reload`.
const fs = require('fs')
const path = require('path')

const DIR = __dirname
const books = {} // name -> { about, guide, triggers, blocks, settings }
const file = (name, f) => path.join(DIR, name, f)
const folders = () => fs.readdirSync(DIR, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name).sort()
function fresh (f) { delete require.cache[require.resolve(f)]; return require(f) }

// A broken edit keeps the previous version loaded (it throws before books[name] is replaced).
function load (name) {
  const guide = fs.existsSync(file(name, 'guide.md')) ? fs.readFileSync(file(name, 'guide.md'), 'utf8').trim() : ''
  const s = fs.existsSync(file(name, 'settings.js')) ? fresh(file(name, 'settings.js')) : {}
  books[name] = { about: guide.split('\n')[0].replace(/^#\s*/, '') || name, guide, triggers: s.triggers, blocks: s.blocks, settings: s.settings || {} }
}
function reload () { for (const n of folders()) load(n); return Object.keys(books) }
reload()

function get (name) {
  if (!books[name]) throw new Error(`no task folder optimization/${name}`)
  return books[name]
}
const settings = name => get(name).settings

module.exports = {
  get,
  settings,
  reload,
  names: () => Object.keys(books),
  // names of the tasks whose triggers match an order text
  match: text => Object.keys(books).filter(n => books[n].triggers && books[n].triggers.test(text)),
  // settings for mining one block type: mining's own, overridden by the task whose `blocks` matches
  forBlock: block => {
    const special = Object.keys(books).find(n => n !== 'mining' && books[n].blocks && books[n].blocks.test(block))
    return { ...settings('mining'), ...(special ? settings(special) : {}) }
  },
  // collect the commands of every task folder: { tasks, instant, quickWait }
  loadCommands: ctx => {
    const all = { tasks: {}, instant: {}, quickWait: {} }
    const actions = fresh(path.join(DIR, '..', 'lib', 'actions.js'))(ctx)
    for (const n of folders()) {
      if (!fs.existsSync(file(n, 'commands.js'))) continue
      const c = fresh(file(n, 'commands.js'))(ctx, actions, all.tasks)
      for (const name of [...Object.keys(c.tasks || {}), ...Object.keys(c.instant || {})]) {
        if (all.tasks[name] || all.instant[name]) throw new Error(`command ${name} is defined twice (second time in optimization/${n})`)
      }
      for (const kind of Object.keys(all)) Object.assign(all[kind], c[kind])
    }
    return all
  },
  // call onChange(name, error) whenever a guide or settings file changes on disk
  watch: onChange => {
    for (const n of folders()) {
      for (const f of ['guide.md', 'settings.js']) {
        fs.watchFile(file(n, f), { interval: 2000 }, () => { try { load(n); onChange(n) } catch (e) { onChange(n, e) } })
      }
    }
  }
}
