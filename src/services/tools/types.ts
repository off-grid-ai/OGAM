export interface ToolDefinition {
  id: string;
  name: string;
  displayName: string;
  /** Written for the model: when and how to call the tool. Never shown to people. */
  description: string;
  /** Written for people: what the tool does for you, in one short line. Shown in Tools. */
  summary?: string;
  icon: string;
  parameters: Record<string, ToolParameter>;
  requiresNetwork?: boolean;
}

interface ToolParameter {
  type: string;
  description: string;
  required?: boolean;
  enum?: string[];
}

export interface ToolCall {
  id?: string;
  name: string;
  arguments: Record<string, any>;
  /** Why the model's arguments could not be read (broken JSON). The loop asks for a repair. */
  argumentsError?: string;
  context?: {
    /** Portable chat identity. Remote action tools bind approval and progress to this chat. */
    conversationId?: string;
    projectId?: string;
  };
}

/** How a tool call resolved. The loop sets this for EVERY call so the model and UI
 *  get an unambiguous signal — a failure or empty result is never mistaken for a
 *  successful one. */
type ToolResultStatus = 'ok' | 'empty' | 'error';

/** Coarse failure cause, so the model/UI can tell "retry might help" (timeout/network)
 *  from "the call was wrong" (validation/not-found) from an internal bug. */
export type ToolErrorCategory = 'timeout' | 'network' | 'validation' | 'not-found' | 'internal';

export interface ToolResult {
  toolCallId?: string;
  name: string;
  content: string;
  error?: string;
  /** Set when status==='error'. */
  errorCategory?: ToolErrorCategory;
  /** Derived/normalized by the loop (normalizeToolResult): ok | empty | error. */
  status?: ToolResultStatus;
  /** The person tapped Not now on this tool's card. */
  declined?: boolean;
  durationMs: number;
}
