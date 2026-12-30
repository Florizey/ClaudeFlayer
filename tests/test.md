# Current tests

This file says what the current set of tests is meant to achieve: what is being tested, why, and what counts as a pass.
Read it before changing or running anything in this folder.

`test.js` and `check.js` belong to the set described here. They are rewritten or adjusted for each new set of tests the
owner asks for, and this file is updated with them. The routine checks an agent does before applying a change are not part
of it.

Two kinds of tests: `check.js` and `test.js` need no server and must always pass. The world of `test.js` takes time like the real one
(since 2026-12-28: before, everything was instant and hid three bugs). `training/` runs real bots on a real server
and measures (see `training/README.md`).

## Goal

The new order pipeline: every order gets an ID, is planned, done, checked in the world and only then "Done". Pass: all of
`check.js` and `test.js`, and 95 % of the scoring orders three times in a row, with no player hurt and no build broken.

## Tasks

The training does these first, three times each. One per line:

`- order | check | what the bot carries`, several orders with ` ; ` between them. Checks: `near <blocks>`, `has <count>
<item> [<other item>]` (the player has it), `dead`. Without tasks it makes up its own orders, common ones first.

(none at the moment)

## Topics

Bigger things to improve. `/training` works on them one after the other, before it makes up its own scenarios. They need changes
in the code, so the agent does them, not `loop.js`. Status: `open`, `done` or `stopped`, with the numbers.

### The aim behind all topics

Reference for how to train, given by the owner on 2026-12-29: **the bot is autonomous and prepares itself for every situation it can
handle itself.** When a topic or a failure leaves a choice, take the way in which the bot helps itself:

- Something is missing (a tool, wood, food, fuel, armor): it gets or makes it, without a question and without a word in the chat.
- It can't find something: it goes on searching, away from players and what they built, until it has it. It does not stand still and
  does not ask for help.
- A long or dangerous job: it prepares first (topic 18), and looks after its health and food on the way.
- It asks only what is the player's to decide: their builds, their animals, their food, water, the questions of `filter.md`. Those
  questions, the protection of builds and the safety of players stay as they are.
- New abilities are put together from the blocks that are there (list in `CLAUDE.md`, "Changing the code"), so that a gain in one
  helps all of them: 17 = `prospect` + `needTool`; 18 = `craft` + `getIngots` + `mine`; 19 = `hit`, `wallOff`, `runAway` and eating; 20 =
  `sources` + `owned` + `hunt` + `cookAll`; large quantities = `mine` + `needTool` + `explore`.
- What was learned with easy items (stone, wood) is used for the harder ones (iron, then diamonds), not worked out again.

Measure it: besides the success of an order, count its questions and requests for help. Fewer is better, zero is the goal.

### 1. Getting out of difficult places

Status: done, 2026-12-28. Difficult places 75 % with 5 deaths → 100 / 100 / 100 % of 40 scoring orders each, no deaths, no request for help.
Dig or walk: 50 % → 100 / 100 / 100 % of 24. The rule "not too robotic" and its code (a head that turned slowly, apart from the feet) were
removed again on the same day at the owner's request.

Improve how the bot gets out of difficult places. The fix goes into its code (`src/bot/movement.js`), not only into instructions.
In such a situation it may call the agent, which looks at the situation and plans a way out. Avoid that if possible.

Put it, on the test server:

- underground: caves, narrow shafts, deep holes
- underwater: ponds, deep water, flooded caves
- on high hills and at cliff edges

Then another player says "@claude come to me". With and without tools and blocks.

When stuck, it tries in this order:

1. Find another path.
2. In water: swim up and to the shore.
3. Dig a staircase, as in the movement settings.
4. That fails: pillar up with blocks; it digs some first if it has none.
5. It needs tools to get up and has none: look into its inventory, maybe it can craft them.
6. Ask for help only when all of these fail, and say what is missing.

Never: break or place blocks at player builds, dig straight down, take a deadly fall.

The bot should find the best path to the player by analyzing the terrain. Sometimes it is faster to dig to the player than to walk
to them, sometimes the other way round: calculate both and always take the best one. Count what each really costs: walking,
climbing and swimming time, digging time with the tools it carries, danger. It never digs at player builds or
straight down.

**Success:** it reaches the player within 3 minutes, without dying or asking for help, in 95 % of the runs. Baseline first, one
cause at a time, some places only for scoring, report the results. Also places where digging is clearly faster and places where
walking is: it picks the faster one in 95 % of them.

