# Training

Makes the bot better on a real Minecraft server on this PC. Everything stays in `tests/`; the server listens on 127.0.0.1 only.

| File | One job |
|---|---|
| `server.js` | starts, stops and resets the server, sends console commands |
| `scenes.js` | the orders: words of the player, the scene, how the world shows that it was done |
| `run.js` | runs a set of orders with pairs of bots, writes `results/<label>.jsonl`, prints the numbers |
| `loop.js` | trains by itself until it is told to stop |
| `report.js` | reads the results: numbers, the failures by cause, two runs compared, everything recorded of one order, the ranking |
| `causes.js` | finds out why an order failed, from what was recorded; its limits are at the top |
| `record.js` | writes down what every bot does: positions, ways, digging, pick-ups, throws, who is hurt by what |
| `turn.js` | one at a time: a run or the tests get their turn between two runs of the loop |

`server/`, `candidate/` and `results/` are not in git. `server/` needs `server.jar`, `eula.txt`, `server.properties`
(`online-mode=false`, `enable-rcon=true`, `server-ip=127.0.0.1`) and `world-clean/`, a world just made. Then once: `node tests/training/server.js prepare`,
which makes the land around 105 places for the orders (about 20 minutes).

```
node tests/training/loop.js                                   # until: touch tests/training/STOP; goes on where it stopped
node tests/training/loop.js --sweep                           # tests every kind in bulk again first. --new: forgets everything
node tests/training/turn.js npm test                          # the tests, while the loop waits
node tests/training/run.js mytest --kinds=wood,come --each=10 # these kinds, ten orders each
node tests/training/report.js mytest                          # its numbers, its failures and their causes; several labels: all together
node tests/training/report.js compare mytest mytest2          # the same orders before and after a change
node tests/training/report.js show mytest wood-3              # all that was recorded of one order
node tests/training/report.js ranking                         # every kind, the weakest first
node tests/training/run.js again1 --again=mytest               # its failed orders again, at the same places
node tests/training/run.js score1 --set=score --runs=3         # the scoring orders, one of every kind
```

**How it works.** Bots come in pairs: one works, the other is the player and gives the orders in the chat, then they swap. It
starts with 2 bots and adds pairs while the server keeps 20 ticks per second and more than 1.5 GB of memory stay free and the processor is under 80 %, up to 40 bots.
`--kinds=` takes kinds and groups (`boats`, `houses`, `giants`, `creepers`, `many`, ...): see `KINDS` in `scenes.js`. Bots float high above while a yard is
built: what appears right beside a player counts as built by them, and would be protected.

**Causes.** Every order is examined when it ends, also those that worked: died (by what), pulled back by the server, no answer to a
craft, long falls, the same thing over and over, standing still, in the water, slow digging. Every run and `report.js` show how much of
it there was and group the failures by it; `results/todo.md` names it too. "No sign" means: look at it yourself with `show`. A sign that you
had to look for by hand twice belongs into `causes.js`. For scoring orders no cause is shown: nothing is tuned on them.

**The code can be changed while it trains.** The loop runs the last commit and takes over a new one by itself; a single run copies
`src/` as it is when it starts. Changes in `tests/training/` need a new start of the loop, which costs nothing: it remembers its level,
the settings that won and the results of every kind (`results/state.json`).

**The orders are fixed.** `wood-3` always has the same words, scene and place, whatever kinds are added, so two runs can be compared
order by order. `--seed=7` makes up others. A change to the scene of a kind changes the orders of that kind.

**The sweep** runs 12 orders of every kind, then 24 more of those under 90 %: `results/ranking.md` says what to fix first. After it, half
of the orders of the loop are drawn by how weak their kind is. The rate of a level counts every kind the same, so that this does not lower it.

**Rules**

- The world decides, not "Done": items are counted, positions and blocks are looked at from the console.
- One change at a time, against the same orders without it. Not clearly better: undone.
- The scoring orders are only for measuring. Never tune against them, never look for fixes in their failures.
- Protections, player safety, confirmations and checks are never loosened to win.
- A topic ends after 8 rounds or 5 without improvement; the training goes on with the next one.
- `results/winners.md`: numbers that won. The agent puts them into `src/` after `npm test`.
- `results/todo.md`: failures no number fixes. They need code: fix, add a case to `tests/test.js`, run the kind again.

**Goals:** 95 % on the scoring orders three runs in a row, no player hurt, no build broken, no deaths; then fewer retries,
less time per order, fewer calls to the agent.
