# movement: going places, coming to and following players, doors

| Command | Does |
|---|---|
| `goto place=<name>` or `x y z` or `player=<name>` `[range=]` | walk there (doors are handled) |
| `come player=<name>` | walk up to a player |
| `follow player=<name>` | follow, keeping 7 blocks |
| `walk blocks= dir=north` | a few steps (no dir = forward) |
| `look player=<name>` or `x y z` | turn the head |

- "come here" → `come`. "follow me" → `follow`. "go home" → `places`, then `goto place=`.
- "stop" / "stay" → `stop` (also pauses idle following until the next order).
- `goto` fails → `state`, retry once; still failing → `say msg=cant`.
