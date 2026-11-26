# Gaps found by the reducer property tests (Y31)

The generator is mulberry32, seeded with 1 to 200 (`reducer.prop.spec.ts`). Each sequence has 40 steps and starts from
a model of the server. To rerun one seed, change the bounds in `forEachSeed`.

1. **A `replace` leaves the view on the history it ended.** Case: "after a replace the view either asks for a
   refetch or no longer names the pre-replace history" (`it.fails`).
   - First failure: **seed 1, step 13**. Measured: `history_id h-1 after replace, server at h-2`.
   - The cause is in the protocol. `TurnChange {verb: 'replace', turns}` (`chat-model/src/api.ts`) carries no
     `history_id` and no `cursor`, and `applyChange` (`src/client/reducer.ts`) keeps `state.conversation` as it was.
   - The service sends `replace` when the history changes: on `open` and `missing`, on truncation and on rotation
     (`chat/service/src/service.ts` `#onFollow`, `follower.ts` header). The replace carries the newest page only.
   - What the person sees:
     - If the old cursor was a string, Load earlier sends a cursor the server no longer has. It gets 409 and the
       page refetches (`client/main.ts`). This works, at the cost of a full redraw.
     - If the old cursor was `null`, Load earlier stays hidden although older turns now exist. Example: the page
       opened before the transcript existed, then the file appeared and the service sent the newest page as a replace.
       The button stays hidden until the next reload, reconnect or rev gap.
   - Fix, one of:
     - (a) The reducer marks the state `stale` on a `replace`, so the page refetches. This is a change in
       `packages/chat/web/src` (C14's).
     - (b) The `replace` change carries `history_id` and `cursor`, and the reducer folds them in. This changes
       `chat-model` and the service (X1's).

Every other property holds over the 200 sequences:
- the state equals the state built from the model, after every event;
- nothing is mutated (every state and event is deep-frozen);
- a duplicate or older rev returns the same object, and so does the same event applied twice;
- a rev gap marks the state stale until a resync;
- nothing applies after `gone`;
- row keys are unique, one per turn, and stable for append, prepend and patch-last;
- paging back to the first turn rebuilds the history, with appends arriving in between;
- a local send shows once and the server's state wins.
