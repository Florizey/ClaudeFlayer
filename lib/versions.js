'use strict'
// Which Minecraft version does a server run, and can the bot play on it?
// in: { host, port } → out: { version, name }; throws an error with unsupported = true when it is too new or too old.
// The newest version is whatever the installed Mineflayer supports, so updating the library is enough.
const OLDEST = '1.16.5'
const SNAPSHOT = 0x40000000 // protocol numbers of test versions start here

const lib = () => ({ data: require('minecraft-data'), newest: require('mineflayer').latestSupportedVersion, tested: require('mineflayer').testedVersions })
const unsupported = text => Object.assign(new Error(text), { unsupported: true })

// in: what the server says about itself: { name: "Paper 1.21.11", protocol: 774 }
function choose ({ name = '', protocol }) {
  const { data, newest, tested } = lib()
  const range = `The bot supports ${OLDEST} to ${newest}`
  const shown = String(name).replace(/§./g, '').slice(0, 60) || `protocol ${protocol}`
  if (protocol >= SNAPSHOT) throw unsupported(`The server runs a test version of Minecraft (${shown}). ${range}`)
  if (protocol > data(newest).version.version) throw unsupported(`The server runs Minecraft ${shown}, which is newer than the bot supports. ${range}`)
  if (protocol < data(OLDEST).version.version) throw unsupported(`The server runs Minecraft ${shown}, which is older than the bot supports. ${range}`)
  // several versions can share one protocol: take the one the server names, else the one Mineflayer is tested with
  const same = (data.postNettyVersionsByProtocolVersion.pc[protocol] || []).map(v => v.minecraftVersion).filter(v => data(v))
  const version = same.find(v => String(name).split(/[^\d.]+/).includes(v)) || same.find(v => tested.includes(v)) || same[0]
  if (!version) throw unsupported(`The server runs Minecraft ${shown}, which the bot does not know. ${range}`)
  return { version, name: shown }
}

async function detect ({ host, port }) {
  const answer = await require('minecraft-protocol').ping({ host, port, closeTimeout: 15000, noPongTimeout: 1000 })
  if (!answer || !answer.version || !Number.isInteger(answer.version.protocol)) throw new Error('the server did not say which version it runs')
  return choose(answer.version)
}

module.exports = { detect, choose, OLDEST }
