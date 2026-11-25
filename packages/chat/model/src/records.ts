// Derived from devswha/ovis@741a7f1d (MIT), server/transcript-records.ts
// Changed: only isContextClear, hcNotes and withHcNotes (and the `record` helper) are taken. isContextClear's Claude
// envelope test is also exported on its own as isClearEnvelope(text), so the journal projection (project.ts) can apply
// it to a command/run's text; isContextClear still takes Ovis's source names ("claude-transcript", ...).
import type { ConversationPart, ConversationTurn } from "./protocol.ts";

type Row = Record<string, unknown>;
const record = (value: unknown): Row => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Row : {};

/** Claude Code's whole `/clear` local-command envelope; quoting /clear in prose is not a reset. */
export function isClearEnvelope(text: string): boolean {
  return /^\s*<command-name>\s*\/clear\s*<\/command-name>(?:\s*<command-message>clear<\/command-message>)?(?:\s*<command-args>\s*<\/command-args>)?\s*$/.test(text);
}

/** Whether a raw transcript record is an explicit, complete context reset (Claude's /clear, pi's context_clear). */
export function isContextClear(value: unknown, source: string): boolean {
  const entry = record(value);
  if (source === "codex-transcript" || source === "scrollback") return false;
  if (source !== "claude-transcript") return entry.type === "custom" && entry.customType === "context_clear";
  const message = record(entry.message);
  if (entry.type !== "user" || entry.isMeta || entry.isCompactSummary || message.role !== "user" || typeof message.content !== "string") return false;
  // Require a whole local-command envelope; quoting /clear in prose is not a reset.
  return isClearEnvelope(message.content);
}

/**
 * A note herdr-core (hc) typed into the agent, as the whole prompt: a child terminal's report
 * (`<hc from="t7 review">…</hc>`, sourced `peer:t7 review`) or hc's own word on a child that cannot
 * report (`<hc>t3 exited (signal 1). Read: hc read t3</hc>`, sourced `hc`). Nobody typed it here.
 * hc types its own notes on several children at once as one paste, a line each, and a report on its own;
 * it types a body as it is, so a note may quote one (the tags inside pair up). A prompt of several notes
 * where one names a sender is none: a report can close its note and open another under any name.
 */
export function hcNotes(text: string): Extract<ConversationPart, { kind: "notice" }>[] | null {
  const notes: Extract<ConversationPart, { kind: "notice" }>[] = [];
  let depth = 0, open = 0, attributes = "", after = 0;
  for (const tag of text.matchAll(/<(\/?)hc(\s[^<>]*)?>/g)) {
    if (tag[1]) {
      if (--depth < 0) return null;
      if (depth > 0) continue;
      const body = text.slice(open, tag.index).trim();
      if (body === "") return null;
      const from = /(?:^|\s)from="([^"]*)"/.exec(attributes)?.[1]?.trim();
      notes.push({ kind: "notice", text: body, source: from ? `peer:${from}` : "hc" });
      after = tag.index + tag[0].length;
    } else {
      if (depth++ > 0) continue;
      if (text.slice(after, tag.index).trim() !== "") return null;
      attributes = tag[2] ?? "";
      open = tag.index + tag[0].length;
    }
  }
  if (depth !== 0 || notes.length === 0 || text.slice(after).trim() !== "") return null;
  return notes.length === 1 || notes.every((note) => note.source === "hc") ? notes : null;
}

/** Every agent's turns with each prompt that is only hc notes (hcNotes) as those notices, a turn each. */
export function withHcNotes(turns: ConversationTurn[]): ConversationTurn[] {
  return turns.flatMap((turn) => {
    const only = turn.role === "user" && turn.parts.length === 1 ? turn.parts[0] : undefined;
    const notes = only?.kind === "text" ? hcNotes(only.text) : null;
    return notes === null ? [turn] : notes.map((note) => ({ ...turn, parts: [note] }));
  });
}
