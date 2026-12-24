# ClaudeFlayer
ClaudeBot is a Minecraft helper bot that players control through game chat. A player types an order starting with @claude. Claude reads it through a small local API and makes the bot carry it out with Mineflayer: gathering, mining, building, bringing items, following, or fighting mobs.

A lightweight Minecraft helper bot (Java Edition 1.8 – 1.21.11) controlled by Claude.

## Start / stop

- **Start:** double-click `start-bot.cmd` (installs dependencies the first time).
  Another server profile: `start-bot.cmd <name>`.
- **Stop:** close the window, or run `stop-bot.ps1`.
- Claude then needs to be listening (`wait.js`) to answer `@claude` messages. The bot's safety reflexes and
  idle behaviour work without Claude.

## In game

| Type | Effect |
|---|---|
| `@claude <order>` | an order for Claude. Only messages that start with `@claude` count (whispers too) |
| `@cancel` | cancels the current order (also `@claude cancel`) so a new one can be given |
| `!stop`, `@claude stop` | stops everything instantly; it stays put (no following) until the next order |
| `yes` / `no` | answers the bot's confirmation question |

## Files

| File | What it holds |
|---|---|
| `config.json` | servers, account, allowed players (`owners`), chat prefix, message texts, reflex settings |
| `idle.json` | what the bot does when idle (default: walk to the nearest player, keep 7 blocks away) |
| `memory.json` | cache: places, protected zones, player-placed blocks, resources, players, notes |
| `CLAUDE.md` | the rules Claude follows when controlling the bot |
| `bot.js` | core: connection, reflexes, protection, memory, chat, control API |
| `lib/skills.js` | commands; hot-reloadable without disconnecting |
| `ctl.js`, `wait.js` | Claude's command and listener tools |
| `logs/events.log` | everything the bot saw and did |

## Settings worth knowing

- `owners`: empty = every player can give orders. Put usernames in to restrict.
- `reflexes.helpPlayers` / `helpRange`: attack mobs that hurt a player the bot can see within this range
  (it never retreats while defending a player).
- `reflexes.retreatHealthBelow`: health at which it stops fighting and runs to the nearest player.
- `protection.margin`: how many blocks around player builds are off-limits for digging.
- `reconnect.onKick`: `false` = after a kick it stays out.
- `orders.graceSec`: how long after Claude's last command an order still counts as running. While an order runs,
  other `@claude` orders get `messages.busy`.
- `chat.autoAck`: `true` = the bot says "OK" itself the moment an order arrives.
- Edit `idle.json` while running; it reloads automatically. After editing `config.json` or `lib/skills.js`,
  Claude runs `node ctl.js reload`.
