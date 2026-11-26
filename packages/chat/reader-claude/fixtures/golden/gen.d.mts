// Types for gen.mjs, the golden transcript generator (test/golden/golden.spec.ts imports it).
export const SCENARIOS: { readonly [name: string]: readonly Record<string, unknown>[] }
export function render(records: readonly unknown[]): string
export function goldenFiles(): { [file: string]: string }
