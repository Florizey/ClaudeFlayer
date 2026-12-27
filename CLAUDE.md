# ClaudeFlayer

Rules for Claude when working in this project. **Agent** means the AI; **bot** means the player in Minecraft that it controls.

How to install, run and listen: @context/MODEL_CONTEXT.md

## Dependencies

Use only this setup to install, load or change libraries. Run the commands in the project folder.

| Command | When |
|---|---|
| `npm run setup` | First install, or to repair a broken one |
| `npm run setup:check` | To see whether everything is installed and loads; changes nothing |
| `node dependencies/install.js --update` | After editing `dependencies/package.json`; also updates `package-lock.json` |

- **Where things are:** `dependencies/package.json` is the list, `dependencies/node_modules/` holds the libraries and
  `mineflayer/` holds the engine. `node_modules` in the project folder and `dependencies/node_modules/mineflayer` are
  links made by `install.js`; do not replace them with folders.
- **Loading:** write `require('mineflayer')`, `require('vec3')` and so on, in any file. No paths into `mineflayer/` or
  `dependencies/`, and no `NODE_PATH`.
- **Adding or upgrading a library:** edit `dependencies/package.json`, then run `--update` and `setup:check`. Exact
  versions only (`4.39.1`, not `^4.39.1`). List every library the code requires itself, also when another library already
  brings it in; libraries only the tests use go under `devDependencies`.
- **Never run `npm install` or `npm audit fix`** in the project folder or in `dependencies/`: they break the links or
  change versions.
- **Never edit `mineflayer/` or `node_modules`:** they are generated, not in git, and replaced by every install. Fixes to
  the engine are applied from `src/connection/engine.js`.
- **The root `package.json` holds scripts only.** Libraries never go there.

## Training

"Train the bot" → read `tests/training/README.md`, then run `node tests/training/loop.js` in the background. It goes on until
`tests/training/STOP` exists and writes nothing outside `tests/`. Tasks to train first: `tests/test.md`.

- **Never train on a real server:** only the local one that `tests/training/server.js` starts.
- **Never at the same time as `npm test`:** both measure time and disturb each other.
- **`results/todo.md`** holds failures that need code, **`results/winners.md`** settings that won. Put them into `src/` only
  after `npm test` passes.
