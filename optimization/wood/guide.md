# wood: cutting trees, bringing logs and planks

Uses the mining commands: `bring player= block=oak_log count=`, `findblock block=oak_log`, `tool block=oak_log`.

- "wood" without a type → the kind that is near: try `findblock` with oak_log, then birch_log, spruce_log, jungle_log,
  acacia_log, dark_oak_log, mangrove_log, cherry_log. `notes` may say where the forest is.
- "N stacks" → count = N × 64. 64 or more and no axe → `say msg=needTool item=axe` and wait.
- "planks" → `mine` the logs, `craft item=oak_planks count=<logs>` (1 log = 4 planks), then `give`.
- Logs lying sideways count as built and are never cut.