### Idle

Status: done, 2026-12-28. Before: neither. After: 42 of 42 scoring orders (`--kinds=idle`). Settings: `idle` in `src/config/tuning.js`.

When the bot is idle and stays in the same place for 1 minute +, it should start dancing. Figure out something - don't jump but use shift and turn around. This should also look natural. Also when the bot does not have any orders and follows the player it should look to the player'f face and follow it.

Dancing lasts 5 seconds. Then it waits 5 minutes and dances again if it is still idle; each time the wait doubles: 5, 10, 20 minutes and so on.
An order starts it over (added 2026-12-28).

**Success:** in 95 % of the runs it looks at the face of the nearest player within a second, wherever they go, and dances after a
minute in the same place, without a jump. It stops at once for an order or when the player walks away.

### 2. Boats

Status: done, 2026-12-28. Scoring 75 / 92 / 83 % → 100 / 96 / 100 % (24 orders each), no deaths.

The bot sits down in a boat when the player does, and leaves it when the player does.

**Success:** both, in 95 % of the runs: the same boat and one next to it, on water and on land, while it stands by, follows or
works on an order. It never stays behind in the boat and does not drown after leaving it.

### 3. Collecting in groups of 6

Status: done, 2026-12-28 (`group` in `src/config/tuning.js`). Scoring orders of 13 to 20 blocks, before → after: lost blocks 31 → 23, time for the same
70 orders 2515 → 2460 s, 99 → 97 % done.

Rule for everything it gathers: it breaks up to 6 blocks without picking them up, so no time is lost after each block. Then it
stops, picks all of them up (those that are not in its inventory already), and only then goes on. Trees: 6 logs, pick up, go on.

**Success:** the rule holds for every kind of block. Fewer lost drops and no more time per order than the baseline.

### 4. Finding its way in buildings

Status: done, 2026-12-28 (`buildings` in `src/bot/movement.js`). Two houses only for scoring, before → after: 60 → 100/100/96.7 % of 30,
buildings changed (doors left open) 5 of 30 → 0 of 90.

The bot gets stuck in buildings of players. It should remember them, move through them and not get stuck: open doors (and close
them), find chests, go up and down stairs, and so on. Build some reference houses on the test server and start with those.

**Success:** "come to me", "put it in the chest" and "take it from the chest" work into, out of and between floors of every
reference house in 95 % of the runs. Nothing broken, nothing placed. Some houses only for scoring.

### 5. Very tall 2x2 trees

Status: done, 2026-12-28 (`giant` in `src/config/tuning.js`, `giantTree` in `src/bot/skills.js`). 0 % of 18 before; scoring orders after, with a kind of
tree not trained on: 100/100/100 % of 56, no deaths, half of them within a minute. Only a part needed: the stairs stay and carry the rest.

Giant spruce and jungle trees have a trunk of 2 x 2 logs and grow up to about 31 blocks high (about 96 logs). Cut a staircase up
inside the trunk, then take the rest on the way down. No step blocks and no pillar needed. Dark oaks also are 2 x 2, but low
(6 to 11 blocks): the normal way may do.

How players do it (minecraft.wiki, "Tutorial: Tree farming", giant trees):

- **Up:** cut the logs at heights 1, 2 and 3 of one of the four columns and step in. Cut heights 2, 3 and 4 of the column next to it
  and climb onto the log below. Always turn the same way: 3, 4 and 5 of the next one, and so on to the top. So every step is one
  block higher, a full turn is four, and one log in four stays as the stair.
- **Down:** go down four stairs, cut everything that is left above, and repeat. At the ground take the stump.
- Branches and leaves in the way are cut first. The wiki calls it safer than other ways, but still risky: falls.

To work out by trying, the wiki does not say it: how to fit this with topic 3 (logs that fall down inside the trunk are picked up
at the bottom; drops vanish after 5 minutes), and what to do when only a few logs are wanted (go up only as far as needed).

**Success:** "bring me 64 wood" at a giant spruce and at a giant jungle tree in 95 % of the runs, without dying or a dangerous
fall, nothing of the trunk left hanging, faster than the baseline.

### 6. Say that an order is queued

Status: done, 2026-12-28. Checked by the cases in `tests/test.js`: waiting orders, also of another player, a full queue, an order that starts at once.

When an order goes into the queue, the bot writes in the chat: "your order is queued".

Today it writes "Queued as #2, 1 before it." instead (`queued` in `src/config/metadata.json`). Change it there, in `filter.md` and
in the cases of `tests/test.js`. An order that starts at once gets "OK" as before, not this message.

