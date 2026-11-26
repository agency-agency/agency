# @factory-floor/chat-send

The chat's per-worker send queue over hc `terminal.send` (plan P3, C6). It is pure logic over
`Pick<HcLike, 'call'>`: it opens no socket, reads no file and starts no timer except through its options.
`ChatService` (C7) owns one `SendQueue` and feeds it evidence.

## The three rules (Ovis's send contracts, restated for hc)

1. **Never retry an uncertain send.** A send that may have reached the worker is never sent again. There
   is at most one `terminal.send` per `clientId`, whatever happens. A repeat of the same request gets the
   existing item back.
2. **Nothing typed is sent automatically after a disconnect, a block, a reattach or an interrupt.** Queued
   items become `held` and go back to the person. Only a new press of the same `clientId` sends a held
   item.
3. **An outcome changes only on evidence tied to that send.** A reply from hc records `accepted` and
   nothing more. `delivered` needs the worker's transcript to show the message. A status change or a
   timer proves nothing.

## States

| State | Meaning | Leaves by |
|---|---|---|
| `queued` | pressed; waiting for the worker's one send slot, or for a working turn to end (mode `auto`) | dispatch, hold, cancel |
| `held` | never sent; back with the person. `reason`: `blocked`, `disconnected`, `reconnect`, `interrupted`, `after-refused`, `after-uncertain` | a new press (`enqueue` with the same `clientId`), cancel, close |
| `sending` | its one `terminal.send` is in flight | hc's answer, or the guard (timeout + 5 s) |
| `accepted` | hc typed it (reply) | evidence → `delivered`; `dismiss` |
| `uncertain` | timeout, a lost connection after the write, or any unclear failure: **may have been sent, not retried** | evidence → `delivered`; a late hc answer; `dismiss` |
| `delivered` | the transcript shows it | final |
| `refused` | definitely not typed: an hc kind (`blocked`, `status_mismatch`, `not_found`, `finished`, `unavailable`, `name_taken`, `cancelled`, `machine_unknown`, `invalid_params`, `config`), an hc-client kind that never wrote the request (`no_core`, `live_core_refused`, `incompatible`, `bad_hello`, `closed`, `aborted`, each only with `uncertain: false`), `prompt_refused` (empty, over 20000 characters, control bytes), `finished` (the worker closed), `gone`, `invalid_client_id` | final; a retry is a new press with a new `clientId` |

## The call

```
terminal.send { terminal, text, caller: 'floor:chat', wait: false, if?: 'idle' }   timeoutMs 75000
```

- **Mode `auto`** sends `if: 'idle'`, and waits while `statusOf(worker)` is `working`.
  - hc refuses `if: 'idle'` on a program whose word is `done`. This was measured in `spikes/hc-sandbox.md`.
  - When the optional `wordOf(worker)` gives the raw root 7501 word, auto drops the `if` for `done`, and
    also for `null` (the program never reported).
- **Mode `steer`** sends at once with no `if`.
- `force` is never passed. hc refuses a blocked program at typing time. A press while the worker is
  `blocked` is held.
- `interrupt(worker)` holds the queued items, then calls `terminal.interrupt { terminal }`.
- Nothing ever goes through `terminal.keys`.
- `prepareText` adds the closing space after a trailing `@mention`, and after a trailing `\` for claude
  and pi. Both rules come from Ovis `composer.ts`. The shown `text` and the evidence key have no space.

## Wiring it (for C7)

```ts
const sends = new SendQueue({ hc, statusOf: (w) => model.card(w)?.status, harnessOf: (w) => binding(w)?.harness,
  terminalOf: (w) => addressOf(w), wordOf: (w) => terminal(w)?.status?.state ?? (terminal(w)?.reported ? undefined : null) })
sends.onChange((worker, pending) => emit(worker, { type: 'pending', pending }))
// ChatApi.send: const p = sends.enqueue(worker, req); return receiptOf(p)   (or await sends.settled(req.clientId))
// follower: on each user/message entry → sends.observe(worker, { kind: 'user-message', textKey: e.correlation.textKey, ts })
//           (correlation: e.correlation.rpcId only for a harness that echoes the client id)
// status:   update the model first, then sends.observe(worker, { kind: 'status', status })
// hc:       subscribe lost → sends.connection(false); the next snapshot → sends.connection(true)
//           a terminal's restarted or lost event → observe(worker, { kind: 'reconnect' }); removed → { kind: 'gone' }
```

The rules C7 has to follow:
- `statusOf` is read fresh at every press and before every dispatch, so update the status model before
  `observe(worker, {kind: 'status'})`.
- `textKey` must be chat-model's `textKey`, the one the readers use.
- Only a user message whose time is at least the send's own clock reading minus 1 s can settle the send.
  Duplicate texts settle in send order.

Specs: `test/text.spec.ts` (Ovis's composer cases), `test/queue.spec.ts`, and `test/never-retry.spec.ts`.
The last one is a seeded random failure injection over 200 seeds.
