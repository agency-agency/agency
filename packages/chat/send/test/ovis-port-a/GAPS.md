# Gaps found by the Ovis send specs A (Y10)

No ported case fails against `@factory-floor/chat-send` at main 5c0331a: no `it.fails` was needed.

Observations for the package owner (not failures):

- hc waits behind a person's draft for up to 60 s since their last key. The queue's 75 s call timeout plus its 5 s guard
  covers one wait, but a person who keeps typing for longer than 75 s turns the send `uncertain` (hc may still paste it
  later). That is the intended rule (never retry), but the page should say why the item is uncertain.
- `typedLineRoute` exists for a future typed path only; nothing in the queue calls it. The ported Ovis rule (a line over
  200 characters goes as a prompt) is pinned only through the function.
