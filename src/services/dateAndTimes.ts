/**
 * What a chat model is told about the date and the time. A model on a phone has no clock, so every turn of a person's chat goes through
 * here as it is sent, with tools or without, on any engine or server. Nothing of it is stored. Requests the app makes for
 * itself (titles, summaries, picture prompts) do not. The time goes only to a chat with a calendar tool on: written beside
 * every question, a small model put it in answers nobody asked it in (1 Jan 2027).
 */
import type { Message } from '../types';

function nowParts(now: Date) {
  const pad = (n: number) => String(n).padStart(2, '0');
  const dateStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(
    now.getDate(),
  )}`;
  const timeStr = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
  let dayOfWeek = '';
  let tz = '';
  try {
    dayOfWeek = now.toLocaleDateString(undefined, { weekday: 'long' });
    tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  } catch {
    // toLocaleDateString/Intl can be unavailable on some JS engines; date alone still helps.
  }
  return { dateStr, timeStr, dayOfWeek, tz };
}

/**
 * Date-only context for the SYSTEM prompt. On-device models have no clock, so this
 * lets them resolve day-relative phrasing ("tomorrow", "next Friday"). The date only
 * changes once a day, so the system prompt + tool schemas stay byte-identical across
 * turns and the (expensive ~800-token) prefix is reused from llama.rn's cache instead
 * of being re-prefilled every turn. The exact time goes on the latest question
 * (see below) so it never busts this prefix.
 */
export function dateContext(now = new Date()): string {
  const { dateStr, dayOfWeek, tz } = nowParts(now);
  const dayPart = dayOfWeek ? ` Today is ${dayOfWeek}.` : '';
  const tzPart = tz ? ` Timezone: ${tz}.` : '';
  return `\n\nThe current date is ${dateStr} (device local date, format YYYY-MM-DD).${dayPart}${tzPart} When the user refers to relative dates such as "today", "tomorrow", or "next Friday", resolve them against this current date.`;
}

/** The messages as they are sent: the date at the end of the system prompt, and the person's own words as they wrote them. */
export function withDate(messages: Message[]): Message[] {
  const date = dateContext();
  const system = messages.findIndex(message => message.role === 'system');
  if (system < 0) return [{ id: 'system', role: 'system', content: date.trimStart(), timestamp: 0 }, ...messages];
  return messages.map((message, index) => (index === system ? { ...message, content: `${message.content ?? ''}${date}` } : message));
}

/** Tools that need precise time-of-day to resolve relative phrases like "in half an hour". */
const TIME_SENSITIVE_TOOL_IDS = new Set(['create_calendar_event', 'read_calendar_events']);

/** What goes after the latest question when a calendar tool is on, so "in half an hour" lands right; otherwise nothing. */
export function exactTimeNote(enabledToolIds: string[], now = new Date()): string {
  if (!enabledToolIds.some(id => TIME_SENSITIVE_TOOL_IDS.has(id))) return '';
  const { dateStr, timeStr, tz } = nowParts(now);
  const tzPart = tz ? `, ${tz}` : '';
  return `\n\n(Current local date and time: ${dateStr}T${timeStr}${tzPart}. Use this only to resolve relative times like "now", "right now", or "in half an hour" — do not mention or comment on the current date or time in your reply unless the user explicitly asks.)`;
}
