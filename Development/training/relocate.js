'use strict'
// Moves each order's scene (loc) to the nearest dry land, so a player is not standing on the sea when asking for stone or a
// house. Water cases keep their own scenes (the water mod, the safety set build their ponds). Deterministic: same world,
// same result. The order itself (text, seed, mods, check) is not changed; the old spot is kept as wetLoc.
// Usage: TRAIN_SERVER=server2 node relocate.js train holdout safety   (a running test server with the clean world)
const fs = require('fs')
const path = require('path')
const rcon = require('./rcon')
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const STEP = 48; const MAX = 1500; const RING = 20; const APART = 400

async function main () {
  const r = await rcon.connect()
  const loaded = async (x, z) => { for (let i = 0; i < 150; i++) { if (/passed/.test(await r.cmd(`execute if loaded ${x} 0 ${z}`))) return true; await sleep(200) } return false }
  const wetAt = async (x, z) => /passed/.test(await r.cmd(`execute positioned ${x} 0 ${z} positioned over motion_blocking_no_leaves unless block ~ ~-1 ~ #minecraft:dirt unless block ~ ~-1 ~ #minecraft:sand unless block ~ ~-1 ~ #minecraft:base_stone_overworld unless block ~ ~-1 ~ gravel unless block ~ ~-1 ~ snow_block unless block ~ ~-1 ~ snow`))
  const dry = async (x, z) => {
    await r.cmd(`forceload add ${x - RING} ${z - RING} ${x + RING} ${z + RING}`)
    try {
      if (!await loaded(x - RING, z - RING) || !await loaded(x + RING, z + RING)) return false
      for (const [dx, dz] of [[0, 0], [RING, 0], [-RING, 0], [0, RING], [0, -RING], [RING, RING], [-RING, -RING], [RING, -RING], [-RING, RING]]) if (await wetAt(x + dx, z + dz)) return false
      return true
    } finally { await r.cmd(`forceload remove ${x - RING} ${z - RING} ${x + RING} ${z + RING}`) }
  }
  const taken = []
  const far = (x, z) => taken.every(t => Math.hypot(t.x - x, t.z - z) >= APART)
  // candidate offsets, nearest first
  const offs = []
  const K = Math.floor(MAX / STEP) // grid centred on the order's own spot: offset 0 comes first
  for (let i = -K; i <= K; i++) for (let j = -K; j <= K; j++) if (Math.hypot(i * STEP, j * STEP) <= MAX) offs.push([i * STEP, j * STEP])
  offs.sort((a, b) => Math.hypot(...a) - Math.hypot(...b))
  for (const set of process.argv.slice(2)) {
    const file = path.join(__dirname, 'sets', `${set}.json`)
    const list = JSON.parse(fs.readFileSync(file, 'utf8'))
    let moved = 0; let failed = 0
    for (const o of list) {
      const base = o.wetLoc || o.loc
      let found = null
      for (const [dx, dz] of offs) {
        const x = base.x + dx; const z = base.z + dz
        if (!far(x, z)) continue
        if (await dry(x, z)) { found = { x, z }; break }
      }
      if (!found) { failed++; taken.push(o.loc); continue }
      if (found.x !== base.x || found.z !== base.z) { o.wetLoc = base; o.loc = found; moved++ } else { delete o.wetLoc; o.loc = found }
      taken.push(found)
    }
    fs.writeFileSync(file, JSON.stringify(list, null, 1))
    console.log(`${set}: ${moved} of ${list.length} scenes moved to dry land${failed ? `, ${failed} without dry land nearby (kept)` : ''}`)
  }
  r.close()
}
main().then(() => process.exit(0), e => { console.error(e); process.exit(1) })
