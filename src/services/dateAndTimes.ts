/**
 * What a chat model is told about the date. A model on a phone has no clock, so every turn of a person's chat goes through
 * here as it is sent, with tools or without, on any engine or server. Nothing of it is stored. Requests the app makes for
 * itself (titles, summaries, picture prompts) do not. The time comes from the clock tool (get_current_datetime): written
 * beside each question, a small model put it in answers nobody asked it in (1 Jan 2027).
 */
import type { Message } from '../types';

function nowParts(now: Date) {
  const pad = (n: number) => String(n).padStart(2, '0');
  const dateStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(
    now.getDate(),
  )}`;
  let dayOfWeek = '';
  let tz = '';
  try {
    dayOfWeek = now.toLocaleDateString(undefined, { weekday: 'long' });
    tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  } catch {
    // toLocaleDateString/Intl can be unavailable on some JS engines; date alone still helps.
  }
  return { dateStr, dayOfWeek, tz };
}

/**
 * Date-only context for the SYSTEM prompt. On-device models have no clock, so this
 * lets them resolve day-relative phrasing ("tomorrow", "next Friday"). The date only
 * changes once a day, so the system prompt + tool schemas stay byte-identical across
 * turns and the (expensive ~800-token) prefix is reused from llama.rn's cache instead
 * of being re-prefilled every turn.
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
