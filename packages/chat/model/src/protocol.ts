// Derived from devswha/ovis@741a7f1d (MIT), shared/protocol.ts
// Changed: only the conversation card types are kept (ConversationTurn, SkillActivity, ConversationPart, PaneContext,
// ConversationMetadata, ConversationResponse); ConversationPart drops the OmO-only kinds task_result and goal_wait;
// ConversationResponse.source also takes a factory-floor reader's own name (HarnessReader.source, e.g. 'claude-jsonl'),
// and its union names reader-dsh's 'dsh-v4' and reader-opencode's 'opencode-rows' in place of Ovis's "dsh-transcript" and
// "opencode-transcript" (I1, I3: one name per reader).
// Everything else is Ovis's text. The `/api/pane/...` routes named in comments are Ovis's; the floor's are /chat/api.

/** One turn of a structured agent conversation (the chat lens source). */
export interface ConversationTurn {
  role: "user" | "assistant";
  ts: string | null;
  /** Last recorded assistant activity, never the next user's timestamp. */
  end_ts?: string;
  /**
   * The store row each text part was read from, in the parts' order (Hermes's message ids): a search
   * match is found by the row its words are in, wherever a page boundary split the turn.
   */
  text_rows?: number[];
  parts: ConversationPart[];
}

/** Evidence of skill activity, not a claim that the skill's workflow completed. */
export interface SkillActivity {
  name: string;
  evidence: "invocation" | "instructions";
  status: "requested" | "loaded" | "failed";
  path?: string;
}

export type ConversationPart =
  /** `failed`: a request the agent recorded as failed (pi-family `stopReason: "error"`); `text` is "Error: " and its error,
   *  or the error alone when it already names one before its first colon ("API Error: 529 …").
   *  A later part of the same turn is a later request; nothing records whether it was an automatic retry. */
  | { kind: "text"; text: string; phase?: "commentary" | "final_answer"; failed?: true }
  /** the agent's reasoning block; the client folds it and shows it only on request */
  | { kind: "thinking"; text: string }
  | { kind: "skill"; skill: SkillActivity }
  /** `error`: the call failed (the agent recorded it so, or its output says a command exited non-zero) */
  | {
    kind: "tool"; name: string; summary: string; input: string; output: string; error?: boolean;
    /** Hermes could not load a tool-call list whose arguments exceeded its page limit. */
    arguments_omitted?: true;
    /** File changes reported by ACP, separate from the call arguments and text output. */
    edits?: { path: string; before: string; after: string }[];
    skill?: SkillActivity;
    /** set when `output` was cut: an opaque ref for GET /api/pane/conversation/tool-output, and the whole output's length */
    output_ref?: string; output_size?: number;
    /** images the call returned (pi reads a picture into the result); same fetch as a user image */
    images?: { media_type: string; ref: string }[];
    /** the agent's own id for the call, when available (Claude `tool_use.id`, Codex `call_id`, gjc `toolCall.id`, OpenCode `id`) */
    call_id?: string;
    /**
     * What the transcript itself records of the call's outcome, never guessed from its output text.
     * Claude: `pending` until its tool_result, then `ok`, or `error` when the result is flagged so.
     * Codex: `pending` until its output record, then absent (it records no failure flag: done, outcome
     * unknown). OpenCode: `pending` while waiting or running, then `ok` or `error` as it records the call.
     * Absent for other agents and older servers.
     */
    state?: "pending" | "ok" | "error";
  }
  /** A native Claude/Codex user image, addressed by an opaque ref and fetched on demand: GET /api/pane/conversation/image?pane_id=…&ref=… */
  | { kind: "image"; media_type: string; ref: string }
  /** the summary a compaction left; the conversation before it is what it sums up. The token counts are present only
   *  where the record states them (pi-family `tokensBefore`/`tokensAfter`, OmO's `details.structuralYield.savedTokens`). */
  | { kind: "compact"; text: string; tokens_before?: number; tokens_after?: number; tokens_saved?: number }
  /** a message the agent's runtime put in the user's seat (gjc's background-job result): it starts a turn, nobody typed it.
   * `source`: the runtime's name for it (pi's customType, e.g. "async-result", "irc:incoming", "omo-model-profile:unavailable") */
  | { kind: "notice"; text: string; source?: string }
  /** a shell command the user ran without the model (Claude Code's `!` bash mode), and what it printed: no stdout or
   * stderr until the agent records them */
  | { kind: "shell"; command: string; stdout?: string; stderr?: string };

/** What a request filled of the model's context, in tokens; `window` is null when nothing says it. */
export type PaneContext = { used: number; window: number | null };

