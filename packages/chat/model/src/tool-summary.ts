// Derived from devswha/ovis@741a7f1d (MIT), server/transcript-records.ts
// Changed: only toolSummary and the `record` and `label` helpers it uses are taken from transcript-records.ts.
// trimOutput and its whole-output tools come from server/tool-output.ts (same pin, its own LINEAGE.md row), with
// TOOL_OUTPUT_CHARS read from api.ts. Imports point at this package; the code is Ovis's.
import type { ConversationPart } from "./protocol.ts";
import { askedQuestions } from "./ask-questions.ts";
import { TOOL_OUTPUT_CHARS } from "./api.ts";

type Row = Record<string, unknown>;
const record = (value: unknown): Row => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Row : {};
const label = (value: unknown): string | null => typeof value === "string" && value.trim().length > 0 ? value.trim() : null;

/** One line saying what a tool call does, from its recorded arguments; the tool's name when nothing says more. */
export function toolSummary(name: string, input: Record<string, unknown>): string {
  // an OmO or omp `task` call: the summary it gave the person, one per task of a batch
  if (name === "task") {
    const items = Array.isArray(input["tasks"]) ? input["tasks"].map(record) : [input];
    const titles = items.map((item) => label(item["task_summary"]) ?? label(item["description"])).filter((title) => title !== null);
    if (titles.length > 0) return titles.join(" · ").slice(0, 120);
  }
  const asked = askedQuestions(name, input);
  if (asked !== null) return asked.map((question) => question.question).join(" · ").slice(0, 120);
  // what the agent itself said the call is for: OmO's eval `summary`, the `description` Claude
  // gives a Bash command or a subagent's prompt. Another tool's `description` is its own data.
  const said = typeof input["code"] === "string" ? label(input["summary"])
    : typeof input["command"] === "string" || typeof input["prompt"] === "string" ? label(input["description"]) : null;
  if (said !== null) return said.slice(0, 120);
  // pi names a file `path` where Claude names it `file_path`, and a notebook `notebook_path`.
  const first = input["command"] ?? input["file_path"] ?? input["notebook_path"] ?? input["path"] ?? input["pattern"] ?? input["description"] ?? input["url"];
  return typeof first === "string" ? first.slice(0, 120) : name;
}

/**
 * omo's goal calls answer with the goal as JSON the chat reads, its objective alone up to 4000
 * characters: cut at the usual length, a finished goal's answer lost its status.
 */
const WHOLE_OUTPUT_TOOLS = new Set(["create_goal", "update_goal", "get_goal"]);
export const WHOLE_OUTPUT_CHARS = 16_000;

/** Sets a tool part's output, cut to TOOL_OUTPUT_CHARS with `output_ref` and `output_size` when it is longer. */
export function trimOutput(tool: Extract<ConversationPart, { kind: "tool" }>, output: string, ref: string, fullSize?: number): void {
  const limit = WHOLE_OUTPUT_TOOLS.has(tool.name) ? WHOLE_OUTPUT_CHARS : TOOL_OUTPUT_CHARS;
  const size = fullSize ?? output.length;
  if (size <= limit) { tool.output = output; return; }
  tool.output = `${output.slice(0, limit)}\n… trimmed`;
  tool.output_ref = ref;
  tool.output_size = size;
}
