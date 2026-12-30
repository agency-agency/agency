// Stand-in for deepseek-ai/deepseek-harness@841f76d3 packages/fs/fs/src/index.ts and src/types.ts, the filesystem
// Service Definition the skill-filesystem spec's TestFileSystem extends: the abstract `FileSystem` class with the
// members the fixture overrides, `FsError` and the types the spec names, as dsh wrote them. The sandbox-policy
// parameter of the mutating methods, the patch hunk type, the `fs/*-intent` events, `sandboxMode`,
// `processPathFromHostPath` and `writeBytes` are dropped: dsh-fs imports dsh-llm and the sandbox packages, which
// agency does not carry, and the spec reads none of them. See VENDORED.md P70.
import { Context, Service } from '@deepseek-ai/cordis'
import type { Branded } from '@agency-agency/brand'
import { HarnessError } from '@agency-agency/error'

declare module '@deepseek-ai/cordis' {
  interface Context {
    fs: FileSystem
  }
}

/** Opaque key for stale guards and target lookup. */
export type FsTargetKey = Branded<'FsTargetKey'>

/** Opaque file-version token. */
export type FsVersion = Branded<'FsVersion'>

/** A path resolved by a backend into a stable identity. */
export interface FsTarget {
  /** Opaque key for stale guards and target lookup. */
  targetKey: FsTargetKey
  /** Path for model/UI-facing output. */
  displayPath: string
}

/** Metadata about a target — what {@link FileSystem.stat} returns. */
export interface FsInfo {
  /** Opaque freshness token of the target right now. */
  version: FsVersion
  /** Whether the target is a regular file, a directory, or something else. */
  type: 'file' | 'directory' | 'other'
  /** Byte size of a regular file, when the backend can report it. */
  size?: number
}

/** Metadata about a path without following the final path component when it is a symbolic link. */
export interface FsPathInfo {
  /** Opaque freshness token of the path entry right now. */
  version: FsVersion
  /** Whether the path entry is a regular file, directory, symlink, or other. */
  type: 'file' | 'directory' | 'symlink' | 'other'
  /** Byte size of the path entry, when the backend can report it. */
  size?: number
}

/** One direct child returned by {@link FileSystem.listDir}. */
export interface FsDirEntry {
  /** Basename of the child inside the listed directory. */
  name: string
  /** Whether the child is a regular file, a directory, or something else. */
  type: 'file' | 'directory' | 'other'
  /** Resolved child target for follow-up operations. */
  target: FsTarget
  /** Opaque freshness token when the backend can report metadata cheaply. */
  version?: FsVersion
  /** Byte size of a regular file, when the backend can report it. */
  size?: number
}

export type FsWriteIntent =
  | { kind: 'createIfAbsent' }
  | { kind: 'replaceIfVersion'; version: FsVersion }

/** Outcome of a full-file write. */
export interface FsWriteOutcome {
  /** Whether the write created a new file or replaced an existing one. */
  operation: 'create' | 'update'
  /** Opaque version of the file after the write. */
  version: FsVersion
  /** The file's content BEFORE the write, or `null` when the file did not exist. */
  before: string | null
  /** The file's content AFTER the write. */
  after: string
}

/** A literal-replacement edit request. */
export interface FsEditRequest {
  /** Literal non-empty text to replace. */
  oldString: string
  /** Literal replacement text. An empty string deletes the matched text. */
  newString: string
  /** Replace every match instead of requiring exactly one. */
  replaceAll: boolean
}

/** Outcome of a literal edit. */
export interface FsEditOutcome {
  /** Opaque version of the file after the edit. */
  version: FsVersion
  /** The file's content BEFORE the edit. */
  before: string
  /** The file's content AFTER the edit. */
  after: string
}

/** Outcome of a guarded delete. */
export interface FsDeleteOutcome {
  /** LF-normalized removed content, or null for an unavailable, binary, or over-limit basis. */
  before: string | null
}

/** Serializable failure after a move has published its destination but retained its source. */
export interface FsMoveSourceFailure {
  /** Filesystem failure code for source removal. */
  code: FsErrorCode
  /** Diagnostic identifying the source and the failed removal. */
  message: string
}

