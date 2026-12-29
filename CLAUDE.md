# ClaudeFlayer

A Minecraft bot that does what players ask in the game chat. Everything a model needs to know to run, test and change it.

- **Agent:** the AI, you. **Bot:** the player in Minecraft that you control. Never mix the two up, in code or in text.
- Node.js 22+, plain JavaScript (CommonJS, no semicolons, no build step), Mineflayer 4.39.1. Minecraft 1.16.5 to 1.21.11.
- Work happens on the branch `Development`. `README.md` is for users: do not change it unless asked.

Working as the agent (starting, listening, planning orders) is described step by step here: @context/MODEL_CONTEXT.md

## The flow of an order

```
player: "@claude bring me 3 wood"
  → filter     src/filter/policies.js   stop · ignore · deny · small talk · question · ask first · ORDER
  → ID         src/bot/orders.js        #7, only grows; up to 5 orders wait, one is worked on
  → plan       src/bot/commands.js      simple orders are read by code
               src/cache/<bot>/         else a plan that worked before for the same words
               the agent                else you, through listener_api.js → sender_api.js plan
  → check#7    src/bot/check.js         designed together with the plan
  → steps      skills.js, movement.js   one after the other; progress is logged with the ID
  → check      true in the world → "Done"; not true → code gets what is missing, then [problem] to the agent
  → next order, its plan is already made
```

- **Code first.** The agent is only asked what code cannot read. Common orders never cost a call.
- **"Done" is written only after the check passed.** Never make a check looser to get there.
- **The bot does some things by itself** (`reflexes.js`): fights back, runs from creepers, gets out of water and lava, eats, puts
  on armor, sits down in a boat when the player does, follows the nearest player when it has nothing to do. An order pauses and
  goes on.
- **"Get", "gather", "collect", "kill" mean: collect it and bring it to the player.** What is left over stays in
  its inventory, step blocks at trees are taken down again.
- **All parts share one object, `ctx`,** made in `src/main.js`. A task gets a `token` and calls `check(token)` after every
  wait, so it stops when it is cancelled. A reflex restarts a task with the same `args`: keep progress in `args`.

## Run the bot

| Command, in the project folder | What it does |
|---|---|
| `sh src/init_actions/start.sh [<ip> <port> <name>]` | The normal way: checks the libraries, asks for what is missing, connects. Windows: `start.cmd` |
| `node src/main.js <ip> <port> <name>` | Only the bot, in the foreground, with its log |
| `node src/api/listener_api.js 1500` | Waits until something needs the agent, prints it, ends. Start it again every time |
| `node src/api/sender_api.js <command> key=value ...` | Sends one command, for example `state`, `queue`, `progress id=4` |
| `node src/api/sender_api.js playbooks` | Every group of commands; `playbook name=mining` explains one |
| `node src/api/sender_api.js reload` | Takes over edits without a restart in `commands.js`, `check.js`, `skills.js`, `movement.js`, `src/filter/` and `src/config/` |
| `node src/api/sender_api.js shutdown` | Ends the bot |

- Never guess the server, port or name: ask.
- The API listens on 127.0.0.1 only, the port is in the bot's profile (3000).
- Logs: `src/cache/<bot>/start.log` (output since the last start), `src/cache/<bot>/<server>/logs/events.log` (everything it
  did). `events n=20` shows the last lines.
- `reload` does not cover the other files: restart the bot after changing them (`shutdown`, then start).
- Several bots: one file each in `src/config/profiles/`, with its own port and prefix; put `CLAUDEFLAYER_BOT=<name>` in front of
  the listener and sender commands.

## Files

| Path | One job |
|---|---|
| `src/main.js` | Starts everything and joins the modules |
| `src/init_actions/` | Launchers and their questions |
| `src/api/` | `server.js` runs in the bot; `listener_api.js` and `sender_api.js` are the agent's ears and mouth |
| `src/filter/` | `policies.js` decides on every message, `chat.js` answers by itself. The same rules in words: `filter.md` |
| `src/connection/` | Connect, watch, reconnect; `engine.js` loads Mineflayer, holds all fixes to it and checks the version |
| `src/bot/commands.js` | What can be called, with its help; reads simple orders |
| `src/bot/orders.js` | IDs, queue, questions, plans, running the steps |
| `src/bot/check.js` | Is it really done: one check for every command |
| `src/bot/skills.js` | How it is done: mining, wood, crafting, building, fighting, handing over |
| `src/bot/movement.js` | Its settings, walking, water, boats, staircases, what to do when stuck |
| `src/bot/reflexes.js` | What it does without an order |
| `src/bot/protection.js` | What players built stays whole |
| `src/bot/memory.js` | Reads and writes files; all caches with their limits (`LIMITS`) |
| `src/config/` | `metadata.json` servers, messages, waiting times; `tuning.js` numbers and block lists; `server-settings.json` start values for a new server; `profiles/` one file per bot |
| `src/cache/<bot>/` | Written by the bot, not in git: IDs, plans, and per server its bases, chests and places |
| `tests/` | See below |
| `dependencies/`, `mineflayer/` | Libraries and engine, see "Dependencies" |

**Cached:** places, recipes and items of a version, plans that worked, what players built. **Never cached:** health, inventory,
positions, results of checks.

## Tests

`tests/test.md` says what the current tests are for. Read it first.

| Command | Needs a server | What it does |
|---|---|---|
| `node tests/check.js` | no | Seconds. Names that do not exist, descriptions, every command has help, code and a check |
| `node tests/test.js` | no | Every behaviour, with the real code in a small made-up world |
| `node tests/test.js "part of a name"` | no | Only the cases with these words |
| `npm test` | no | Both. **Must pass before every commit** |
| `node tests/training/run.js try1 --kinds=wood,come --size=20` | local | Real bots, real orders; the world is looked at, not the "Done" |
| `node tests/training/loop.js` | local | Trains until `tests/training/STOP` exists |

