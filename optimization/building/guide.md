# building: placing blocks, houses and other structures

| Command | Does |
|---|---|
| `findsite player=<name> size=5` | a flat, free spot near the player |
| `house x y z size= height= wall= roof= door= doorSide= name= owner=` | box house; becomes a protected zone |
| `build blocks=[[x,y,z,item],...] name= owner=` | any shape, placed in order (long lists: `blocks=@file.json`) |
| `place item= x y z` | one block |

- Order ends in `(confirmed)` → the player already said yes, start. Otherwise a house/base/farm needs `say msg=confirm`.
- House → `findsite` → `inventory` → `house` at that spot with `owner=<player>`.
- Blocks missing → `say msg=need item=<block>` and wait.