/** Published destination and removal status. */
export type FsMoveOutcome =
  | { sourceBefore: string | null; destination: FsWriteOutcome; sourceDeleted: true }
  | { sourceBefore: string | null; destination: FsWriteOutcome; sourceDeleted: false; sourceFailure: FsMoveSourceFailure }

/** Stable filesystem failure codes shared by providers, consumers, and wire validators. */
export const FS_ERROR_CODES = [
  'FS_NOT_FOUND',
  'FS_NOT_DIRECTORY',
  'FS_NOT_TEXT',
  'FS_NOT_REGULAR_FILE',
  'FS_TOO_LARGE',
  'FS_PERMISSION_DENIED',
  'FS_SANDBOX_DENIED',
  'FS_IO_ERROR',
  'FS_STALE_VERSION',
  'FS_NOT_OBSERVED',
  'FS_AMBIGUOUS_EDIT',
  'FS_EDIT_NOT_FOUND',
  'FS_ABORTED',
  'FS_PATCH_MISMATCH',
  'FS_SAME_TARGET',
  'FS_ALREADY_EXISTS',
] as const

/** One machine-routable filesystem failure code from FS_ERROR_CODES. */
export type FsErrorCode = typeof FS_ERROR_CODES[number]

/** Typed filesystem error. */
export class FsError extends HarnessError {
  override readonly code: FsErrorCode

  constructor(message: string, code: FsErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'FsError'
    this.code = code
  }
}

/** Abstract filesystem provider. */
export abstract class FileSystem extends Service {
  constructor(ctx: Context) {
    super(ctx, 'fs')
  }

  watch(target: FsTarget, changed: (error?: Error) => void, signal: AbortSignal): Promise<() => Promise<void>> {
    void target
    void changed
    signal.throwIfAborted()
    return Promise.reject(new FsError('Filesystem watching is not supported by this provider.', 'FS_IO_ERROR'))
  }

  abstract resolve(path: string, opts?: { cwd?: string; signal?: AbortSignal }): Promise<FsTarget>
  abstract processPath(target: FsTarget): string
  abstract fileUrl(target: FsTarget): string
  abstract contains(parent: FsTarget, child: FsTarget): boolean
  abstract stat(target: FsTarget, signal?: AbortSignal): Promise<FsInfo | undefined>
  abstract lstat(path: string, opts?: { cwd?: string }, signal?: AbortSignal): Promise<FsPathInfo | undefined>
  abstract readText(target: FsTarget, signal?: AbortSignal): Promise<string>
  abstract streamText(target: FsTarget, signal?: AbortSignal): Promise<AsyncIterable<string>>
  abstract readBytes(target: FsTarget, signal: AbortSignal | undefined, maxBytes: number): Promise<Uint8Array>
  abstract readByteRange(target: FsTarget, range: { offset: number; length: number }, signal?: AbortSignal): Promise<Uint8Array>
  abstract listDir(target: FsTarget, signal?: AbortSignal): Promise<FsDirEntry[]>
  abstract writeText(target: FsTarget, content: string, expected?: FsWriteIntent, signal?: AbortSignal): Promise<FsWriteOutcome>
  abstract editText(target: FsTarget, edit: FsEditRequest, expected?: { version: FsVersion }, signal?: AbortSignal): Promise<FsEditOutcome>
  abstract patchText(target: FsTarget, hunks: readonly unknown[], expected?: { version: FsVersion }, signal?: AbortSignal): Promise<FsEditOutcome>
  abstract deleteFile(target: FsTarget, expected?: { version: FsVersion }, signal?: AbortSignal): Promise<FsDeleteOutcome>
  abstract moveFile(
    source: FsTarget,
    destination: FsTarget,
    options: {
      hunks?: readonly unknown[]
      expectedSource?: { version: FsVersion }
      expectedDestination?: FsWriteIntent
    },
    signal?: AbortSignal,
  ): Promise<FsMoveOutcome>
}

export default FileSystem
