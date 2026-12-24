'use strict'
// One cache folder per server: cache/<host>_<port>/ holds memory.json and logs/events.log for that server only.
// (":" is not allowed in Windows file names, so localhost:8888 becomes localhost_8888.)
const fs = require('fs')
const path = require('path')

module.exports = function createWorlds (cacheDir) {
  const folderName = (host, port) => {
    host = String(host).toLowerCase()
    if (host === '127.0.0.1' || host === '::1') host = 'localhost' // same machine, same folder
    return `${host.replace(/[^a-z0-9.-]/g, '_')}_${port}`
  }
  const list = () => fs.readdirSync(cacheDir, { withFileTypes: true }).filter(d => d.isDirectory() && /_\d+$/.test(d.name)).map(d => d.name)
  return {
    folderName,
    list,
    dir: name => path.join(cacheDir, name),
    // "localhost:8888" or "localhost_8888" → an existing folder name; anything else is refused,
    // so a delete can never reach outside the server folders
    find: text => {
      const m = /^(.+)[:_](\d+)$/.exec(String(text).trim())
      const name = m && folderName(m[1], m[2])
      if (!name || !list().includes(name)) throw new Error(`no saved data for "${text}". Known: ${list().join(', ') || 'none'}`)
      return name
    },
    remove: name => fs.rmSync(path.join(cacheDir, name), { recursive: true, force: true })
  }
}
