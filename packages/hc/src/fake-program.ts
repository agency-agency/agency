// The program inside a fake terminal, the handle a spec plays it through, and the one program the specs mostly want.

import type { HcEndReason, HcRunRequest, HcStatusWord, HcTerminal } from './port.ts'
import type { FakeHc } from './fake.ts'
import type { FakeStatusOptions } from './fake-types.ts'

/** The program inside a fake terminal. Both hooks run synchronously inside the call that triggers them. */
export interface FakeProgram {
  /** After `run` created the terminal (and its `created` event). */
  start?(terminal: FakeTerminal, request: HcRunRequest): void
  /** Text typed by `send`, or a template's first message. */
  input?(terminal: FakeTerminal, text: string): void
}

/** A handle on one fake terminal, for a spec to play the program inside it. */
export class FakeTerminal {
  readonly fake: FakeHc
  readonly address: string

  constructor(fake: FakeHc, address: string) {
    this.fake = fake
    this.address = address
  }

  /** A copy of the terminal record as hc would return it now. */
  get record(): HcTerminal {
    return this.fake.peek(this.address)
  }

  /** Write an OSC 7501 report. `clear` removes the addressed record (and its children), or every record. */
  status(state: HcStatusWord | 'clear', options: FakeStatusOptions = {}): this {
    this.fake.reportStatus(this.address, state, options)
    return this
  }

  /** Program output, readable with `read`. */
  print(text: string): this {
    this.fake.print(this.address, text)
    return this
  }

  /** The program exits by itself. */
  exit(code = 0): this {
    this.fake.end(this.address, 'exited', { exit_code: code, signal: null })
    return this
  }

  /** The program ends for any reason (`killed`, `holder_lost`, `server_stop`, ...). */
  end(reason: HcEndReason, facts: { exit_code?: number | null; signal?: number | null } = {}): this {
    this.fake.end(this.address, reason, facts)
    return this
  }

  /** A kept terminal lost its program: a `lost` event, and the terminal stays live. */
  lose(reason: HcEndReason = 'holder_lost'): this {
    this.fake.lose(this.address, reason)
    return this
  }
}

/** A program that reports like a well-behaved agent: idle at start; each input is a turn (working, then `reply`). */
export function reportingAgent(options: { app?: string; reply?: (terminal: FakeTerminal, text: string) => void } = {}): FakeProgram {
  const app = options.app ?? 'fake-agent'
  return {
    start(terminal) {
      terminal.status('idle', { app })
    },
    input(terminal, text) {
      terminal.status('working', { app })
      if (options.reply) options.reply(terminal, text)
      else terminal.status('done', { app })
    },
  }
}
