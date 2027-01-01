/**
 * What a chat model is told about the date and the time. A model on a phone has no clock, so every turn of a person's
 * chat goes through here as it is sent, with tools or without, on any engine or server. Nothing of it is stored. Requests
 * the app makes for itself (titles, summaries, picture prompts) do not.
 */
import type { Message } from '../types';

function nowParts(now = new Date()) {
  const pad = (n: number) => String(n).padStart(2, '0');
  const dateStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(
    now.getDate(),
  )}`;
  const timeStr = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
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
 * of being re-prefilled every turn. The exact time goes on each question
 * (see below) so it never busts this prefix.
 */
function buildDateContext(parts: ReturnType<typeof nowParts>): string {
  const { dateStr, dayOfWeek, tz } = parts;
  const dayPart = dayOfWeek ? ` Today is ${dayOfWeek}.` : '';
  const tzPart = tz ? ` Timezone: ${tz}.` : '';
  return `\n\nThe current date is ${dateStr} (device local date, format YYYY-MM-DD).${dayPart}${tzPart} When the user refers to relative dates such as "today", "tomorrow", or "next Friday", resolve them against this current date.${LOCAL_TIME_RULE}`;
}

/** How the model reads the times below. In the system prompt, so it never changes between turns. */
const LOCAL_TIME_RULE =
  ' Each user message starts with the local time it was sent, in 24-hour form. The latest one is the time now. Use it only for questions about the time, and never mention it otherwise.';

/** A question answered later than this after it was sent (from the queue, or a retry) carries the time now. */
const SENT_JUST_NOW_MS = 5 * 60 * 1000;

/**
 * The messages as they are sent: the date at the end of the system prompt, and before every question the local time it was
 * sent, so the model can answer "what time is it" and "in half an hour". Each question keeps its own time, so earlier
 * turns stay byte-identical and the phone reuses what it has already read.
 */
export function withDateAndTimes(
  messages: Message[],
  now = Date.now(),
): { messages: Message[]; date: string; latest: string } {
  const roles = messages.map(m => m.role);
  const system = roles.indexOf('system');
  const last = roles.lastIndexOf('user');
  const date = buildDateContext(nowParts(new Date(now)));
  let latest = '';
  const sent = messages.map((message, index) => {
    if (index === system) return { ...message, content: `${message.content ?? ''}${date}` };
    // Nothing was typed: a time alone would read as a question. A turn the app wrote, for a summary, has no sent time.
    if (message.role !== 'user' || !message.content?.trim() || (!message.timestamp && index !== last)) return message;
    const late = index === last && now - message.timestamp > SENT_JUST_NOW_MS;
    const note = `[Local time ${nowParts(new Date(late ? now : message.timestamp)).timeStr}]\n\n`;
    if (index === last) latest = note;
    return { ...message, content: note + message.content };
  });
  if (system < 0) sent.unshift({ id: 'system', role: 'system', content: date.trimStart(), timestamp: 0 });
  return { messages: sent, date, latest };
}
