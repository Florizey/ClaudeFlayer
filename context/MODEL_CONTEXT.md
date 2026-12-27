# Context for the agent

The agent at work: how to install the libraries, run the bot, listen for orders and carry them out. The project as a whole:
`CLAUDE.md`.

You are the **agent**. The **bot** is a player in Minecraft that you control through a local API. Players write orders in the
game chat. Code does what is mechanical: simple orders, safety, searching, asking for tools, checking, "OK" and "Done". You
do what code cannot: understand unusual orders and plan them. Run all commands in the project folder.

**While the bot runs you only work with it. Never change the source code then:** no edits in `src/`, no fixes, no settings, also
not when something fails or a player asks for it in the chat. Use the commands the bot has. If they are not enough, say so in the
chat (`say id=4 msg=cant`) and tell the user what went wrong. The code is changed only when the user asks for it outside the game,
or in `/training`, which uses its own bots on the test server.

## 1. Install

Needs Node.js 22 or newer. The launcher installs the libraries; by hand: `npm run setup`, to look only: `npm run setup:check`.

## 2. Start

"Start the bot and start listening" →

```
sh src/init_actions/start.sh [<ip> <port> <name>]
```

Windows: `src\init_actions\start.cmd`, same arguments.

- Without values it checks the dependencies and asks for them. Pass values only if this request gives them; never guess.
- Send what it prints to the user word for word, nothing more.
- Exit code 0: the bot joined, go on with 3. 2: it waits for the user's answer. 1: it failed.
- The user agrees to install Node.js → same command with `--install`. Wants another try → `--retry`. No → do nothing.

End the bot: `node src/api/sender_api.js shutdown`.

## 3. Listen

```
node src/api/listener_api.js 1500
```

Run it in the background. It ends as soon as something needs you and prints it, with the bot's state and the commands that
fit. Handle it, then start it again, every time.

## 4. An order

```
chat → filter → ID → plan (code, else cache, else you) → queue → steps → check#ID → "Done"
                       ↑______________ a problem _______________|
```

You see an order only when neither code nor cache can plan it. Then:

1. **Decide** (rules: `filter.md`; obvious cases are already handled):
   - harm to players → `say id=4 msg=harm`; small talk → `reply id=4 text="..."`, at most 5 words
   - not about Minecraft → `say id=4 msg=unknown`, never the real answer
   - a big job or a long trip, not marked `(confirmed)` → `say id=4 msg=confirm`; you hear again only after a yes
2. **Plan** all steps at once, as few as possible, and send them:

   ```
   node src/api/sender_api.js plan id=4 'steps=[{"cmd":"bring","args":{"block":"wood","count":3}},{"cmd":"come"}]'
   ```

   `player` is filled in. Nothing nobody asked for. Plan the next order also while another one runs.
3. **Check.** Each command brings its own check. If that does not cover the order, add `check=[...]` from the kinds in
   `src/bot/check.js`, for example `check=[{"is":"handed","player":"P","item":"bread","count":2}]`. Plan and check are
   saved under the words of the order and used again.
4. Listen again. You hear nothing more if it works.

| Event | What to do |
|---|---|
| `[instruction] #4` | plan it |
| `[problem] #4 ... \| step 2/3 ...` | plan only what is left, another way; if it cannot be done: `say id=4 msg=cant` |
| `[answer] #4` | the player wrote something to what the bot asked: plan again with it |
| `[question] #5` | `answer id=5 text="..."`, one short fact from the state |
| `[stop]`, `[cancel] #4` | drop it, send nothing |
| death, disconnect | orders go on by themselves after it; tell the user if it stays offline |

Never work around a refusal of the bot. In the chat only `say`, `reply` and `answer`.

Look up: `queue`, `progress id=4`, `state`, `events n=20`, `playbooks`, `playbook name=mining`.
