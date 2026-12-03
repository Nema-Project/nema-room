// One line of `opencode run --format json` (NDJSON), read without trusting the shape: every field is
// checked, and anything this version does not know is ignored rather than failing the task.
//
// Verified against OpenCode 2.3.2 on 2026-12-02. The events this adapter uses:
//   step_start   one model step begins
//   text         part.text is assistant text
//   tool_use     part.tool names the tool; part.state has status/input/output/error
//                and metadata.metadata.toolCalls lists tools called inside the execute sandbox
//   step_finish  part.reason is "stop" or "tool-calls"; part.tokens carries usage
//   error        error.type and error.message describe a failed run

export type OpencodeNestedTool = { tool: string; status: string | null };

export type OpencodeLine =
  | { kind: "text"; text: string }
  | {
    kind: "tool";
    /** `part.id`, used to count each call once even when a start and an end event both arrive. */
    id: string | null;
    tool: string;
    status: string | null;
    input: unknown;
    output: string | null;
    error: string | null;
    /** Tools called inside the execute sandbox, in call order. Empty outside Code Mode. */
    nested: OpencodeNestedTool[];
  }
  | { kind: "step"; reason: string | null }
  | { kind: "failure"; type: string | null; message: string | null }
  | { kind: "ignore" };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function nestedTools(value: unknown): OpencodeNestedTool[] {
  if (!Array.isArray(value)) return [];
  const out: OpencodeNestedTool[] = [];
  for (const item of value) {
    if (!isRecord(item) || typeof item.tool !== "string") continue;
    out.push({ tool: item.tool, status: stringOrNull(item.status) });
  }
  return out;
}

/** `part.state.metadata.metadata.toolCalls`; any missing level simply means "no nested tools". */
function nestedOf(state: Record<string, unknown>): OpencodeNestedTool[] {
  const metadata = state.metadata;
  if (!isRecord(metadata)) return [];
  const inner = metadata.metadata;
  if (!isRecord(inner)) return [];
  return nestedTools(inner.toolCalls);
}

export function parseOpencodeLine(line: string): OpencodeLine {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return { kind: "ignore" };
  }
  if (!isRecord(value)) return { kind: "ignore" };

  if (value.type === "error") {
    const error = isRecord(value.error) ? value.error : null;
    return {
      kind: "failure",
      type: error ? stringOrNull(error.type) : null,
      message: error ? stringOrNull(error.message) : null,
    };
  }

  if (value.type === "step_finish") {
    const part = isRecord(value.part) ? value.part : null;
    return { kind: "step", reason: part ? stringOrNull(part.reason) : null };
  }

  if (!isRecord(value.part)) return { kind: "ignore" };
  const part = value.part;

  if (value.type === "text") {
    return typeof part.text === "string" ? { kind: "text", text: part.text } : { kind: "ignore" };
  }

  if (value.type === "tool_use") {
    if (typeof part.tool !== "string") return { kind: "ignore" };
    const state = isRecord(part.state) ? part.state : {};
    return {
      kind: "tool",
      id: stringOrNull(part.id),
      tool: part.tool,
      status: stringOrNull(state.status),
      input: state.input,
      output: stringOrNull(state.output),
      error: stringOrNull(state.error),
      nested: nestedOf(state),
    };
  }

  return { kind: "ignore" };
}

/** A tool event's final state. OpenCode can emit a start and an end for one call; only the end counts. */
export function isFinalTool(status: string | null): boolean {
  return status === null || status === "completed" || status === "error";
}

/**
 * Whether a failure event names a missing sign-in or an unusable model, which has its own sentence. The
 * provider's own text stays private: it can carry an endpoint or a provider message the user did not ask to see.
 */
export function isSignInFailure(type: string | null, message: string | null): boolean {
  if (type !== null && /auth|login|credential|route/i.test(type)) return true;
  return message !== null && /not signed in|sign in|login|authenticate|credential|no route|model unavailable/i.test(message);
}