/** Latest model settings actually recorded by this agent. */
export interface ConversationMetadata {
  model: string | null;
  /** Recorded reasoning effort / thinking level; null means not reported. */
  reasoning_effort: string | null;
  /**
   * How much of the model's context the last request filled, in tokens; absent until a
   * response reports its usage. `window` is null when the transcript does not say it.
   */
  context?: PaneContext;
  /**
   * The provider the conversation runs at, as omp, omo, gjc and pi name it (`anthropic`,
   * `openai-codex`): set by a model change and by each answer, absent when none is named.
   */
  provider?: string;
  /**
   * Claude Code's permission mode (`default`, `acceptEdits`, `plan`, `auto`, `bypassPermissions`, `dontAsk`), as its
   * transcript last recorded it or, for a Claude Ovis started, its hooks last told: absent when neither said it.
   */
  permission_mode?: string;
}

/**
 * GET /api/pane/conversation: native conversation with settings, or scrollback fallback.
 * A refresh may echo history_id as a query parameter to identify the view it would retain on failure.
 */
export interface ConversationResponse {
  /** Grok/Agy latest native turn; display feedback only, never input-delivery authority. */
  activity?: "thinking" | "working" | "idle";
  /** Stable across appends; changes on transcript replacement or native context clear. */
  history_id?: string;
  /**
   * The PC's clock as it answered, which the turns' times are on (ISO time): the browser's clock runs
   * ahead of it by no more than the time the answer was in hand less this. Absent on a scrollback
   * fallback and from older bridges. A 200 and a 304 also carry it as the `x-server-time` header.
   */
  server_time?: string;
  source: "acp" | "dsh-v4" | "kiro-transcript" | "copilot-transcript" | "grok-transcript" | "agy-transcript" | "muse-transcript" | "letta-transcript" | "kimi-transcript" | "claude-transcript" | "omp-transcript" | "omo-transcript" | "gjc-transcript" | "pi-transcript" | "cmd-transcript" | "codex-transcript" | "devin-transcript" | "opencode-rows" | "hermes-transcript" | "scrollback"
    | (string & {});
  turns: ConversationTurn[];
  metadata?: ConversationMetadata;
  /**
   * `metadata` was read off the agent's own screen: a conversation not begun, a Codex that has
   * reported no session (whose scrollback answer carries `metadata` only so), or an Antigravity
   * conversation, whose ledger never records the model. No file records it and the pane's output
   * can change it, so the chat re-reads on terminal output.
   */
  screen?: true;
  /**
   * On a scrollback answer to a refresh that named the history shown (`history_id`): the reader lost
   * its proof of the conversation without seeing it end. Keep the turns shown, append nothing, and
   * read again on the pane's next activity rather than on a timer.
   */
  recovery?: "waiting";
  /**
   * On a scrollback answer for a Copilot pane on Linux: its one Copilot process was not started with
   * `--ui-server`, and Chat could not bind its session from the files and herdr's report; starting it
   * with the flag may help.
   */
  hint?: "copilot_ui_server";
  /**
   * On a scrollback answer: why the pane's conversation could not be read, where the reason is one the
   * chat can put in plain words. `not_found`: the agent has not recorded a conversation the reader can
   * tie to this pane (normal before its first message). `no_reader`: no reader for this pane's program
   * (a plain shell reads so too; the chat tells them apart by the pane's agent). `unreadable`: the file it
   * was read from is gone, or could not be read. `no_folder`: herdr gave the pane
   * no folder. `no_integration`: an agent whose session only herdr's integration for it reports (OpenCode, Grok),
   * and that integration is not installed on this PC. Absent for any other reason, and from older bridges.
   */
  unavailable?: "not_found" | "no_reader" | "unreadable" | "no_folder" | "no_integration";
  /**
   * Where the first turn sits in the transcript: pass it as `before` for the page
   * of turns before these (with `since`, never reaching back past that cursor), or
   * as `from` to keep polling from it. A `from` answer starts later than `from` when
   * the newest page has moved past it: the turns in between come from `before` +
   * `since`. null at the conversation's beginning; absent for scrollback and from
   * bridges without pages. A cursor the transcript no longer knows answers 409
   * `history_changed`.
   */
  cursor?: string | null;
  /**
   * Turns the transcript holds on paths a `/tree` walked away from, which no page of this
   * conversation can reach. pi moves its leaf pointer without writing an entry, so those turns
   * would otherwise leave the chat with no sign they were ever there. `summary` is pi's own account
   * of the abandoned path, kept when the user answered `/tree`'s "Summarize branch?" with one.
   * `branches` is how many separate paths were left behind — the places a live entry was given a
   * child that is not live — because the count alone reads the same for one abandoned path of four
   * turns and two of two, and the reader pluralizes on it. A session no `/tree` touched answers
   * zeroes — drawn as nothing — since zero and "unknown" are different answers. Absent for every
   * agent that keeps no entry tree.
   */
  abandoned?: { count: number; branches: number; summary: string | null };
  /**
   * The size in bytes of the transcript file the newest page was read from (Codex: its rollout), as
   * the read saw it; absent from an older page and from stores that are not one file (OpenCode,
   * Devin, Hermes, dsh), where the chat says the size is unknown.
   */
  transcript_bytes?: number;
}
