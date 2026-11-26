# Gaps found by the reducer property tests (Y31)

The generator is mulberry32, seeded with 1 to 200 (`reducer.prop.spec.ts`). Each sequence has 40 steps and starts from
a model of the server. To rerun one seed, change the bounds in `forEachSeed`.

No open gaps. Row 1 (a `replace` left the view on the history it ended) was fixed by G5 on 26 Nov 2026 with fix (a):
the reducer marks the state `stale` on a `replace`, so the page refetches the new history's id and cursor.

Every property holds over the 200 sequences:
- the state equals the state built from the model, after every event;
- nothing is mutated (every state and event is deep-frozen);
- a duplicate or older rev returns the same object, and so does the same event applied twice;
- a rev gap marks the state stale until a resync, and so does a replace;
- nothing applies after `gone`;
- row keys are unique, one per turn, and stable for append, prepend and patch-last;
- paging back to the first turn rebuilds the history, with appends arriving in between;
- a local send shows once and the server's state wins.
