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
| `accepted` | hc typed it (reply) | an agent-queue enqueue → `agent-queued`; evidence → `delivered`; `dismiss` |
| `agent-queued` | (C14) typed into a working agent, and the transcript shows it in the agent's own queue (Claude `queue-operation enqueue`) | its prompt → `delivered`; the agent's queue emptied into its input (`popAll`) → `accepted` (`reason: agent-queue-cleared`); `dismiss` |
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
- **Mode `steer`** sends at once with no `if`. Its items carry `mode: 'steer'` in the list.
- `force` is never passed. hc refuses a blocked program at typing time. A press while the worker is
  `blocked` is held.
- `interrupt(worker)` holds the queued items, then calls `terminal.interrupt { terminal }`.
- Nothing ever goes through `terminal.keys`.
- `prepareText` adds the closing space after a trailing `@mention`, and after a trailing `\` for claude
  and pi. Both rules come from Ovis `composer.ts`. The shown `text` and the evidence key have no space.

## The screen guard (FXB, defect B)

Claude draws a permission dialog before hc's OSC 7501 word says `blocked`, so hc's atomic `blocked` check at typing
time can miss it, and a steer's Enter then answers the dialog's default (Yes) (waves/S6.md, run 1). With the optional
`dialogOf(worker)` (the service passes the worker's reader's `screenDialog`, which only Claude's reader has):

- no typing within `settleMs` (`SETTLE_MS`, 700 ms) of the status turning `working`; the hold restarts if the status
  turns `working` again during it (at most five rounds);
- then one `terminal.read { terminal, lines: 0, caller }` (2 s), and `refused` with reason `blocked`, nothing typed,
  when the screen shows a dialog, or when the status moved to `blocked` (`finished` for `closed`) meanwhile. That is
  the receipt hc's own `blocked` refusal gives, so the page keeps the text and the item never reads `accepted`; what was
  queued behind it is held `after-refused`;
- the item is `sending` and in flight while it is looked at: nothing behind it goes first and `cancel` cannot take it;
- a throw inside the look (the detector, or a status, clock or terminal callback) is logged and never escapes: nobody
  awaits the look, and an unhandled rejection is fatal to the floor (`packages/boot/src/fail-loud.ts`). An item not yet
  sent goes on as after a failed read, sent without the look; one whose send step threw before hc was called is
  refused `queue_error`, nothing typed, and what was queued behind it is held `after-refused`.

Known gaps: it narrows the race, it does not close it. A dialog drawn between the read and hc's typing is still
answered. A read that fails or runs over lets the send go (hc's own check still holds). `claudeScreenDialog` knows the
`Do you want …?` question with the cursor on a choice under it (`❯ 1. Yes`), a picker's `❯ 1.` cursor with its
`Enter to select`/`Esc to cancel` hint, and fake-claude's `(y/n)` line. A question over a numbered list with no cursor
is an answer's, not a dialog (an answer that ends "Do you want me to…?" over `1. …`, with the box in bash mode or not
drawn). It was checked against one real 2.1.331 Bash permission dialog and one idle screen
(`test/fixtures/real-*-2.1.331.txt`); a dialog that draws no cursor, or a wording it does not know, is not seen. Every guarded send costs one screen read, and a steer right after `working`
waits up to 700 ms. Specs: `test/screen-guard.spec.ts` (fake screens; the real detector).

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

## Steer and the agent's queue (C14, `src/steer.ts`)

Claude does not take a prompt typed mid-step: it queues it and writes that down. The reader's journal shows, in order,
`inbox/op enqueue {textKey}`, then `inbox/op remove` (absorbed mid-turn) and the `queued_command` prompt
(`user/message` placement `queued`), or, when the turn ended first, the next turn's `user` record. `evidenceOf(event)`
maps these to the queue's evidence:

| Journal event | Evidence | Effect |
|---|---|---|
| `user/message` with a `textKey` | `user-message` (plus `correlation` for a harness that echoes the client id) | the oldest `agent-queued` item with that key, else the oldest `sending`/`accepted`/`uncertain` one → `delivered` |
| `inbox/op enqueue` with a `textKey` | `agent-queued` | the oldest typed, unproven item with that key → `agent-queued` |
| `inbox/op clear` (Claude `popAll`) | `agent-queue-cleared` | every `agent-queued` item → `accepted` |
| `remove`, `dequeue`, anything else | none | the prompt that follows is the evidence |

All of it is evidence sent after the item (1 s skew), so one enqueue and one prompt settle one send of a repeated text,
never two. Nothing here sends: `cancel` still takes back only `queued` and `held`, a held item still needs a new press,
and an uncertain send that shows up in the agent's queue becomes `agent-queued` without a second `terminal.send`.

Two fixes landed with C14:
- a status change that lets the head go (the worker left `working`) now tells `onChange` that it is `sending`;
- when hc never answers a send the transcript already proved (`agent-queued` or `delivered`), the guard frees the slot
  so the queue behind it goes on; the item keeps its state.

Specs: `test/text.spec.ts` (Ovis's composer cases), `test/queue.spec.ts`, `test/never-retry.spec.ts` (a seeded random
failure injection over 200 seeds), and `test/steer.spec.ts` (the agent-queue rules, reader-claude's
`golden/queued-while-working.jsonl` and `synthetic/queued.jsonl` decoded by the real reader, and an 8-seed fuzz with
agent-queue evidence).
