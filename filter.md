# Chat rules

The rules for chat messages, in words: what the bot accepts, refuses, answers by itself or asks to confirm. The code that
applies them is `src/filter/policies.js`; its own answers are in `src/filter/chat.js`. Change words and code together.

## Which messages count

- Only messages that **start** with the prefix (`@claude`, see the bot's profile), `!stop`, `@cancel`, `@arm`, and answers to a
  question the bot asked. Whispers count too.
- `owners` in the profile: only they give orders. Empty: every player can.

## What happens to a message

From top to bottom, the first match decides. Everything above "order" never wakes the agent.

| Decision | Examples | What the bot does |
|---|---|---|
| **Stop** | `!stop`, `@claude stop` | Stops, empties the queue, stays put until the next order. Any player can |
| **Ignore** | `@claude ok`, `@claude yes` when nothing was asked | Nothing |
| **Greeting** | `@claude hello` | "Hello {player} :3" |
| **Cancel** | `@cancel`, `@cancel 7`, `@claude cancel all` | Drops the order being worked on, order 7, or all |
| **Deny: harm** | `@claude kill Steve` | "Sorry, I can't harm players." |
| **Small talk** | `@claude how are you?` | A playful line, at most 5 words |
| **Deny: off-topic** | `@claude whats 1+1?` | "I don't know" to a question, else "Sorry, your message is out of context" |
| **Question** | `@claude how many logs do you have?` | Facts about itself: answered at once. The rest: the agent. Never disturbs an order |
| **Confirm: water** | `@claude catch a fish` | "I'm a really bad swimmer, are you sure you want to continue?" |
| **Confirm: big job** | building a house, bosses, long trips, valuable things, deleting saved data | "A little too complex for me, you sure?" |
| **Order** | `@claude bring me 3 wood`, `@arm` (iron armor, iron tools and a shield for itself) | Gets an ID and goes to the next step |

Only obvious cases are decided by code. The agent applies the same rules to the rest.

## Orders and the queue

- Every order gets an ID that only grows. Orders are done one at a time, in the order they came, whoever gave them.
- While one runs, the next ones are already planned. The bot says "your order is queued", once for every order that has to wait. An order that starts at once gets "OK".
- With 5 orders in the queue it asks: "queue is filled with 5 orders already, are you sure?" Yes adds it, no drops it.
- `follow` has no end: the next order ends it.

## Confirmations

- `yes` or `no`, with or without the prefix, only from the player who was asked. No answer in 20 seconds: cancelled.
- It also asks before it digs into something a player built ("That would break a player build. Continue?").
- One yes to swimming counts for the rest of that order.
- The bag is full: "My bag is full. May I drop some dirt or stone?". After a yes it drops one stack of earth, stone or seeds, never
  anything else. No: it stops there. It never throws anything away without asking.

## Tone

- Short and professional: "OK" when work starts, "Done" only after the check of the order passed. Nothing in between.
- Humour only in small talk and when something cannot be done, about the bot or about blocks, never about a player.
