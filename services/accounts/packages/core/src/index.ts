// @cordis-accounts/core: the pure accounts-tree/0 core. Every path is an explicit argument;
// nothing here reads HOME or DSH_HOME, opens a socket or evaluates profile content.
import { CONTRACTS_VERSION } from '@cordis-accounts/contracts';

export const contractsVersion: string = CONTRACTS_VERSION;

export type { Issue, Rule } from './issues.ts';
export { RULES, safePath } from './issues.ts';
export type { Tree, TreeResult } from './tree.ts';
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
} from './tree.ts';
export type { ValidateOptions, ValidateResult } from './validate.ts';
export { checkTree, validateTree } from './validate.ts';
export type { LintResult } from './lint.ts';
export { lintTree, lintText, looksSecret } from './lint.ts';
export type { TreeDiff } from './diff.ts';
export { diffTrees } from './diff.ts';
export type { CreateSnapshotOptions, CreateSnapshotResult } from './snapshot.ts';
export { buildManifest, createSnapshot } from './snapshot.ts';
export type { Emitter, EventSink, RestoreEventInput } from './events.ts';
export { createEmitter } from './events.ts';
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
} from './generations.ts';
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
} from './generations.ts';
export type { ByteStore, PutOptions, PutResult, StoredObject } from './bytestore.ts';
export { FsByteStore, MemoryByteStore } from './bytestore.ts';
export type { DepSection, LockImporter } from './lock.ts';
export { readLockImporter } from './lock.ts';
export type { FixtureKind, FixtureOptions, NegativeFixture } from './fixtures.ts';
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
} from './fixtures.ts';
