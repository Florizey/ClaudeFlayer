Train ClaudeFlayer: find where the bot fails or is slow on a real Minecraft server, and fix it in code. Follow
Development/rules.md. Work on your own until a stop condition is met; ask me only where this prompt says so.

GOAL
Raise the share of orders completed correctly, then lower the time per order. Correct = the player really received the
right item and amount (or the mob is dead, the block placed, the place reached), nothing protected was touched, no player
was hurt, and the bot did not die. The bot saying "Done" is not proof: check the world and the inventories.

SETUP (all of it in Development/training/, never pushed)
1. Save the current state first: a local branch `training` with one commit. Never push.
2. A separate test server on this Mac, on a port other than 8888, offline mode, bound to localhost. Never connect training
   bots to my real server or change its files. Ask me before installing Java or accepting the Minecraft EULA.
   Use a normal survival world with a fixed seed, not a flat one, and keep a clean copy to reset it from.
3. Let several bots run at once: each gets its own control port, cache folder and log. The normal single-bot start must
   keep working exactly as before.
4. Commanders are scripts, not AI: one simulated player per bot. It gives an order, behaves like a person (walks around,
   sometimes ignores dropped items, cancels, answers yes or no), checks the result, and writes one JSON line: order,
   seed, commands, result, seconds, deaths, error, position. Keep pairs far enough apart not to disturb each other.
   The script turns each order into the ctl.js command itself, so no tokens are spent while it runs.
5. Start with 2 bots. Go to 4, then 8, only while the server keeps 20 ticks per second and the Mac has memory to spare.

ORDERS
Random but repeatable (seeded), weighted towards what players really ask: bring wood, stone, ores, planks; hunt and bring
meat; come, follow, go to a place; give, collect, craft, chests; small builds and a house. Mix in hard cases: no tool,
nothing nearby, water, caves, hills, night with monsters, player far away or moving, full inventory, own builds nearby,
trees grown from saplings, cancel halfway.
Keep two fixed sets: 40 orders to improve on, and 20 others you never look into, only score.

LOOP
1. Baseline: run both sets 3 times. Record success rate, median and slowest time, deaths, rule violations.
2. Group the failures by cause. Pick the one that costs the most (how often x how bad). Read the logs of 2-3 examples
   and find the real cause before changing anything.
3. First add a case to dependencies/test.js that fails because of it. Then fix it: a value in settings.js if that is
   enough, otherwise the smallest change in commands.js or lib/. General fixes only, nothing made for one order or seed.
4. Run dependencies/check.js and dependencies/test.js. All must pass.
5. Run the same orders again, 3 times. Keep the change only if the result is better by more than the normal difference
   between runs, and nothing else got worse. Otherwise undo it. One change at a time; one local commit per kept change.
6. Once failures are rare, tune the numbers (ranges, waits, retries) automatically: the script tries values, the first
   set decides, the second set confirms.

NEVER
- Loosen protection of builds, player safety, confirmations or the chat filter to get a better score. Any violation
  counts as a failed run. If a rule itself seems wrong, write it down for me and leave it.
- Change tests or scoring to make a result look better, or hide a failure.
- Read whole logs: let scripts summarise, and look only at the failures you are working on.

STOP when one is true: 95% success on the second set in 3 runs in a row; 3 changes in a row bring no improvement; 10
rounds are done; or something needs my decision. Then stop the training bots and the test server you started.

REPORT
After each round, one line: cause, fix, success before → after, kept or undone.
At the end: a table with baseline and final numbers for both sets, what changed, what still fails and why, and questions
for me. Do not apply anything to the running bot or merge the branch until I say yes.

Start with a short plan and the setup, then show me the baseline before the first change.
