---
name: training
description: Trains the ClaudeFlayer Minecraft bot on the local test server. First the open topics in tests/test.md, then scenarios it makes up itself, until the user says stop. Use when the user types /training or asks to train the bot.
---

# Training the bot

Work without the user. Do not stop until they say so, or `tests/training/STOP` exists.

Read first: `CLAUDE.md`, `tests/test.md` (what to train), `tests/training/README.md` (how the tools work).

## 0. Get ready

1. `git status`: work on `Development`. Uncommitted changes that are not yours: leave them alone and tell the user.
2. `npm run setup:check`, `npm test`. Something fails: fix that first.
3. No `tests/training/server/spots.json`: `node tests/training/server.js prepare` (once, about 20 minutes).
4. Only the local server that `tests/training/server.js` starts. Never a real one.

## 1. The topics in tests/test.md

Take the first one under "Topics" that says `Status: open`, then the next. For each:

1. **Plan.** Say in a few lines what goes wrong today, how you will measure it and what you will try first.
2. **Scenes.** Add kinds to `tests/training/scenes.js` that build the situations of the topic by console, with a check that looks
   at the world. Keep some places and seeds only for scoring (`--set=score`): never look for fixes in their failures.
3. **Baseline.** `node tests/training/run.js <topic>-base --kinds=<kinds> --each=<so many that it makes about 40>`, and the same with `--set=score`.
4. **Rounds.** One cause at a time, the biggest group first: `report.js <label>` shows the failures by cause, and trouble in orders that
   worked all the same (all that was recorded of one: `report.js show <label> <id>`). Change one thing in the code, replay them
   (`--again=<topic>-base`), then a new run of the same size and `report.js compare <before> <after>`. Clearly better, and nobody hurt, nothing broken, no more deaths:
   keep it, add a case to `tests/test.js`, `npm test`, commit. Otherwise undo it.
5. **End.** The success line of the topic holds on the scoring orders three times in a row, or 8 rounds are over, or 5 rounds
   brought nothing. Set its status to `done` or `stopped`, with the date and the numbers before and after. Next topic.

## 2. Scenarios of your own

No open topic left: `node tests/training/loop.js` in the background. First it sweeps every kind in bulk: `report.js ranking` says what
to fix first. Then it makes up orders from easy to hard, weak kinds more often, and tries settings. It trains on the last commit: leave
it running while you fix something, it takes over your commit by itself. One failure is no measure: run its kind with `--each=40` first.
Whenever it adds something to `results/todo.md`, that needs code: treat it like a topic. Put what is in `results/winners.md` into
`src/` only after `npm test`. Think of new situations players get into, and add them to `scenes.js`.

## Rules

- As many bots as the PC carries: the tools add them while there are 20 TPS and more than 1.5 GB of memory free.
- The world decides, not "Done". Several runs, not one. Every attempt is logged in `tests/training/results/`.
- Never weaken protection of builds, safety of players, confirmations, the filter, checks, tests or the scoring.
- Behaviour tests and training never at the same time: `node tests/training/turn.js npm test` waits for its turn.
- The bot solves it in code. Calling the agent is the last resort.
- After every topic, tell the user in a few lines: before → after, what changed, what is still weak.
- Stopping: end what you started (`touch tests/training/STOP`, `node tests/training/server.js stop`), commit, and report.
