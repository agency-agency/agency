# Gaps found by the Ovis card specs (Y13), for the chat-model owner (C1)

Each item is an `it.fails` case in this directory, named after its Ovis case.

1. **Fixed in X4: a late tool result after /clear is dropped, as Ovis drops it.** ~~A late tool result after /clear
   draws an orphan card~~ (`conversation-history.spec.ts`, "reset scanning crosses chunk boundaries, excludes pre-clear
   full outputs and pending tools"). `foldEvent` makes a stub tool part (summary "an earlier call") for a `tool/result`
   whose call it does not hold, which is right after a prepend gap. The calls a /clear drops are now remembered
   (`FoldState.cleared`, the envelope path; `ClaudeDecoderState.cleared`, the `replace` reader-claude emits), and their
   results draw nothing.
2. **/clear keeps model and effort** (`conversation-history.spec.ts`, "metadata clears old context and ignores hidden
   assistant usage"). Ovis resets the metadata to `{model: null, reasoning_effort: null}` on a reset; chat-model's
   `clear()` drops only `context`, and reader-claude restates its settings after a clear on purpose (C2: "the settings
   still hold after a clear"). The two packages agree with each other and disagree with Ovis; decide which is wanted
   and drop the `it.fails` or change `clear()`.
3. **Fixed in T7b.** ~~A Codex context that stops naming an effort keeps the old one~~ (`conversation-metadata.spec.ts`, "does not carry
   an old effort into a Codex context that no longer reports one"). reader-codex emits `String(p.effort)`, so a missing
   effort arrives as the string `'undefined'`, which `settingString` reads as no value: the earlier effort stays.
   Ovis shows null. Fix in either package (emit null, or let a setting of null or `'undefined'` clear the value).
4. **Fixed in T7b: a Claude request past 200k means the 1M window, kept after (Ovis `contextOf`).** ~~The Claude 1M
   context window is not inferred~~ (`conversation-metadata.spec.ts`, "... knows the 1M window once past 200k"). Known
   from C1's receipt; the ring has no window for Claude.
5. **Not a test, a note for C7:** Ovis #4089 found an NFS inode past 2^63 that one stat call gives unsigned and another
   signed. The Projector's history id is `historyBase` + generation, so if the service builds `'<dev>:<ino>'` from a
   `Number` stat in one place and a `bigint` stat in another, the same file gets two history ids and every cursor
   answers 409. Build the base from `fs.statSync(p, { bigint: true })` with `BigInt.asUintN(64, ino)` everywhere.
