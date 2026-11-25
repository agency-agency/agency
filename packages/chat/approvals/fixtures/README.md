# Fixtures

The three JSONL files are Ovis's own test fixtures, copied byte for byte from `devswha/ovis` at `741a7f1d`
(`server/fixtures/`, MIT, Copyright (c) 2026 devswha; the licence is `third_party/ovis/LICENSE`). Ovis recorded them
from Claude Code 2.1.330 (Haiku, an isolated config). They hold no transcript text of ours.

| File | What it holds | sha256 |
|---|---|---|
| `claude-hook-events-2.1.330.jsonl` | the PermissionRequest events of Write (3), Edit, WebFetch and an MCP tool, and one Stop | `5f5e8892…5651ef` |
| `claude-permission-mode-hooks-2.1.330.jsonl` | UserPromptSubmit and Stop under the modes auto, default and acceptEdits | `e59113c7…7a2e3e` |
| `claude-result-hooks-2.1.330.jsonl` | SessionStart, UserPromptExpansion (`/hello`), PreCompact, PostCompact (`/compact`), SessionEnd and SessionStart from `clear` | `83631786…0ccd55` |
