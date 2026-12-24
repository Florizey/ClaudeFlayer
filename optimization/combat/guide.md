# combat: fighting mobs

| Command | Does |
|---|---|
| `attack target=<mob>` | go to the nearest one and fight it (zombie, pig, ...) |

- Never a player. "kill <player>" → `say msg=harm`.
- Fighting back, defending players and retreating are automatic; a paused task resumes by itself, do not restart it.
- A mob attacks a player and the bot does nothing → `attack target=<mob>`.
- "bring me its meat" → `collect item=<beef|porkchop|mutton|chicken>`, then `give`.
