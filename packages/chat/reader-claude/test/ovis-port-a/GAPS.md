# Gaps found by the Ovis Claude rule specs A (Y14), for the reader-claude owner (C2) and chat-model (C1)

Each item is an `it.fails` case in this directory, named after its Ovis case.

1. **A completed answer that a hook resumes is not its own turn** (`claude-turn-boundaries.spec.ts`, "keeps a completed
   answer separate when <Stop hook feedback | hook additional context | task notification> resumes tool work").
   Claude ends a reply with `stop_reason: end_turn`; then an `isMeta` row (Stop hook feedback, hook context or a task
   notification) makes it work on. The decoder keeps one journal turn, so the projection makes one assistant card:
   the finished answer "The library has three books. Two are available." stays `commentary` and is drawn inside the
   work block, and the card's `end_ts` is the last reply's. Ovis closes the turn at the end_turn reply and opens a new
   assistant turn for the resumed work. Fix in the decoder (turn/end completed, then a turn/start with a hook or
   notification origin) or in the projection (an end_turn message with no tool use followed by more steps).
2. **Replies separated by a background notification merge** (`claude-turn-boundaries.spec.ts`, "keeps replies and their
   times separate across background notifications"). The same cause: an `isMeta` "Background command ... failed"
   row leads into a new reply, which joins the previous card; "Two books are available." becomes commentary and the
   12:02 end time is lost.
3. **The API error text is shown as "Error: API Error: ..."** (`claude-api-error.spec.ts`, "shows the API error Claude
   Code recorded as a failed request, not as its answer"). The decoder puts the recorded text in
   `assistant/attempt.detail`; chat-model's projection prefixes `Error: `, and Claude's own text already starts with
   `API Error:`. Cosmetic; drop the prefix when the detail already names an error.
4. **No plan file.** Ovis shows the plan Claude wrote to `<config>/plans/<slug>.md` (claude-plan.test.ts, five cases,
   NOT-PORTED). reader-claude reads no plan file, so plan mode's plan is not on the page. A read-only addition to
   binding.ts if wanted (refuse any slug that leaves `plans/`).
