// Donor: cordis-accounts@8072e55 (origin/main) packages/core/src/index.ts.
// Changed: the specs of the donor's core import this file where they imported `../src/index.ts`; it re-exports `../src/core/<name>.ts` and the test fixtures, and leaves out the donor's contracts version and the byte store (`bytestore.ts` is the service's and the tool's; it stays with the donor).
// @cordis-accounts/core: the pure accounts-tree/0 core. Every path is an explicit argument;
// nothing here reads HOME or DSH_HOME, opens a socket or evaluates profile content.
export type { Issue, Rule } from '../src/core/issues.ts';
export { RULES, safePath } from '../src/core/issues.ts';
export type { Tree, TreeResult } from '../src/core/tree.ts';
export {
  MANIFEST_FILE,
  MAX_FILE_BYTES,
  MAX_TREE_BYTES,
  encodeBase64,
  filesToBase64,
  readTreeDir,
  sha256Hex,
  treeFromSnapshot,
  writeTreeDir,
} from '../src/core/tree.ts';
export type { ValidateOptions, ValidateResult } from '../src/core/validate.ts';
export { checkTree, validateTree } from '../src/core/validate.ts';
export type { LintResult } from '../src/core/lint.ts';
export { lintTree, lintText, looksSecret } from '../src/core/lint.ts';
export type { TreeDiff } from '../src/core/diff.ts';
export { diffTrees } from '../src/core/diff.ts';
export type { CreateSnapshotOptions, CreateSnapshotResult } from '../src/core/snapshot.ts';
export { buildManifest, createSnapshot } from '../src/core/snapshot.ts';
export type { Emitter, EventSink, RestoreEventInput } from '../src/core/events.ts';
export { createEmitter } from '../src/core/events.ts';
export type {
  ApplyOptions,
  ApplyReceipt,
  ApplyResult,
  GenerationMeta,
  GenerationState,
  HookContext,
  InjectionPoint,
  RecoverResult,
  RestoreOptions,
  RestoreResult,
  SnapshotLike,
  StageOptions,
  StageResult,
} from '../src/core/generations.ts';
export {
  GENERATION_SCHEMA,
  INJECTION_POINTS,
  SimulatedCrash,
  activeTreeDir,
  applyGeneration,
  generationDir,
  readGenerationState,
  readPointer,
  recover,
  restorePrevious,
  stage,
} from '../src/core/generations.ts';
export type { DepSection, LockImporter } from '../src/core/lock.ts';
export { readLockImporter } from '../src/core/lock.ts';
export type { FixtureKind, FixtureOptions, NegativeFixture } from './core-fixtures.ts';
export {
  FIXTURE_DSH,
  FIXTURE_KINDS,
  GREETING_PLUGIN,
  NEGATIVE_FIXTURES,
  cleanFiles,
  fixtureSnapshot,
  fixtureTree,
  makeCanary,
  writeFixtureDir,
} from './core-fixtures.ts';
