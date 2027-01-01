import { parseToolArguments } from '@offgrid/models';
import type { ToolCall } from './tools/types';

/** A tool call as a model's server or engine sends it. Arguments that can't be read are said to be, so the tool loop
 *  asks the model to write them again. */
export function parseToolCall(tc: { id?: string; function?: { name?: string; arguments?: unknown } }): ToolCall {
  const { args, error } = parseToolArguments(tc.function?.arguments);
  return { id: tc.id, name: tc.function?.name ?? '', arguments: args, ...(error ? { argumentsError: error } : {}) };
}
