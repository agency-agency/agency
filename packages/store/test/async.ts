// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), tests/fixtures/async.ts
// Changed: only `deferred` kept, the one helper these specs use.
/** Async coordination helpers for tests. */

/** Create an externally resolvable promise. */
export function deferred<T = void>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}
