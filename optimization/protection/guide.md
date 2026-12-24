# protection: never break what players built

| Command | Does |
|---|---|
| `check x y z` | `free`, or the reason it is protected |
| `zones` | list the protected zones |
| `protect name= x y z x2 y2 z2 owner=` | protect a box |

- A command fails with `protected: ...` → `say msg=protected to=<player>`. After `CONFIRM yes` → `dig x y z force=true`.
- Never `force=true` without that yes.
- "this is my house" with both corners → `remember name= x y z x2 y2 z2 owner=` (memory): named place and protected zone in one.
