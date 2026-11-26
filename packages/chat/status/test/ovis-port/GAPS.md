# Gaps found by the Ovis status specs (Y12)

No ported case fails against `@factory-floor/chat-status` at main 5c0331a: no `it.fails` was needed.

Findings for the package owner (behaviour differences, not failures):

1. **No failure alert.** Ovis told a person once when a Claude turn ended on an API error. chat-status shows a 7501
   `error` word as `unknown` and alerts nothing; `AlertPrefs.error` exists but nothing reads it. The failure is
   visible only in the transcript (reader-claude emits turn/end reason `error`). If the page should alert on it, the
   service has to join the reader's turn/end with the alert scheduler.
2. **Whether Claude Code reports `error` over 7501 at all is unmeasured.** If it reports `idle`/`done` after an API
   error, chat-status shows the failed turn as an unseen `done` and alerts a finish: exactly what Ovis's first
   claude-status-hub case guards against. Needs C12's real-Claude run.
3. **`waiting`.** Ovis's attention rules file Herdr v1's `waiting` with the working workers; chat-status reads it as
   `unknown` (filed idle). Correct for hc, which never reports `waiting`; noted because three ported rows changed.
4. Resolution 14 makes `packages/hc-client` the one home of the core model and attention helpers. These specs import
   chat-status; when X1 moves them, these files move with them.
