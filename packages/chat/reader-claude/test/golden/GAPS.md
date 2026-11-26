# What the golden snapshots show (Y19), read by the YB2 foreman

Each `fixtures/golden/<name>.turns.json` was written by the first run of `golden.spec.ts` and then read case by case.
Seven of the eight read as a person would expect: tool cards paired with their results, a failed Bash marked
`error`, the compaction card, the page cleared at `/clear`, a queued prompt shown where it was absorbed, an
interrupted call followed by a `Stopped` notice, the Task card naming its subagent, the image kept by reference with
no base64 in the card. One shows a defect, and two are worth knowing:

1. **The failed request reads "Error: API Error: 529 Overloaded. ..."** (`api-error-then-retry`). Claude Code's own
   text already starts with `API Error:`; chat-model's projection prefixes `Error: `. The same defect as
   `test/ovis-port-a/GAPS.md` item 3 (Y14). The snapshot pins it as it is; fix the projection, then regenerate.
2. **`/clear` leaves no mark** (`clear`). The exchange before the clear is gone from the page and nothing says a clear
   happened. Ovis does the same; a "cleared" notice would tell a reader why the earlier turns are missing.
3. **The queued prompt splits the assistant's work** (`queued-while-working`). The absorbed prompt opens a user turn
   between the Bash call and the Edit, so one Claude turn shows as two assistant cards. It is where Claude Code took
   the prompt in, so the split is faithful.

No snapshot holds image bytes: `image-block` keeps the picture as `inline:<hash>`.
