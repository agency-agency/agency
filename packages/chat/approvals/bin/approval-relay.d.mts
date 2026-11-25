// Types for approval-relay.mjs, the hook relay and the one copy of the approval wire (src/hub.ts imports it).
export const LINE_MAX: number
export const SEAL_LABEL: string
export type Side = 'request' | 'answer'
export function keyDigest(key: string): string
export function newNonce(): string
export function isNonce(value: unknown): value is string
export function seal(key: string, side: Side, nonce: string, text: string): string
export function unseal(key: string, side: Side, nonce: string, sealed: unknown): string | null
export function lineObject(line: string): Record<string, unknown> | null
export function relayOptions(argv: readonly string[]): { socket: string; launchFile: string } | null
export function preloaded(execArgv: readonly string[], nodeOptions?: string): boolean
export function relay(address: string, key: string, event: string): Promise<string | null>
export function runApprovalRelay(): Promise<void>
