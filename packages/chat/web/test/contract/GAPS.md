# Gaps found by the /chat contract specs (Y28)

Each gap is one `it.fails` case. It passes while the gap is there and starts failing once the gap is fixed. When it
fails, turn it into a plain `it` and drop the row below.

1. **An uncertain send error can read as a refusal.** Case: `errors.spec.ts`, "an uncertain send error is a 5xx
   whatever its kind (never shown as refused)".
   - `errorStatus` (`src/errors.ts`) maps by `code`, hc `kind` or class name, and never reads `uncertain`.
   - So an error `{kind: 'conflict' | 'not_found' | 'bad_request' | 'unknown_worker', uncertain: true}` thrown by
     `ChatApi.send` answers 409, 404 or 400.
   - The page (`client/main.ts`) shows any 4xx answer to a send as *refused*: the text stays in the box and the person
     may send it again. Only a 5xx is shown as *uncertain, not retried*.
   - Measured: `conflict: expected 409 to be greater than or equal to 500`.
   - Today this is latent. hc-client sets `uncertain` only on line failures, whose kinds (`closed`, `timeout`,
     `aborted`, `no_core`) are not in the table, so they already answer 500. A passing case pins that.
   - Fix for the chat-web owner (C14): in `errorStatus`, or in the send branch of the handler, answer 5xx when the
     thrown value has `uncertain === true`, whatever its kind.

Everything else in `test/contract/` passes against `main` at `68bc159`:
- the guards, on every POST route;
- the route and method table;
- the error mapping;
- the SSE framing, ids, heartbeat and resync signal;
- the headers on the page and on every JSON answer;
- the asset route, against 20 spellings of a path traversal.