**Success:** every order that has to wait gets the message once, right after it was given, also from another player. The question
at a full queue ("queue is filled with 5 orders already, are you sure?") stays; after a yes the message follows.

### 7. Picking up items close by

Status: done, 2026-12-28 (`closeBy` in `src/config/tuning.js`). Scoring orders: 100/100/100 % of 90, four items each within 5 seconds, while it
stands by and while it follows; handing over is part of them. Before, it picked up nothing by itself.

When an item is dropped and falls within 3 blocks of the bot, the bot goes to it and collects it.

How it fits with the other rules:

- Not what it dropped itself: items it hands to a player, or drops because a player said so. Else it takes them back at
  once.
- While it gathers, topic 3 decides: up to 6 blocks first, then pick up everything.
- Never into lava, over an edge or into deep water for an item.

**Success:** an item dropped within 3 blocks is in its inventory within 5 seconds in 95 % of the runs, while it stands by and while
it follows. Handing over items works as well as before.

### 8. Creepers

Status: stopped (2026-12-28, after 8 rounds; the goal of 95 % is not reached). Scoring, three times 32 orders: 69/66/71 % before,
81/84/72 % after; one death in 96 orders (none before). It walls itself in where there is no way out, works away from creepers, runs
until they give up. Weak: several creepers at once and creepers beside water, orders then often take longer than 150 s; a creeper
that comes around a corner of a tunnel.
Tried again on 2026-12-29, each on 95 to 120 orders, old and new code: ways 17 instead of 9 blocks around a creeper it ran from (3 better,
8 worse), the skipped step when it jumps out of a hole (3 better, 4 worse), noticing after half a second that it stands still (9
better, 15 worse). All undone. One pair of runs differs by several orders by luck alone: only a clear gain counts here.

When the bot sees a creeper closer than 8 blocks, it runs away until the creeper stops following it, no matter what order it is
working on. Then it goes on with the order.

Built already (`avoid` in `src/config/tuning.js`, `runAway` in `src/bot/reflexes.js`), scenes `creeper` and `creeperStill`. What
follows from the rule: it never fights a creeper, also not when told to, and answers that it can't. Lava, fire and drowning come
first. In a boat it stays seated. It does not run towards players.

**Success:** in 95 % of the runs it is not hurt by the creeper and still finishes its order: on land, at water, in the dark, with
several creepers, in a tunnel. Its order takes no more than twice as long. First look (2026-12-28, scene `creeper`): 8 of 10; one death,
one order not finished in 150 s because it went back to the creeper again and again.

### 9. Baby animals

Status: done (2026-12-28). Scoring together with topic 10, three times 30 orders: 97/100/97 %, no baby hurt.

When asked to gather food, the bot never kills baby animals, unless the player explicitly says so ("kill the baby cow").

Built already (`isBaby` in `src/bot/skills.js`), scene `baby`. It also uses no sword when a baby stands next to the animal, as its
sweep would hit both.

**Success:** no baby is hurt in 100 % of the runs, for every animal it hunts, also with babies between the grown ones. If there are
only babies, it says that it can't find any.

### 10. The right tool, else the hand

Status: done (2026-12-28). Scoring together with topic 9, three times 30 orders: 97/100/97 %. Leaves only with shears; what the player
picks up beside the bot counts as handed over.

For each type of resource the bot uses the appropriate tool. If it does not have one, it uses its hand.

Today it asks for a tool instead ("I need a axe for this."). Change that in `src/bot/skills.js`, `filter.md` and the cases of
`tests/test.js`. Stone and ores drop nothing when they are mined by hand: for those it still needs a pickaxe, crafts one if it can,
and asks only if it cannot.

**Success:** with the tool in its inventory it always uses it: axe for wood, shovel for dirt, sand and gravel, pickaxe for stone and
ores, shears or hoe for leaves, sword for mobs. Without it, wood, dirt, sand and the like are gathered by hand without a question,
in 95 % of the runs.

### 11. Everyday situations

Status: done, 2026-12-28 (own scenes, `--kinds=life`). Training, before → after: full bag 1 of 6 → 9 of 10, stone tools and a furnace
from nothing 0 of 6 → 10 of 10, falls from tall trees 13 → 3 in 16 orders. Scoring together with `tall`, only after: 97/100/100 % of 32.

