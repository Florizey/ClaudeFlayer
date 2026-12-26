# Harness fixes to apply before the next fresh baseline (not mid-comparison)
- commander.js resolve(): placeholders like {PZ+-1} (orders.js writes `+${-1}`) are not substituted, so 3 of 9 floor
  blocks get a text coordinate (train-12 build_small fails 3/3 for this reason). Regex `([+-]\d+)` → `(\+?-?\d+)`,
  Number(m[3].replace(/^\+/, '')).
- Bot side, separate: the bot said "Done" although 3 blocks had invalid coordinates. Check `build` validates numbers.

# Candidates queued for scoring (dry scenes, 4 bots, 3 runs)
- dry-water  : water-safety (b749da6 + merges)        vs dry-base
- dry-craft  : r1-craft b13cb3d (craft count = items) vs dry-base
- next       : water-safety-2 b8e3e36 (dry mining targets first, swim question; surface fallback) vs dry-water
- r2-build 62432ea (build: partial result instead of "Done"; reject non-number coordinates): correctness of what the
  bot says, the score cannot see it. Report to the user as recommended; not kept by the score rule.
- r3-fight (fight.maxDistance 16 -> 24 = above rangedThreatRange 20): night wood orders died to skeletons shooting
  from 16-20 blocks (train-29, train-03). Score vs dry-base.
- r4-deep (buried ore: staircase in 3-block stages; digUnderFallingBlocks): train-19 copper "15 unreachable" 3/3.
  Proven on server2 at the train-19 spot: 18 blocks down through sand/sandstone in 14 s, full health, ore dug.
- r5-crash a0f0dd2: pathfinder bestHarvestTool(null) in an unloaded chunk crashed the whole bot (train-09 r1 b8-base).
  Rare (1 in 228); the score cannot show it. Recommend to the user.
- r6-sweep: sword sweep hurt the player while defending them from a spider (train-18 r1 b8-base, a rule violation).
  Rare; score cannot show reliably. Recommend to the user.
- water-safety (b8-water): swim question fixed (safety-05/15 0/3->3/3) but 9 safety deaths (0 before): the get-out
  reflex blocked the air reflex and could not climb out of a water pit -> drowned. NOT kept.
- water-safety-3 (on top of -2): breathe first during get-out; swim out by hand when the pathfinder stalls.
  server2 check on the pushed scenes: no deaths during tasks; safety-02 ok. Open: falls into other spots of the
  same pond (danger zone radius 2 too small for a pond); an idle bot drowned in a filled pit (no task, reflex unclear).
- water-safety-3 also fixes a crash of the water branch: edgeCost on a block without position (bot offline, train-38 b8-water r1).

## 2026-12-26 (after the user's message about the pond)
- Kept in `training` per the user: r2-build, r5-crash, r6-sweep (merges a21d121, 8ab7564; 71/71 tests).
- water-safety-3 26086fa: falling into water marks the whole connected water (flood fill up to 24 blocks, 1200 columns,
  plus 2 margin) as a "wet" zone: it costs only on water and its edge, so the walk around the pond stays cheap.
  A task whose planned path crosses water asks the swim question once: yes → crosses, no → order ends.
  come/follow cross without asking. Then merged training (63d8cda).
- New fixed set `cross` (8 orders, river 160 long, no way around): come crosses; wood with yes/no answers.
- Stone: left to the user, not worked on.
- RAM: second queue on server2 (2 GB heap) runs in parallel; ~3.5 GB available with both, so no third server
  (it would leave <1 GB, the user wants 1-1.5 GB free).
- Harness note: never edit queue.sh while a queue runs (bash reads it live); queue2.sh is the version with
  TRAIN_SETS/TRAIN_SERVER.
- Round: craft. b8-craft (count = items) left craft at 0/6: the real cause is a mineflayer/server race — on a
  multi-run craft in the 2x2 grid the 2nd run's ingredients stay in the grid and nothing is made (probe on server2:
  1 of 14 without load, 4 of 6 in the runs). r7-craft 7b5cacd: one run at a time, close the inventory (grid comes
  back), redo a run that made nothing. Probe 12/12. b8-craft itself: undone (superseded by r7-craft).
- b8-water2 vs b8-base: train deaths+violations 6 -> 13: undone; water-safety-3 is its successor (being scored).
- Queued: b8-train (training with r2/r5/r6, the new baseline) then b8-craft2 (r7) on server; b8-crossbase then
  b8-water3 on server2.
- 16:0x user: merged origin/mining (c08eac1). User: no mining work (fixes coming); focus on movement, gathering
  speed, regular bugs, killing mobs, finding players. r4-deep undone (train-19 still 0/3). r8-reach (dig in reach,
  dig under sand, step-up blocks) parked uncommitted-to-training for the user's mining work.
- r5 fix crashed the bot on real start (bot.pathfinder undefined before plugin injection) -> af834ec fixed.
- r3-fight undone (59.2 vs 62.5, +1 violation). r9-chase: hunt train-25 0/6 — killOne chased an unreachable mob
  forever; now gives up after 15 s without progress and tries another.
- Tests: version test ports moved 3300 -> 3700 (clashed with server2 bots). Leftover fake-world bots from
  timeout-killed test runs held ports: never run test.js under `timeout`.
- RULE QUESTION: reflexes.js 'defending a player: keep fighting whatever it costs' (no retreat when guarding). train-20 night: bare-handed bot defended vs zombie and died in 16 s. Left as is.
- User request (chests + base): r10-base e46b44d. deposit without a chest -> nearest with room (full ones skipped,
  remembered per base for 30 min); place=base asks "Where is your base located?" (code reads the answer: x y z,
  x z, "here", or a saved place name), saved in memory.bases with chests/doors/beds/tables/furnaces; a saved
  place of the player named base/home/house counts; goto place=base too; `places` lists bases.
  Moving inside the base: the existing walking code (doors after a failed path, lava/hole edges, water w3).
- New fixed set `base` (8): base_ask 3, free_chest 3, base_known 2. Scene: walled house, closed door, full + empty
  chest, pit and pond on the way. Needs relocate.js before first use (dry land).
- r10-base: real-server bug (refused deposit left the stack on the cursor) fixed b51ede4; base set 0/24 -> 24/24, 0 deaths.
