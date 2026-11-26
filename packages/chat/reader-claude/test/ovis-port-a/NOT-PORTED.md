# Ovis Claude rule cases not ported (Y14)

Donor: devswha/ovis @741a7f1d, `server/`. Each line names the donor file and case, then the reason.

## claude-context.test.ts

- the window half of "uses the matching Claude window in HTTP responses and invalidates a 304 without a transcript append" : the window comes from Ovis's statusline capture file (`statusline-context.ts`, `~/.herdr/statusline-context/`), which factory-floor does not install or read; the ETag/304 part is Ovis's HTTP route. Only the used tokens are ported.

## claude-plan.test.ts

All five cases test `claudePlanFile`, which reads `<config>/plans/<slug>.md` for a session. reader-claude has no plan-file reader (GAPS.md item 4), so none can be expressed with its exports:

- "reads the plan file the session's slug names, in the transcript's own config dir"
- "takes the last slug when the session's slug changed"
- "finds the slug behind the large lines that carry none"
- "is null without a slug, a plan file or any text in it"
- "never reads outside the plans folder"

## claude-turn-boundaries.test.ts

- (both cases ported, as `it.fails`)

## claude-api-error.test.ts

- (all five ported; the first as `it.fails` plus a passing companion that pins the failed text without its prefix)

## conversation-metadata.test.ts (the Claude cases; the rest went to Y13)

- "adds up a Claude request's input and cache, skipping subagents, and knows the 1M window once past 200k" : the projection's side is Y13's `it.fails`; subagent rows live in their own stream file here.
- "follows the mode each prompt was sent under and each switch it recorded" : needs Ovis's `claude-permission-mode-2.1.330.jsonl` recording, which is not among this package's fixtures; the rule is covered through `claudeSettings` in "leaves a subagent's mode ... out".
