# @cordis-accounts/core

Pure TypeScript core for `accounts-tree/0` profile trees: validation, leak lint, diff, capture,
staging, generation apply/restore/recover, `RestoreEvent` emission, and a byte store with
conditional put. No network, no sockets, no reads of `HOME` or `DSH_HOME`, no evaluation of
profile content. Every path is an explicit argument.

Profile shape (read from DSH `8bd0733`, `packages/boot/app-boot`): a profile is
`profiles/<name>/` holding `package.json` (plugin dependencies plus `dsh.profile.bundles`),
`pnpm-lock.yaml`, `cordis.patch.yml` (the profile's own patch layer) and `compatibility.json`
(exact-version exemptions). Those four files follow the account (`FOLLOWING_FILES` in contracts);
everything else stays local.

## Tree

A tree is `manifest.json` (a contracts `TreeManifest`) plus files at tree-relative paths
`profiles/<name>/<following file>`. In memory: `Tree = { manifest: unknown; files: Map<string, Uint8Array> }`.

```ts
readTreeDir(dir): Promise<TreeResult>            // refuses symlinks (path.symlink / path.symlink-escape)
treeFromSnapshot({manifest, files}): TreeResult  // files: path -> strict base64
filesToBase64(files): Record<string, string>
```

## Check (the service calls these on upload, the host before staging)

```ts
validateTree(tree, { expectedAccountId? }): { ok: true; manifest } | { ok: false; issues: Issue[] }
lintTree(tree): { ok: true; findings: [] } | { ok: false; findings: Issue[] }
checkTree(tree, { expectedAccountId? })          // validateTree, then lintTree
type Issue = { rule: string; path?: string }      // never a value, line or offset
```

Refusals (rule names): `format.future`, `manifest.missing|invalid`, `account.foreign`,
`path.absolute|dotdot|invalid|case-collision|symlink|symlink-escape|not-following`,
`inventory.unsorted|duplicate|missing-file|unlisted-file|sha256-mismatch|bytes-mismatch`,
`profile.undeclared|files-mismatch|missing-package-json`, `json.invalid`, `deps.link`, `deps.file`,
`lock.missing|unparseable|mismatch`, `files.base64`, `tree.too-large`, and lint rules
`leak.private-key|github-token|google-api-key|sk-key|aws-access-key|slack-token|jwt|npm-auth|credential-field`.

Paths in issues are the tree-relative path when it is plain and not secret-shaped; otherwise a
positional reference such as `inventory[3]`. The inventory is sorted by JavaScript string order
(`Array.prototype.sort`). The lockfile check reads only `importers['.']` specifiers from
`pnpm-lock.yaml` with a line reader; YAML tags such as `!!js/function` are bytes and never evaluated.

## Capture and diff

```ts
createSnapshot(treeDir, { accountId, createdByDeviceId, dsh: {commit, version}, parentId?, profiles?, now? })
  : Promise<{ ok: true; upload: ProfileSnapshotUpload; tree } | { ok: false; issues }>
diffTrees(from: Tree | null, to: Tree): { changed: string[]; plugins: { added; removed; changed } }  // `name@spec`
```

`createSnapshot` reads only `treeDir/profiles/<name>/<following file>` and validates + lints the result.

## Generations (the host plugin calls these)

Layout under an explicit `home`:

```
<home>/generations/<gen_…>/generation.json   { schema: 'accounts-generation/0', generationId, snapshotId, accountId, manifestSha256, stagedAt }
<home>/generations/<gen_…>/tree/             complete tree
<home>/active   -> generations/<gen_…>       symlink, replaced by one rename (atomic, same directory)
<home>/previous -> generations/<gen_…>       the generation active before; retained
<home>/journal.json                          durable intent while a transaction is open
```

```ts
stage(snapshot: { id: 'snap_…'; manifest; files }, stageRoot, { home?, expectedAccountId?, watchedPaths?, onEvent?, now? })
  : Promise<{ ok: true; generationId; stageDir; diff; events } | { ok: false; issues; events }>
applyGeneration(home, stageDir, { injectFailure?, injectRollbackFailure?, injectCrash?, install?, boot?, expectedAccountId?, onEvent?, now? })
  : Promise<{ ok; generationId; previousGenerationId; activeGenerationId; events; receipt }>
restorePrevious(home, { onEvent?, now? }): Promise<{ ok; generationId; previousGenerationId; activeGenerationId; events }>
recover(home, { onEvent?, now? }): Promise<{ activeGenerationId; previousGenerationId; action: 'none'|'rolled-forward'|'rolled-back'; found; events }>
readGenerationState(home), readPointer(home, 'active'|'previous'), activeTreeDir(home), generationDir(home, id)
```

- `stage` checks (validate + lint) before touching disk. A refused snapshot creates nothing.
  It writes `<stageRoot>/.<gen>.partial/` then renames it to `<stageRoot>/<gen>/`. `stageRoot` may
  not be inside `watchedPaths` (pass `$DSH_HOME/profiles`), `<home>/active` or `<home>/generations`.
  Events: `checking → staging → ready{diff}` or `failed{stage:'checking'|'staging'}`. With `home`,
  the diff is against the active generation.
- `applyGeneration` re-verifies the staged tree, writes the journal, moves the stage dir into
  `generations/` (rename; copy-then-rename across filesystems), runs `install(ctx)`, swaps
  `active` (the commit point), runs `boot(ctx)`, retargets `previous`, clears the journal and
  prunes everything except active and previous. Events: `committing → applied`. Any failure
  rolls back (pointer restored, staged dir handed back to `stageDir`) and emits
  `failed{stage, rule, rolledBack: true}`; `stage` is `install`/`boot` for hook or injected
  failures there, else `committing`. A rollback that fails emits the distinct
  `failed{rule: 'rollback.failed', rolledBack: false}` and leaves the journal for `recover`.
  Injection points: `before-move, after-move, before-install, after-install, before-swap,
  after-swap, before-boot, after-boot`. `injectCrash` throws `SimulatedCrash` with no rollback.
- `restorePrevious` swaps `active` to `previous` (and `previous` to the old active): `committing → restored`.
- `recover` reads the journal and pointers. If the swap was under way and `active` already names
  the new generation it rolls forward; otherwise it rolls back. It removes stray temporary
  pointers and reports the generation `active` really names.

Every event goes through `RestoreEvent.parse` from contracts before it is emitted.

## Byte store

```ts
interface ByteStore {
  get(key): Promise<{ bytes; etag } | null>;
  head(key): Promise<string | null>;
  put(key, bytes, { ifMatch?: string | null }): Promise<{ ok: true; etag } | { ok: false; conflict: true; currentEtag }>;
  delete(key, { ifMatch? }): Promise<boolean>;
  list(prefix?): Promise<string[]>;
}
new MemoryByteStore()
new FsByteStore(root, { lockWaitMs? })   // one file per key, atomic rename, mkdir lock per key
```

`ifMatch: null` means create-only; a string means it must equal the current etag; omitted means
unconditional. A conflict is the 412 equivalent. Etags change on every write. A lock left by a
killed process blocks that key until `lockWaitMs` and then throws; remove `<key>.lock` by hand.

## CLI

`node src/cli.ts <command>` (bin `accounts-core`). It prints JSON lines: events, then one result.
It exits 0 on success, 1 when refused or failed, and 2 on a usage error.

```
validate <tree-dir|snapshot.json> [--account acct_…]
lint <tree-dir|snapshot.json>
diff <from-tree|-> <to-tree>
stage <snapshot.json> --stage-root <dir> [--home <dir>] [--account acct_…]
apply --home <dir> --stage-dir <dir> [--inject <point>]
apply-fixture --home <dir> --stage-root <dir> [--fixture <kind>] [--account acct_…] [--greeting <text>] [--inject <point>]
restore-fixture --home <dir>
recover --home <dir>
state --home <dir>
```

Fixtures (`src/fixtures.ts`, synthetic): `clean`, `js-tag`, and the negative kinds in
`NEGATIVE_FIXTURES` (absolute-path, dotdot, case-collision, link-dep, file-dep, lock-mismatch,
future-format, foreign-account, unlisted-file, sha-mismatch, unsorted, not-following, canary).
The canary is generated at runtime and never committed.
