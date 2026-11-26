# @factory-floor/chat-status

Status, turn, seen and alert policy for chat workers, derived **only** from OSC 7501 over hc events (plan P3, C4).
Pure TypeScript: no I/O, no timers of its own (the alert scheduler takes an injected clock). Feed it from any
`HcLike` (chat-model `hc-port.ts`): `hcLikeOf(connectHc())` from `@factory-floor/chat/hc-like`, or the floor's hc
service through C9's adapter.

## Use

```ts
import { AlertScheduler, feedAlerts, markSeen, StatusModel, toWorkerCard } from '@factory-floor/chat-status'

const model = new StatusModel()                       // or { labels: { 'floor.id': '1' } } with a filtered subscribe
const alerts = new AlertScheduler({ onAlert: (alert) => push(alert) })
hc.subscribe({
  snapshot: (terminals, seq) => feedAlerts(alerts, model, model.seed(terminals, seq), { seed: true }),
  event: (event) => feedAlerts(alerts, model, model.apply(event)),
})
model.cards()                                         // WorkerCard[] for the page
const write = markSeen(model.find('w1')!)             // { method: 'terminal.label', params } or null
if (write) await hc.call(write.method, write.params)  // hc's labels event then turns done into idle
```

## Rules (one spec each)

| Rule | Where |
|---|---|
| Status comes only from 7501: a program that never reported is `unknown`, whatever its title or foreground say | `worker.ts shownStatusOf`; `model.spec.ts` |
| `error` (and any unknown word) is `unknown`, never `done` | `words.ts knownStatus`; `attention.spec.ts`, `model.spec.ts` |
| `done` iff turn > `herdr.seen`; without the label, turn > the turn first seen (else the program's own word stands) | hc-client `shownStatusOfWord` via `words.ts`; both specs |
| The turn that rule reads is the last one that ended at rest: hc also counts a turn at `blocked`, and a rest straight after the answer (a deny's `idle`) ends none, so the card is idle, not done (C12). An explicit `done` there does end it (an allow the program never reported `working` after). This holds only while the model saw the prompt's `turn` event: on first sight of a blocked terminal, or a seed after a gap (`missed`, a new subscription) that holds both the prompt and the deny, the record's turn is taken as a rest and the card shows done | hc-client `core-model.ts` (`restTurn`); `model.spec.ts` |
| A working → idle/done report is held (shown `working`) until the `turn` event: a turn decides done | hc-client `core-model.ts` (`held`); `model.spec.ts` |
| Addresses with `/` (other machines) and events with `machine` are dropped | hc-client `core-model.ts`; `model.spec.ts` |
| `finished` is `closed`; reason `killed` is `exited: false` | hc-client `core-model.ts`, `model.ts`; `model.spec.ts` |
| `seed(terminals, seq)` replaces everything (seq restarts per core process; a `missed` is a reseed); events at or below the seq are dropped; events before the first seed wait for it | hc-client `core-model.ts`, `model.ts`; `model.spec.ts` |
| `markSeen` only raises `herdr.seen`, and never for a finished terminal | `worker.ts`; `worker.spec.ts` |
| An alert only on a change into blocked or done from a known state; blocked waits 10 s; done waits 60 s and only after a turn of 60 s or more (`always`: 10 s); any change calls it off; `inUse` holds it back | `notify-policy.ts`, `alert-scheduler.ts`; `alerts.spec.ts` |

Decisions recorded in C4's receipt:
- `ShownStatus` `closed` covers every finished terminal (the plan named `killed`); the `finished` change says whether
  the program exited by itself.
- `unseen` on a card is "the card shows done".
- A `done` word with no seen label at the turn first seen stays `done` (Ovis's rule; the plan's "iff" read as it).
- The 7501 `app` sticks until hc clears the status, because a later report may leave it out (measured in the sandbox
  smoke: the blocked report had no `app`).

## Files

| File | From |
|---|---|
| `src/words.ts` | chat's word set (no `waiting`) and the worker-index groups over hc-client's `attention.ts` and `agent-identity.ts` (Ovis `shared/attention.ts`) |
| `src/worker.ts` | the card mapping (`toWorkerCard`, `markSeen`, `shownStatusOf`, `harnessOf`) over hc-client's `CoreTerminal` (`WorkerState`; `stateOf` is its `terminalOf`) and `status.ts` (Ovis `server/herdr-core/snapshot.ts`) |
| `src/model.ts` | `StatusModel`: chat's view of hc-client's `coreModel` (Ovis `server/herdr-core/core-model.ts`), see below |
| `src/notify-policy.ts` | Ovis `shared/notify-policy.ts` (port) |
| `src/alert-scheduler.ts` | Ovis `server/push.ts` (the timing only) |
| `src/feed.ts` | own: model changes into the scheduler |

`test/ovis-port/` holds the fan-out's ported Ovis status specs (Y12).

## One home for the Ovis rips (orchestrator resolution 14, X1)

`@factory-floor/hc-client` is the only home of Ovis's attention, agent-identity, snapshot status helpers and core
model. This package imports them and keeps only what chat adds: its word set, the card mapping, the notify policy, the
alert scheduler and `StatusModel`. `StatusModel` (`src/model.ts`) was the one remaining duplicate of hc-client's
`core-model.ts` until K2; it is now a view over `coreModel()`: the reducer (events before the first seed, seq, the
label filter, a working → idle/done report held until its turn event, the sticky 7501 `app`, kill vs exit) is
hc-client's, and `StatusModel` turns each seed and event into chat's change records by comparing the cards before and
after, tells events that came before the first seed one by one, and finds a worker by its name.
