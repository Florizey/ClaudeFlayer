'use strict'
// Installs the libraries listed in dependencies/package.json and puts the engine in its own folder:
//   dependencies/node_modules/             the libraries, exactly the versions in package-lock.json
//   mineflayer/                            the engine, moved out of dependencies/node_modules
//   dependencies/node_modules/mineflayer   link to mineflayer/
//   node_modules                           link to dependencies/node_modules, so require('<name>') works in every file
// Usage: node dependencies/install.js                 installs everything again
//        node dependencies/install.js --if-missing    only when something is missing or has the wrong version
//        node dependencies/install.js --check         changes nothing; exit code 1 when something is wrong
//        node dependencies/install.js --update        after editing package.json: updates package-lock.json too
const { execSync, spawnSync } = require('child_process')
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const LIBS = path.join(__dirname, 'node_modules')
const ENGINE = path.join(ROOT, 'mineflayer')
const ENGINE_LINK = path.join(LIBS, 'mineflayer')
const ROOT_LINK = path.join(ROOT, 'node_modules')

const json = file => JSON.parse(fs.readFileSync(file, 'utf8'))
const stat = p => fs.lstatSync(p, { throwIfNoEntry: false })
const real = p => { try { return fs.realpathSync(p) } catch { return null } }

// out: what is wrong with the installation, one line each; empty when it is complete
function problems () {
  const out = []
  const wanted = json(path.join(__dirname, 'package.json'))
  const { packages } = json(path.join(__dirname, 'package-lock.json'))
  for (const kind of ['dependencies', 'devDependencies']) {
    const [a, b] = [wanted[kind] || {}, packages[''][kind] || {}]
    for (const n of new Set([...Object.keys(a), ...Object.keys(b)])) if (a[n] !== b[n]) out.push(`${n}: package.json and package-lock.json differ (run with --update)`)
  }
  for (const [key, info] of Object.entries(packages)) {
    if (!key || info.optional) continue
    let found = null
    try { found = json(path.join(__dirname, key, 'package.json')).version } catch { /* not installed */ }
    if (found !== info.version) out.push(`${key.replace(/^node_modules\//, '')}: ${found ? `version ${found}, expected ${info.version}` : 'missing'}`)
  }
  if (!real(ENGINE) || real(ENGINE_LINK) !== real(ENGINE)) out.push('dependencies/node_modules/mineflayer is not a link to mineflayer/')
  if (!real(LIBS) || real(ROOT_LINK) !== real(LIBS)) out.push('node_modules is not a link to dependencies/node_modules')
  return out
}

// Loads the engine the way the bot does: from src/, in a new process, without help from NODE_PATH
function loads () {
  const code = `const from = require('module').createRequire(${JSON.stringify(path.join(ROOT, 'src', 'main.js'))})
    from('mineflayer'); from('mineflayer-pathfinder'); from('vec3'); console.log(from.resolve('mineflayer'))`
  const env = { ...process.env, NODE_NO_WARNINGS: '1' }
  delete env.NODE_PATH
  const r = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', env, windowsHide: true })
  if (r.status !== 0) return [`the engine does not load: ${(/^\w*Error.*$/m.exec(r.stderr) || [r.stderr.trim()])[0]}`]
  const at = r.stdout.trim()
  return at.startsWith(real(ENGINE) + path.sep) ? [] : [`the engine loads from ${at}, not from mineflayer/`]
}

// Never replace something this script did not make
function refuseToOverwrite () {
  const link = stat(ROOT_LINK)
  if (link && !link.isSymbolicLink()) throw new Error('node_modules in the project folder is a real folder, not the link made here. Look at what it holds and remove it first.')
  const engine = stat(ENGINE)
  if (!engine) return
  if (engine.isSymbolicLink() || !engine.isDirectory()) throw new Error('mineflayer is not a normal folder. Remove it first.')
  if (!fs.readdirSync(ENGINE).length) return
  let name = null
  try { name = json(path.join(ENGINE, 'package.json')).name } catch { /* something else */ }
  if (name !== 'mineflayer') throw new Error('mineflayer/ holds something else than the engine. Look at what it holds and empty it first.')
  if (stat(path.join(ENGINE, '.git'))) throw new Error('mineflayer/ is a git checkout, which would be lost. Move it away first.')
}

// Folder links: relative, so the project can be moved; Windows needs a junction, which is always absolute
function link (target, at) {
  if (process.platform === 'win32') fs.symlinkSync(target, at, 'junction')
  else fs.symlinkSync(path.relative(path.dirname(at), target), at)
}

function install (update) {
  refuseToOverwrite()
  if (stat(ENGINE_LINK)?.isSymbolicLink()) fs.unlinkSync(ENGINE_LINK) // npm must never reach mineflayer/ through it
  execSync(`npm ${update ? 'install' : 'ci'} --no-fund --no-audit`, { cwd: __dirname, stdio: 'inherit' })
  fs.rmSync(ENGINE, { recursive: true, force: true })
  fs.renameSync(ENGINE_LINK, ENGINE)
  link(ENGINE, ENGINE_LINK)
  if (stat(ROOT_LINK)) fs.unlinkSync(ROOT_LINK)
  link(LIBS, ROOT_LINK)
}

function main () {
  const has = flag => process.argv.includes(flag)
  if (has('--check') || has('--if-missing')) {
    const found = problems()
    if (!found.length && has('--check')) found.push(...loads())
    if (!found.length) { if (has('--check')) console.log('dependencies: all good'); return }
    console.log(`dependencies: ${found.length} problem${found.length > 1 ? 's' : ''}\n  ${found.slice(0, 10).join('\n  ')}${found.length > 10 ? `\n  and ${found.length - 10} more` : ''}`)
    if (has('--check')) { process.exitCode = 1; return }
  }
  install(has('--update'))
  const left = problems()
  if (!left.length) left.push(...loads())
  if (left.length) throw new Error(`installed, but something is wrong:\n  ${left.join('\n  ')}`)
  console.log(`dependencies installed: mineflayer ${json(path.join(ENGINE, 'package.json')).version} in mineflayer/, the other libraries in dependencies/node_modules/`)
}
try { main() } catch (e) { console.error(`dependencies: ${e.message}`); process.exitCode = 1 }