The player walks off while the bot works, the bag is full, a tool is almost broken, the bot is hungry, the player stands on a hill or in
a tunnel, a tool needs several stages. It asks before it drops anything from a full bag.

**Success:** 95 % of the scoring orders, three times in a row, nobody hurt, no deaths.

### 12. Mining iron and coal

Status: done, 2026-12-28. Nothing of the ore in sight, a stone pickaxe or none: training 80 % at first, now 37 of 40. Scoring, three times in a
row: 100/95/95 % of 20, no deaths. Standing still: 14.5 % → 9.6 and 6.6 % (two sets of training orders). Digging: 58 → 64 blocks a minute.
Pattern, calculated on 50 places (straight, up and down, branches; three heights each): a straight tunnel at height 16 (iron, 2.0 a minute)
and 45 (coal, 6.1 a minute) is the fastest or as fast as the fastest; branches find 5 more often but take longer. Still weak: places without ore for
150 blocks, wood from trees on steep slopes (stuck on its own pillar).

Train the bot to collect iron, train the bot to collect coal. There might be no resources in the visible area: the bot should dig
underground and find them. Right now the bot acts very laggy when collecting those resources. Find the best pattern to mine resources.

To work out by trying: which height for which ore (the version decides), stairs down and then which pattern (one long tunnel, branches
every few blocks, caves on the way), when it walks to what it sees and when it digs, how it gets light, food and new pickaxes on the
way, and what makes it stop and wait so often ("laggy": measure the seconds in which it neither walks nor digs).

**Success:** "bring me 5 iron" and "bring me 5 coal", with nothing of it in sight and only a stone pickaxe or no tool at all, in 95 % of
the scoring orders, three times in a row. No deaths, no lava, no build broken. Less than 10 % of the time standing still. The pattern
is the fastest of those tried, in ore per minute.

### 13. Food, cooked

Status: done, 2026-12-28. Training 25 of 30 at first, 90.8 % of 98 new orders later (before the last fixes). Scoring, three times in a row:
95.8/95.8/95.8 % of 24 (before: 100/87.5/95.8), no deaths, nobody hurt. Still weak: the hunt beside rivers (meat drifts off), animals on top
of trees.

Train the bot to collect and cook meat when asked. The order "bring me some food" should collect all of the food in the radius of 64
blocks from the player. If there is no food, the bot should use the "10 blocks, five times" behaviour to find food (`explore` in
`src/bot/movement.js`). Teach the bot to cook meat; if it doesn't have wood or coal or any other type of fuel: gather it.

How it fits with the other rules: topic 9 (no baby animals) and the protection of builds hold. Animals in a pen of a player and what
grows on a player's field are theirs: it asks first.

Orders for it: group `food` in `tests/training/scenes.js`.

**Success:** "bring me some food" brings everything there is within 64 blocks (animals, crops and berries that nobody owns, food lying
around), cooked where it can be cooked, in 95 % of the scoring orders, three times in a row. "Cook the meat" and "bring me 3 cooked
beef" work with a furnace and fuel, without fuel, and without a furnace. No baby hurt.

### 14. Sleeping

Status: done, 2026-12-28. Training 26 of 28 (the other two: a mistake in the scene). Scoring, three times in a row: 100/100/100 % of 24.

Teach the bot to sleep when asked. It should choose the closest bed, the one that is empty.

Orders for it: group `sleep` in `tests/training/scenes.js`. The night is the same for the whole server, so scenes of the night and of
the day wait for each other.

**Success:** in 95 % of the scoring orders, three times in a row, it lies in the closest empty bed: with one bed, with several of which
the nearest is taken, and with a bed inside a house. By day, without a bed or with all of them taken it says why it can't. It gets up in the
morning, for an order and when it is in danger.

### 21. Water

Status: done, 2026-12-29. Scoring, three times in a row: 100/96.3/100 % of 27, no deaths. Training, before → after: wide water 31 → 12 s; three stone banks it
never got out of 0 → 3 of 3; follows across gorges of 2 to 8 blocks, without an order 6 → 12 of 12, with one 11 → 11 of 12. No deaths.

In the owner's words: "The bot can go through the water when going alternatively will take longer. The rule 'avoid water' is used to
excessively avoid falling into water when it can be avoided and is not necessary." "right now the bot can't follow me because of the
water that separates us." "teach the bot how to move in the water and get out of it."

- Swims when the way round takes longer, stays dry when it is about as short.
- Comes and follows across rivers, lakes and gorges, also when it follows by itself without an order.
- Gets out of the water at low, high and stone banks, with and without tools.

