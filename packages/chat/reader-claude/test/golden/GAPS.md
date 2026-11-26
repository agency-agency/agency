# What the golden snapshots show (Y19), read by the YB2 foreman

Each `fixtures/golden/<name>.turns.json` was written by the first run of `golden.spec.ts` and then read case by case.
All eight read as a person would expect (the eighth, `api-error-then-retry`, read "Error: API Error: 529 ..." until G5
dropped the doubled prefix on 26 Nov 2026): tool cards paired with their results, a failed Bash marked
`error`, the compaction card, the page cleared at `/clear`, a queued prompt shown where it was absorbed, an
interrupted call followed by a `Stopped` notice, the Task card naming its subagent, the image kept by reference with
no base64 in the card. Two are worth knowing:

1. **`/clear` leaves no mark** (`clear`). The exchange before the clear is gone from the page and nothing says a clear
   happened. Ovis does the same; a "cleared" notice would tell a reader why the earlier turns are missing.
2. **The queued prompt splits the assistant's work** (`queued-while-working`). The absorbed prompt opens a user turn
   between the Bash call and the Edit, so one Claude turn shows as two assistant cards. It is where Claude Code took
   the prompt in, so the split is faithful.

No snapshot holds image bytes: `image-block` keeps the picture as `inline:<hash>`.
