# Starting the bot

Follow this whenever the user asks to start the bot and/or start listening.

## 1. Ask

Ask for all three in one message. Skip any the user already gave; never guess or reuse old values without a yes.

| Variable | Question | Rule |
|---|---|---|
| `<ip>` | Server IP? | IP or host name, e.g. `192.168.1.20`, `localhost` |
| `<port>` | Server port? | 1-65535 |
| `<name>` | Bot's name? | 3-16 letters, digits or `_` |

## 2. Start (in the background, from the project folder)

The commands are the same on every OS; they only need Node.js (`node -v` to check; if it is missing, ask the user to install it).

1. Only if the folder `cache/libraries` does not exist: `node dependencies/install.js`
2. `node static-configs/bot.js <ip> <port> <name>`

The values apply to this run only; `metadata.json` is not changed.

## 3. Listen

Run `node static-configs/wait.js 1500` in the background and restart it after every event.
The first event should be `[spawn] joined <ip>:<port> as <name>`. If it does not come, tell the user why
(the bot's output or `node static-configs/ctl.js events` shows the error).

## Stopping

`node static-configs/ctl.js shutdown` saves the memory, leaves the server and ends the bot process.
