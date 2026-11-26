# Gaps found by the /chat contract specs (Y28)

Each gap is one `it.fails` case. It passes while the gap is there and starts failing once the gap is fixed. When it
fails, turn it into a plain `it` and drop the row below.

No open gap. Row 1 (an uncertain send error whose kind is a mapped 4xx word answered 4xx, which the page shows as
refused) was fixed in C14: `errorStatus` answers 500 for any error with `uncertain === true`, and the case in
`errors.spec.ts` is a plain `it`.

Everything else in `test/contract/` passes against `main` at `68bc159`:
- the guards, on every POST route;
- the route and method table;
- the error mapping;
- the SSE framing, ids, heartbeat and resync signal;
- the headers on the page and on every JSON answer;
- the asset route, against 20 spellings of a path traversal.
