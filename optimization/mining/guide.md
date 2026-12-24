# mining: digging, gathering blocks, bringing them to players

| Command | Does |
|---|---|
| `bring player= block= count= [item=] [max=]` | mine what is missing, then hand it over |
| `mine block= count= [max=]` | mine only, keep the items |
| `dig x y z` | dig one exact block |
| `findblock block= [max=] [count=]` | nearest blocks of a type (falls back to remembered spots) |
| `tool block=` | which tool it needs and whether the bot has one |
| `block x y z` | what block is there |

- "bring me N <block>" → one `bring`, never `mine` + `give`.
- `block=` is the block to mine; the dropped item is known (stone → cobblestone, iron_ore → raw_iron).
- 64 or more → `tool` first. Tool missing → `say msg=needTool item=<axe|pickaxe|shovel>` and wait.
- Under 64 without a tool → by hand, unless `tool` says "required" (stone, ores) → ask for it.
- Some blocks unreachable → `bring` still hands over what it got ("gave X of N").
- None found → `say msg=notFound item=<block>`.
