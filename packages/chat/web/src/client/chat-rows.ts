// Derived from devswha/ovis@741a7f1d (MIT), src/lib/chatRows.ts
// Changed: chatTurnAnchor inlined from shared/conversation-search.ts; continuesHistory (gjc's rewritten sessions)
// dropped; protocol from chat-model. Slot keys: machineId is the floor ('local'), paneId the hc terminal address.
import type { ConversationTurn } from "@factory-floor/chat-model/protocol";

/**
 * From Ovis shared/conversation-search.ts `conversationTurnAnchor` (re-exported by chatScrollMemory.ts as
 * `chatTurnAnchor`), verbatim body: a turn's name by its role, start time and how its first part begins.
 */
export function chatTurnAnchor(turn: ConversationTurn): string {
  const first = turn.parts.find((part) => part.kind !== "image" || !part.ref.startsWith("codex-")) ?? turn.parts[0];
  const head = first === undefined ? "" : "text" in first ? first.text.slice(0, 80) : JSON.stringify(first).slice(0, 80);
  return `${turn.role}|${turn.ts ?? ""}|${first?.kind ?? ""}|${head}`;
}

export interface ChatRowScope {
  readonly machineId: string;
  readonly paneId: string;
  readonly historyId: string | null;
  readonly incarnation: number;
}

export interface ChatRowSlot {
  readonly key: string;
}

export interface ChatRowSlots {
  readonly scope: ChatRowScope;
  readonly rows: readonly ChatRowSlot[];
  readonly nextSlot: number;
}

function slotRows(scope: ChatRowScope, firstSlot: number, count: number): readonly ChatRowSlot[] {
  return Array.from({ length: count }, (_, offset) => ({
    key: JSON.stringify([scope.machineId, scope.paneId, scope.historyId, scope.incarnation, firstSlot + offset]),
  }));
}

export function createChatRowSlots(scope: ChatRowScope, count: number): ChatRowSlots {
  return { scope, rows: slotRows(scope, 0, count), nextSlot: count };
}

export function insertChatRowSlots(slots: ChatRowSlots, index: number, count: number): ChatRowSlots {
  const rows = slotRows(slots.scope, slots.nextSlot, count);
  return {
    scope: slots.scope,
    rows: [...slots.rows.slice(0, index), ...rows, ...slots.rows.slice(index)],
    nextSlot: slots.nextSlot + count,
  };
}

export function prependChatRowSlots(slots: ChatRowSlots, count: number): ChatRowSlots {
  return insertChatRowSlots(slots, 0, count);
}

export function appendChatRowSlots(slots: ChatRowSlots, count: number): ChatRowSlots {
  return insertChatRowSlots(slots, slots.rows.length, count);
}

/**
 * Where turns were written between turns already shown, by their index in `after`: a notice or a
 * subagent's result Claude Code records while a turn is at work goes before that turn
 * (server/claude-transcript.ts noticeAt), and the turns after it must keep their rows.
 */
export function insertedTurns(before: readonly string[], after: readonly string[]): number[] {
  const inserted: number[] = [];
  let shown = 0;
  for (let index = 0; index < after.length && shown < before.length; index++) {
    if (after[index] === before[shown]) shown++;
    else if (after.indexOf(before[shown]!, index + 1) !== -1) inserted.push(index);
    else shown++;
  }
  return inserted;
}

function rowAnchor(turn: ConversationTurn): string {
  return turn.role === "assistant" && turn.ts !== null ? `assistant|${turn.ts}` : chatTurnAnchor(turn);
}

export function growChatRowSlots(slots: ChatRowSlots, start: number, shown: readonly ConversationTurn[], moved: readonly ConversationTurn[], newest: readonly ConversationTurn[]): ChatRowSlots {
  const now = [...moved, ...newest];
  const count = start + now.length;
  let grown = slots;
  for (const at of insertedTurns(shown.map(rowAnchor), now.map(rowAnchor))) {
    if (grown.rows.length < count) grown = insertChatRowSlots(grown, start + at, 1);
  }
  return grown.rows.length < count ? appendChatRowSlots(grown, count - grown.rows.length) : grown;
}
