'use strict'
// Installs the npm libraries listed in dependencies/package.json into cache/libraries.
// npm always installs into a folder called node_modules, so it runs here and the result is moved.
// Usage: node dependencies/install.js      (run again after changing package.json)
const { execSync } = require('child_process')
const fs = require('fs')
const path = require('path')

const HERE = __dirname
const NPM_DIR = path.join(HERE, 'node_modules')
const LIBS = path.join(HERE, '..', 'cache', 'libraries')

fs.mkdirSync(path.dirname(LIBS), { recursive: true })
if (fs.existsSync(LIBS) && !fs.existsSync(NPM_DIR)) fs.renameSync(LIBS, NPM_DIR) // let npm update what is there
try {
  execSync('npm install --no-fund --no-audit', { cwd: HERE, stdio: 'inherit' })
} finally {
  if (fs.existsSync(NPM_DIR)) { fs.rmSync(LIBS, { recursive: true, force: true }); fs.renameSync(NPM_DIR, LIBS) }
}
console.log(`libraries installed in ${path.relative(process.cwd(), LIBS) || LIBS}`)
