'use strict'
// Settings of one server: cache/<host>_<port>/settings.json, { "<task>": { "<setting>": value } }.
// Created from metadata/server-settings.json the first time the bot joins that server; its values win over
// optimization/<task>/settings.js. "max" = as far as this server shows the world (its view distance, in blocks).
const fs = require('fs')

module.exports = function createServerSettings (file, templateFile) {
  const read = f => JSON.parse(fs.readFileSync(f, 'utf8'))
  return {
    // → { created, values }; throws when settings.json is not valid JSON
    load: maxBlocks => {
      const created = !fs.existsSync(file)
      if (created) fs.copyFileSync(templateFile, file)
      const values = read(file)
      for (const task of Object.values(values)) {
        for (const k of Object.keys(task)) if (task[k] === 'max') task[k] = maxBlocks
      }
      return { created, values }
    }
  }
}
