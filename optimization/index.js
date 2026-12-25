'use strict'
// Task loader. Every folder here is one task, always with the same files:
//   settings.js  { about, help, hints, triggers, blocks, settings }
//                  about     one line: what the task is for
//                  help      command → [arguments, what it does]; hints: how to choose. wait.js prints both under a
//                            matching order; this is all Claude reads, so keep it short
//                  triggers  regex on the order text; filter.js tags matching orders with the task's name
//                  blocks    regex on block names; mine/bring use this task's settings for those blocks
//                  settings  numbers, lists and rules the bot code reads: ctx.opt('<task>')
//   commands.js  the code of the task's commands (ctx, actions, tasks) → { tasks, instant, quickWait }
// Both are optional. To add a task, add a folder and restart (or `ctl.js reload`).
// settings.js reloads by itself when edited; commands.js needs `ctl.js reload`.
const fs = require('fs')
const path = require('path')

const DIR = __dirname
const books = {} // name -> { about, guide, help, triggers, blocks, settings }
let overrides = {} // name -> settings of the current server (lib/server-settings.js), they win over settings.js
let merged = {} // name -> settings + overrides, built when first asked for
const file = (name, f) => path.join(DIR, name, f)
const folders = () => fs.readdirSync(DIR, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name).sort()
function fresh (f) { delete require.cache[require.resolve(f)]; return require(f) }

// A broken edit keeps the previous version loaded (it throws before books[name] is replaced).
function load (name) {
  const s = fs.existsSync(file(name, 'settings.js')) ? fresh(file(name, 'settings.js')) : {}
  const help = s.help || {}
  const about = `${name}: ${s.about || ''}`
  const guide = [`# ${about}`, ...Object.entries(help).map(([c, [args, does]]) => `${c}${args ? ' ' + args : ''} → ${does}`), ...(s.hints || []).map(h => `- ${h}`)].join('\n')
  books[name] = { about, guide, help, triggers: s.triggers, blocks: s.blocks, settings: s.settings || {} }
  delete merged[name]
}
function reload () { for (const n of folders()) load(n); return Object.keys(books) }
reload()

function get (name) {
  if (!books[name]) throw new Error(`no task folder optimization/${name}`)
  return books[name]
}
const settings = name => merged[name] || (merged[name] = { ...get(name).settings, ...overrides[name] })
function setOverrides (o) { for (const n of Object.keys(o)) get(n); overrides = o; merged = {} } // unknown task: throws

module.exports = {
  get,
  settings,
  setOverrides,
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
  // call onChange(name, error) whenever a settings file changes on disk
  watch: onChange => {
    for (const n of folders()) {
      fs.watchFile(file(n, 'settings.js'), { interval: 2000 }, () => { try { load(n); onChange(n) } catch (e) { onChange(n, e) } })
    }
  }
}
