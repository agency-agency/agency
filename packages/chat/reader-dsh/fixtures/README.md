# reader-dsh fixtures

The three `.jsonl` files are recorded dsh session logs (format version 4), taken
verbatim from Ovis (`devswha/ovis@741a7f1d`, MIT, `server/fixtures/`). Ovis had
already replaced the paths and the system prompt. See `LINEAGE.md` and
`third_party/ovis/NOTICE.md`.

| File | Recorded with |
|---|---|
| `dsh-headless-0.2.1-rc.5.jsonl` | headless dsh 0.2.1-rc.5 |
| `dsh-tui-0.17.0-dsh-0.2.1-rc.5.jsonl` | dsh-tui 0.17.0 on dsh 0.2.1-rc.5 |
| `dsh-tui-0.19.0-dsh-0.2.2-rc.1-error.jsonl` | dsh-tui 0.19.0 on dsh 0.2.2-rc.1; the turn fails with a provider error |

Every other fixture the specs use is synthetic and built inside the spec files.
The specs never read `~/.dsh`: the store specs create a temp store.
