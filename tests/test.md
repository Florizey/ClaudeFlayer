# Current tests

This file says what the current set of tests is meant to achieve: what is being tested, why, and what counts as a pass.
Read it before changing or running anything in this folder.

`test.js` and `check.js` belong to the set described here. They are rewritten or adjusted for each new set of tests the
owner asks for, and this file is updated with them. The routine checks an agent does before applying a change are not part
of it.

Two kinds of tests: `check.js` and `test.js` need no server and must always pass. `training/` runs real bots on a real server
and measures (see `training/README.md`).

## Goal

The new order pipeline: every order gets an ID, is planned, done, checked in the world and only then "Done". Pass: all of
`check.js` and `test.js`, and 95 % of the scoring orders three times in a row, with no player hurt and no build broken.

## Tasks

The training does these first, three times each. One per line:

`- order | check | what the bot carries`, several orders with ` ; ` between them. Checks: `near <blocks>`, `has <count>
<item> [<other item>]` (the player has it), `dead`. Without tasks it makes up its own orders, common ones first.
