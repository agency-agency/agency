# Gaps found by the Ovis Codex rollout specs (Y16), for the reader-codex owner (C3) and chat-model (C1)

Each item names its `it.fails` case(s) in `codex-records.spec.ts`. Item 1 has no `it.fails` of its own.

1. **Codex's own `phase` is not read.** Codex marks each assistant message `commentary` or `final_answer`; the decoder
   ignores the field and marks the texts of the turn's last message the answer when the turn ends (`task_complete`).
   So a `final_answer` shows as work until the turn ends, and consecutive messages after the last tool ("Verifying",
   marked commentary, then "All fixed") are drawn together as the answer. Ovis keeps Codex's marks.
2. **No tool summaries for Codex calls** ("marks the failed call and sums a patch up by its files", "folds matched
   function/freeform tool output and commentary, keeping only the final answer outside", "shows only what was answered,
   and the questions asked as the tool's summary"). The summary is the tool's name: `exec_command` rather than its
   `cmd` ("git status"), `apply_patch` rather than the files it changes ("src/a.ts"), `request_user_input_async`
   rather than its questions ("Which dataset? · Any notes?").
3. **A finished Codex call is `state: 'ok'`** ("completed function_call_output omits state and retains call_id",
   "completed custom_tool_call_output omits state and retains call_id"). chat-model's own protocol says a Codex call
   is `pending` until its output and then has no state, since Codex records no failure flag; the projection sets
   `ok` because the decoder writes `isError: false`. A failed call still says `error: true` from codexCallFailed.
4. **An output with no call draws a stub card** ("pending without matching output retains call_id and pending state",
   and the orphan output in "folds matched ..."). chat-model makes an "an earlier call" tool for a result whose call
   it has not seen (its call may be on an earlier page); Ovis drops an output whose call is not in the rollout. Within
   one rollout read whole, the stub is noise.
5. **The assistant card starts at its first message, not at `task_started`** ("uses task timestamps rather than idle
   time before the next user prompt"). The end time is right (`task_complete`); the start is 6 s late in the case.
