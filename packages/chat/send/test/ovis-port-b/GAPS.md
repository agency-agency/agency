# Gaps found by the Ovis send specs B (Y11)

No ported case fails against `@factory-floor/chat-send` at main 5c0331a: no `it.fails` was needed.

Observations for the package owner (not failures):

- A dialog only reaches the queue as `blocked` if the harness reports it over OSC 7501. Claude Code's rewind dialog and
  Codex's collapsed question queue were screen findings in Ovis; whether either reports `blocked` is unmeasured. If one
  does not, hc's `if: idle` is the only guard, and a send typed into an open dialog becomes `accepted`.
- Slash commands go as plain chat text. A `/plan` typed into Codex is `delivered` only if the Codex rollout records it as
  a user message with the same textKey; otherwise it stays `accepted`.
