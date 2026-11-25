/** Minimal session scope for a peer admitted by an authorization listener or caller. */
export interface PeerScope {
  readonly id: string
  /** Aborted once the Peer is disposed. */
  readonly signal: AbortSignal
}
