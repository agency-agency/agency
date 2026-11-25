// Derived from devswha/ovis@741a7f1d (MIT), shared/notify-policy.ts
// Port (C4): kept shouldNotifyStatus, the alert preferences (input, done, permission, error) and their checks over
// chat's ShownStatus; the Web Push titles, tags, bodies, per-PC and muted-pane lists are dropped (no Web Push here).
//
// Which status changes are worth an alert, and which alerts a person wants.
import type { WorkerCard } from '@factory-floor/chat-model/api'

type ShownStatus = WorkerCard['status']

/** True only on a change into blocked or done from a state already known: a first sighting never alerts. */
export function shouldNotifyStatus(previous: ShownStatus | undefined, next: ShownStatus): boolean {
  if (previous === undefined) return false
  if (previous === next) return false
  return next === 'blocked' || next === 'done'
}

/**
 * What a person wants to be alerted about. `input`: a worker waiting on them. `done`: a finished turn: never, only after
 * one that worked a while (`long`, the default: a quick answer is read where it was asked), or every one. `permission`:
 * a worker that said it waits for a permission (7501 `kind=permission`); absent, it follows `input`. A blocked worker
 * that does not say what it waits for is `input`. `error` is kept for the day chat shows error stops; absent is off.
 */
export type DoneAlerts = 'off' | 'long' | 'always'
export interface AlertPrefs {
  input: boolean
  done: DoneAlerts
  permission?: boolean
  error?: boolean
}
export const DEFAULT_ALERTS: AlertPrefs = { input: true, done: 'long' }

/** What an alert is about. */
export type AlertKind = 'input' | 'permission' | 'done' | 'error'

export function parseAlerts(value: unknown): AlertPrefs {
  const record = typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {}
  const done = record['done']
  return {
    input: typeof record['input'] === 'boolean' ? record['input'] : DEFAULT_ALERTS.input,
    done: done === 'off' || done === 'long' || done === 'always' ? done : DEFAULT_ALERTS.done,
    ...(typeof record['permission'] === 'boolean' ? { permission: record['permission'] } : {}),
    ...(typeof record['error'] === 'boolean' ? { error: record['error'] } : {}),
  }
}

/** What a blocked worker waits for, by what its program reported (7501 `kind`). */
export function blockedAlertKind(kind: string | null | undefined): 'input' | 'permission' {
  return kind === 'permission' ? 'permission' : 'input'
}

export function alertKindAllowed(prefs: AlertPrefs, kind: AlertKind): boolean {
  switch (kind) {
    case 'input':
      return prefs.input
    case 'permission':
      return prefs.permission ?? prefs.input
    case 'done':
      return prefs.done !== 'off'
    case 'error':
      return prefs.error === true
  }
}

export function alertsAllow(prefs: AlertPrefs, status: ShownStatus, kind?: string | null): boolean {
  if (status === 'blocked') return alertKindAllowed(prefs, blockedAlertKind(kind))
  if (status === 'done') return prefs.done !== 'off'
  return false
}