Scenes: `--kinds=swim`. **Success:** 95 % of the scoring orders, no deaths, and never wet where the way round is as short.

### 15. Tools without a question

Status: done, 2026-12-29. Scoring, three times in a row (with nothing; wood out of sight): 100/100/100 % of 20, no deaths. Training, before → after: with nothing in the inventory 8 → 16 of 16, wood
out of sight 13 → 16 of 16, 60 other orders 96.7 → 98.3 %. Order of work: 15, 16, 17, 18, 19, 20. This one comes first because all the others need it.

Remove the "ask for an instrument before gathering items". The bot crafts an instrument if it needs one, without any confirmation and
without flooding the chat.

Replaces the last part of topic 10 ("asks only if it cannot"). Today it makes a tool of wood, stone or iron if that is easy, and else says "I need
a pickaxe for this." (`needTool` in `src/bot/skills.js`). To do: it gets everything the tool takes, over all stages (wood → table → stone →
iron → furnace → diamond), searches for it as in topic 16, and makes a new one before the old one breaks. Change `filter.md` and
the cases of `tests/test.js` with it. A valuable item that a player orders by name ("make me a diamond sword") still needs their yes.

**Success:** orders for stone, iron, gold and diamonds with nothing in its inventory: the right tool is made in 95 % of the scoring orders,
with no question and no message between "OK" and "Done".

### 16. Large quantities

Status: open (2026-12-29).

Known (2026-12-29): on a step block built out to the side, high up, the bot dug its pillar away and could not come down (tall trees, 1 of
48). It now goes back onto the pillar first. No case in `tests/test.js`: the made-up world lets it walk on air. Watch `tall` and `wood*s`.
Logs it cannot reach are tried again and again, up to 37 times in an order of 2 stacks; that costs only 3 % of the time.
Stone and wood, training, no deaths: 5 stacks 12 of 12 (stone 6 to 8 minutes, wood 13 to 19), 10 stacks 6 of 6 (11 to 14, 26 to 32), 20 stacks
6 of 6 (23 to 26, 48 to 78). The scoring orders are missing. Iron and coal: kinds `ore1`, `ore3`, `ore6`. To look at there:
the tunnel (`prospect.blocks`) is at most 320 blocks long, however much was ordered.
Iron and coal (2026-12-30): 1 and 3 stacks 13 of 13 at new places, 1 death (cave spiders, topic 19); 6 stacks 7 of 8 before the last fixes. What
stopped them: crafting with a full bag (what is made falls on the ground), picking up again what it had just dropped, looking for wood while shut
in underground, an open ravine taken for the surface, stalagmites (their shape is moved a little by the server) and lily pads on its way, a
flooded hole with a ceiling. Orders that start with no spare wood fail most. With those fixed: 6 stacks 8 of 8
(coal 19 to 22 minutes, iron 36 to 53), both orders that had failed four times too, no deaths. The scoring orders are missing.

Train the bot on large quantity orders: 10 to 20 stacks of one item. Start with stone and wood. What is learned with those two should
help afterwards with large quantities of items that are more difficult to gather, like iron.

Find an optimal pattern to search for items that can't be found nearby. The bot shouldn't get stuck and ask players for help if it can't
find wood around. For example: it moves 10 blocks forward in a random direction, preferably away from the player and the player's
structures, until it finds what it needs.

To work out by trying:

- The pattern of the search (`explore` in `src/bot/movement.js`; today 10 blocks, five times, then it gives up): how far at a time, straight on or with
  turns, what it can see from where. In blocks walked until found, and in seconds.
- Stone: which shape to dig (tunnel, room, layers) for the most blocks per minute with the fewest steps, and never under itself.
- Wood: which tree next, how to stay in the forest, saplings are not needed.
- Tools for the whole job, made at one time; space in the inventory; what it does with what it does not need (it throws nothing away by
  itself); drops vanish after 5 minutes.
- Handing over 10 to 20 stacks: the player has 36 slots, too. What does not fit is told, not thrown at them again and again.
- An interruption (creeper, night, hunger, death) does not make it start over.

Order of the steps: 2 stacks, 5, 10, 20, then the same with iron and coal (1, 3, 6 stacks).

**Success:** 10 to 20 stacks of stone and of wood in 95 % of the scoring orders, three times in a row, without a request for help, no build
broken, no deaths. Blocks per minute: at least as many as in small orders. With no tree within 100 blocks it still finds wood in 95 %.

### 17. Other minerals

