# reader-codex fixtures

Both files are taken verbatim from Ovis (`devswha/ovis@741a7f1d`, MIT,
`server/fixtures/`). See `LINEAGE.md` and `third_party/ovis/NOTICE.md`.

| File | What it is |
|---|---|
| `codex-rollout-headers.json` | sanitized `session_meta` headers, each with Ovis's interactive verdict; `{{CWD}}` is replaced by a temp folder |
| `codex-usage-limit-0.167.0-rollout.jsonl` | a codex-cli 0.167.0 rollout whose turn ended at the usage limit |

Every other rollout the specs use is synthetic and built inside the spec files.
The specs never read `~/.codex`: the binding specs create a temp `CODEX_HOME`.
