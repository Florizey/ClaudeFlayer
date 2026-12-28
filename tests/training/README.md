# Training

Makes the bot better on a real Minecraft server on this PC. Everything stays in `tests/`; the server listens on 127.0.0.1 only.

| File | One job |
|---|---|
| `server.js` | starts, stops and resets the server, sends console commands |
| `scenes.js` | the orders: words of the player, the scene, how the world shows that it was done |
| `run.js` | runs a set of orders with pairs of bots, writes `results/<label>.jsonl`, prints the numbers |
| `loop.js` | trains by itself until it is told to stop |

`server/`, `candidate/` and `results/` are not in git. `server/` needs `server.jar`, `eula.txt`, `server.properties`
(`online-mode=false`, `enable-rcon=true`, `server-ip=127.0.0.1`) and `world-clean/`, a world just made. Then once: `node tests/training/server.js prepare`,
which makes the land around 105 places for the orders (about 20 minutes).

```
node tests/training/loop.js                                   # until: touch tests/training/STOP
node tests/training/run.js mytest --kinds=wood,come --size=10 # one kind of order
node tests/training/run.js again1 --again=mytest               # its failed orders again, at the same places
node tests/training/run.js score --set=score --size=40        # the scoring orders
node tests/training/run.js mytest2 --root=/path/to/a/copy      # the bots run the code of a copy: `src/` can be changed meanwhile
```

**How it works.** Bots come in pairs: one works, the other is the player and gives the orders in the chat, then they swap. It
starts with 2 bots and adds pairs while the server keeps 20 ticks per second and more than 1.5 GB of memory stay free and the processor is under 80 %, up to 40 bots.
`--kinds=` takes kinds and groups (`boats`, `houses`, `giants`, `creepers`, `many`, ...): see `KINDS` in `scenes.js`. Bots float high above while a yard is
built: what appears right beside a player counts as built by them, and would be protected.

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