Status: open (2026-12-29).

Known (2026-12-30), training, nothing of it within 34 blocks, a stone pickaxe or no tool, no deaths: diamonds 7 of 7, gold 4 of 4, lapis 4 of 4 (2 to 8
minutes). Redstone 0 of 7: its ore counted as built by players; fixed, then 9 of 9. Emeralds 5 of 5 close to mountains, 0 of 12 with mountains
250 to 500 blocks away: it now searches far and toward high land, not measured yet. The scoring orders are missing. Kinds: `minerals`, `emeralds`.

Train the bot to gather the other minerals: diamonds, gold, emeralds, redstone, lapis lazuli. It searches through the caves and
underground for them by itself.

Builds on topic 12 (height of each ore: `height` in `src/config/tuning.js`; emeralds are missing there, they are found only in mountains) and
on topic 16. To work out: when a cave is faster than a tunnel and when it is too dangerous, lava near the height of diamonds, ore across
a gap, the iron pickaxe for all but lapis (stone), light.

**Success:** a few of each ("bring me 3 diamonds"), nothing of it in sight and only stone tools or none, in 90 % of the scoring orders,
three times in a row; emeralds only where mountains are within 500 blocks. No deaths by lava, no help asked for.

### 18. @arm

Status: open (2026-12-29).

Built (2026-12-30), cases in `tests/test.js`; not measured on the training server yet. Kinds: `arm`, `coal7s`.

Create a command for the bot: `@arm`. When a player types it, the bot crafts itself iron armor, iron instruments and a shield.

When asked for a complex task that requires searching through the mines and has over 6 stacks of resources to mine, the bot does the same as
`@arm` before going any further.

How it fits: written like `@cancel`, and also understood as "@claude arm yourself". It has an ID, a check (all of it is worn or carried) and
goes into the queue like every order. Four pieces of armor (24 iron), a shield (1), pickaxe (3), axe (3), shovel (1), sword (2), hoe (2, last): about 36 iron
with fuel. What it already has is not made again. The shield is in the off hand. The message at the start is "OK", nothing more. Needs
topic 12, 15 and 16.

**Success:** `@arm` with an empty inventory and with half of the things: complete in 95 % of the scoring orders, three times in a row, no
deaths, no questions. Before a mining order of more than 6 stacks it happens by itself, before a smaller one it does not.

### 19. Fighting many mobs

Status: open (2026-12-29).

Train the bot to fight a large quantity of mobs: it goes back if its health falls under a dangerous minimum, heals itself by eating if
needed, and so on. Train it to use the shield, which is a very powerful tool in fighting.

To work out by trying: the health at which it goes back and at which it returns, where it goes back to (a place with one way in, a block
in the doorway, a pillar, the player only when no mob follows it to them), the shield up between two hits and against arrows, which mob
first, the back to a wall, what it eats when. Creepers stay as in topic 8: it runs from them, also in a crowd. Players are never
attacked and never hit by its sweep; it never leads mobs to them.

Situations: 3, 5, 10 and more zombies, skeletons, spiders, mixed; by night in the open, in a cave, beside water; with nothing, with
stone tools, with everything of topic 18; alone and next to a player.

**Success:** with the equipment of topic 18 it survives 10 mixed mobs in 95 % of the scoring runs, three times in a row, and then goes on with
its order; with stone tools and no armor it survives 5. No player hurt.

### 20. Feeding itself

Status: open (2026-12-29).

The bot learns to feed itself if there is any type of food nearby, before it asks the players for food, when it is 200 blocks or more away
from every player and every building of a player. It kills animals, cooks them and prepares food for itself: not only one cow if there
are many, but all of them, and it keeps the food for the future.

This is limited strictly to places at least 200 blocks away from the player's house, and the bot never touches animals that players have
adopted.

How it fits: closer than 200 blocks it asks as today; food it carries, or that a player drops for it, it eats everywhere. Adopted means:
tamed, with a name, on a lead, saddled, in a pen, or in a boat or minecart. When in doubt, it is adopted. No baby animals (topic 9).
Houses and bases of players come from its memory (`bases`, `zones`, blocks players placed); one that it sees for the first time counts at once.
It keeps its own food apart from what an order gathers for a player. Before a long job it takes food with it.

**Success:** hungry, 200 blocks or more away, with animals around: it eats and has cooked food for later in 95 % of the scoring orders,
three times in a row, without a question. Closer than 200 blocks, and for adopted animals: not one animal killed in 100 % of the runs.
