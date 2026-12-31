/** Reading a local model's tool calls: the text it writes them in, and their arguments. */

import type { ToolCall } from './tools/types';
import { TOOL_CALL_OPENERS, TOOL_CALL_CLOSERS, maxPartialTagSuffix } from '../utils/messageContent';

/**
 * Suppresses Gemma 4's native tool call tokens from the visible text stream.
 * Gemma 4 wraps tool calls in <|tool_call>...<tool_call|> (and the colon form
 * <tool_call:NAME…, closed by <tool_call|> or </tool_call>) — llama.rn parses the
 * structured call fine, but the raw tokens still flow through data.token. This filter
 * buffers the stream and drops everything inside those tags.
 *
 * The opener/closer set is the SHARED grammar (TOOL_CALL_OPENERS/CLOSERS in messageContent)
 * that the stored-content stripper also uses — so the live filter and the stripper cannot
 * disagree about which formats are tool markup (DR7). Exported for direct testing.
 */
export class ToolCallTokenFilter {
  private inBlock = false;
  private buffer = '';

  process(token: string): string {
    this.buffer += token;
    return this.flush();
  }

  private flush(): string {
    let output = '';

    while (this.buffer.length > 0) {
      if (this.inBlock) {
        // Inside a tool block: end it at the NEAREST closer of any form.
        const closeIdx = this.earliestIndex(TOOL_CALL_CLOSERS);
        if (closeIdx === -1) {
          const partial = maxPartialTagSuffix(this.buffer, TOOL_CALL_CLOSERS);
          this.buffer = partial > 0 ? this.buffer.slice(this.buffer.length - partial) : '';
          break;
        }
        this.buffer = this.buffer.slice(closeIdx + this.matchedLengthAt(TOOL_CALL_CLOSERS, closeIdx));
        this.inBlock = false;
      } else {
        // Outside: enter a block at the EARLIEST opener of any form.
        const openIdx = this.earliestIndex(TOOL_CALL_OPENERS);
        if (openIdx === -1) {
          const partial = maxPartialTagSuffix(this.buffer, TOOL_CALL_OPENERS);
          if (partial > 0) {
            output += this.buffer.slice(0, this.buffer.length - partial);
            this.buffer = this.buffer.slice(this.buffer.length - partial);
          } else {
            output += this.buffer;
            this.buffer = '';
          }
          break;
        }
        output += this.buffer.slice(0, openIdx);
        this.buffer = this.buffer.slice(openIdx + this.matchedLengthAt(TOOL_CALL_OPENERS, openIdx));
        this.inBlock = true;
      }
    }

    return output;
  }

  /** Earliest index at which ANY of the tags occurs in the buffer, or -1. */
  private earliestIndex(tags: string[]): number {
    let best = -1;
    for (const tag of tags) {
      const idx = this.buffer.indexOf(tag);
      if (idx !== -1 && (best === -1 || idx < best)) best = idx;
    }
    return best;
  }

  /** Length of whichever tag actually matches at idx (closers/openers can overlap in prefix). */
  private matchedLengthAt(tags: string[], idx: number): number {
    let len = 0;
    for (const tag of tags) {
      if (this.buffer.startsWith(tag, idx) && tag.length > len) len = tag.length;
    }
    return len;
  }
}

/**
 * Parse a tool call's `arguments` JSON string into an object, tolerating the smart/curly quotes some
 * local models emit as string delimiters. Plain JSON.parse rejects `{"expression":"7 * 7"}` (curly
 * double quotes) → args became `{}` → the tool got an EMPTY call → schema validation failed → the
 * model retried the same call in a loop until it happened to emit straight quotes (device 2026-07-15).
 * We try strict JSON first (unchanged for the common case), then retry once with curly double quotes
 * normalized to straight. Zero-IO; exercised through llmService in tests.
 */
function parseToolArguments(raw: string): Record<string, unknown> {
  const tryParse = (s: string): Record<string, unknown> | undefined => {
    try {
      const v = JSON.parse(s || '{}');
      return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
    } catch {
      return undefined;
    }
  };
  // Normalize only the JSON string DELIMITERS (curly → straight double quotes); leave content alone.
  return tryParse(raw) ?? tryParse(raw.replace(/[“”]/g, '"')) ?? {};
}

export function parseToolCall(tc: any): ToolCall {
  const fn = tc.function || {};
  let args = fn.arguments || {};
  if (typeof args === 'string') {
    args = parseToolArguments(args);
  }
  return { id: tc.id, name: fn.name || '', arguments: args };
}
