# items: giving, collecting, chests, crafting

| Command | Does |
|---|---|
| `inventory` | what the bot carries |
| `give player= item= count=` | walk over and hand it to the player |
| `collect [item=] [radius=]` | pick up items lying around |
| `deposit place=<name> or x y z, item=<name or all> [count=]` | put into a chest (`all` keeps tools and food) |
| `withdraw place=<name> or x y z, item= count=` | take from a chest |
| `craft item= count=` | craft; walks to a crafting table if needed |
| `drop item=<name or all> [count=]` | drop on the spot |

- Already carried → `give`. Not carried but minable → `bring` (mining).
- Ingredients missing → `say msg=need item=<ingredient>`.
