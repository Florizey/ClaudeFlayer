'use strict'
// Installs the npm libraries listed in dependencies/package.json into cache/shared.
// npm always installs into a folder called node_modules, so it runs here and the result is moved.
// Usage: node dependencies/install.js      (run again after changing package.json)
//        node dependencies/install.js --if-missing      (does nothing when every library is already there)
const { execSync } = require('child_process')
const fs = require('fs')
const path = require('path')

const HERE = __dirname
const NPM_DIR = path.join(HERE, 'node_modules')
const LIBS = path.join(HERE, '..', 'cache', 'shared')

// Libraries that are absent or have another version than package-lock.json says
function missing () {
  const json = file => JSON.parse(fs.readFileSync(file, 'utf8'))
  const wanted = json(path.join(HERE, 'package.json')).dependencies
  const { packages } = json(path.join(HERE, 'package-lock.json'))
  const out = Object.keys(wanted).filter(n => packages[''].dependencies[n] !== wanted[n]) // package.json was changed
  for (const [key, info] of Object.entries(packages)) {
    if (!key || info.optional) continue
    const name = key.replace(/^node_modules\//, '')
    try {
      if (json(path.join(LIBS, name, 'package.json')).version === info.version) continue
    } catch (e) { /* not installed */ }
    out.push(name)
  }
  return [...new Set(out)]
}

if (process.argv.includes('--if-missing')) {
  const list = missing()
  if (!list.length) process.exit(0)
  console.log(`installing missing libraries: ${list.join(', ')}`)
}

fs.mkdirSync(path.dirname(LIBS), { recursive: true })
if (fs.existsSync(LIBS) && !fs.existsSync(NPM_DIR)) fs.renameSync(LIBS, NPM_DIR) // let npm update what is there
try {
  execSync('npm install --no-fund --no-audit', { cwd: HERE, stdio: 'inherit' })
} finally {
  if (fs.existsSync(NPM_DIR)) { fs.rmSync(LIBS, { recursive: true, force: true }); fs.renameSync(NPM_DIR, LIBS) }
}
console.log(`libraries installed in ${path.relative(process.cwd(), LIBS) || LIBS}`)