- Faster: four parts at the same time, each with its own ports:

  ```
  for i in 1 2 3 4; do TEST_PORT=$((4000 + i * 500)) node tests/test.js --part=$i/4 & done; wait
  ```

- A case that fails only sometimes usually answers a question before the bot asked it: use `await t.asked('<message>')`
  instead of a fixed `sleep`, `await t.digging()` until it digs, `await t.until(() => ...)` for anything else.
- The made-up world (`tests/test-world.js`) is like the real one, ten times as fast: walking and digging take time, the server answers late
  and puts the bot back when it walks where a block still is. That fails every case. Never make it instant to get a case through.
- **Never run the behaviour tests and the training at the same time:** both measure time. While the loop runs:
  `node tests/training/turn.js npm test` waits for a gap and runs them there.

## Training

"Train the bot" or `/training` → `.claude/skills/training/SKILL.md`: first the open topics in `tests/test.md`, then scenarios of
its own, until the user says stop. Tools: `tests/training/README.md`. First time on a PC: Java 21, `server.jar`
and `node tests/training/server.js prepare`.

- **Only on the local server** that `tests/training/server.js` starts (127.0.0.1), never on a real one.
- `loop.js` does the lines under "Tasks" in `tests/test.md` first, then every kind of order in bulk (`results/ranking.md`: the weakest
  first), then random orders from easy to hard. It trains on the last commit and goes on where it stopped.
- One change at a time against the same orders without it; kept only if clearly better. Never tune on the scoring orders.
- The loop writes nothing outside `tests/`. It leaves `results/winners.md` (settings that won: put them into `src/`, then
  `npm test`) and `results/todo.md` (failures that need code: fix, add a case to `tests/test.js`, run that kind again).
- Goal: 95 % of the scoring orders three times in a row, no player hurt, no build broken, no deaths.

## Changing the code

1. Every file has one job and starts with a line that says which (JSON: `"_description"`). Keep the structure; ask before
   adding files or folders outside `tests/`.
2. A new command needs: the code in `skills.js` or `movement.js`, its help in `commands.js`, its check in `check.js`, a case in
   `tests/test.js`. `tests/check.js` fails when one is missing.
3. Numbers and block lists go to `tuning.js` or the top of `movement.js`, chat messages to `metadata.json`. Not into the code.
4. A bug seen in the game: first a case in `tests/test.js` that fails, then the fix.
5. A changed chat rule: `policies.js` and `filter.md` together.
6. **Build new things from what is there.** Before writing a new block, look for one that does it or nearly does it, and use or widen that
   one; put two copies of the same thing together. Wherever it breaks nothing and makes no result worse: a block that is
   widened is measured again with the orders that used it before. Not when the shared version gets slower or harder to read than two.

| Building block | Where | Does |
|---|---|---|
| `tasks.mine`, `bring`, `craft`, `collect`, `give`, `hunt`, `attack`, `food`, `cook` | `skills.js` | Whole jobs, also as a part of others: always through `nested`, which keeps their progress over a reflex |
| `needTool` | `skills.js` | The tool for a block, made from nothing if need be |
| `getIngots`, `cookAll` (`actions.smelt`), `getFuel` | `skills.js` | Ore → ingot; anything in a furnace; fuel |
| `putDown`, `takeAlong` | `skills.js` | Its own table or furnace: set up, taken along again |
| `fetchDrop`, `makeRoom` | `skills.js` | One item from the ground; space in the inventory |
| `prospect`, `explore` | `skills.js`, `movement.js` | Search: a tunnel at the height of an ore; on the surface, away from players |
| `smartGoto`, `walkOrGiveUp`, `reachPlayer`, `dryFirst`, `stairs` | `movement.js` | Ways: all means; with giving up; to a player; out of the water; up and down through rock |
| `equipWeapon`, `hit`, `runAway`, `wallOff`, `beginReflex` | `reflexes.js`, `orders.js` | Fighting, getting away, walls against mobs, something that interrupts an order |
| `sources`, `owned`, `isBaby`, `isProtected` | `skills.js`, `protection.js` | Food around it; animals and blocks that are not its to take |
| `bulk`, `bare`, `ores`, `creeps`, `got`, `silent` | `tests/training/scenes.js` | Scenes and checks for the training |

**Never weaken:** protection of builds, safety of players, confirmations, the filter, checks, tests or the scoring.

## Dependencies

| Command | When |
|---|---|
| `npm run setup` | First install, or to repair a broken one |
| `npm run setup:check` | Is everything there and does it load? Changes nothing |
| `node dependencies/install.js --update` | After editing `dependencies/package.json`; also updates `package-lock.json` |

- **Never run `npm install` or `npm audit fix`,** neither here nor in `dependencies/`: they break the links or change versions.
- **Never edit `mineflayer/` or `node_modules`:** every install replaces them. Fixes to the engine go into
  `src/connection/engine.js`.
- `node_modules` and `dependencies/node_modules/mineflayer` are links made by `install.js`; do not replace them with folders.
- Write `require('mineflayer')`, `require('vec3')` and so on. No paths into `mineflayer/` or `dependencies/`, no `NODE_PATH`.
- Adding or upgrading: edit `dependencies/package.json`, exact versions only (`4.39.1`, not `^4.39.1`), then `--update` and
  `setup:check`. List every library the code requires itself; those only the tests use under `devDependencies`.
- The `package.json` in the project folder holds scripts only.
