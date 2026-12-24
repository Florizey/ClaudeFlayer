# memory: places, notes, and the saved data of each server

| Command | Does |
|---|---|
| `places` / `notes` | list named places / notes |
| `remember name= [x y z or player=] [owner=] [note=]` | save a place (default: where the bot stands); with `x2 y2 z2` it is also protected |
| `forget name=` | delete one place and its zone |
| `note text=` | save a note |
| `worlds` | servers with saved data |
| `forgetworld [name=<host>:<port>]` | delete everything saved about a server (default: this one) |

- "remember this as X" → `remember name=X player=<player>`, then `say msg=understood`.
- "forget my house" → `forget name=`, never `forgetworld`.
- "delete information about this world" → `forgetworld`, only if the order ends in `(confirmed)`; otherwise
  `say msg=confirm to=<player>` first. It cannot be undone.
- Another world → `worlds`, then `forgetworld name=`. Unclear which one → `say msg=cant`, do not guess.
