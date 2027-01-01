/** A question as a chat model is sent it: the local time first (services/dateAndTimes), then the person's own words. */
const TIME = /^\[Local time [^\]]+\]\n\n/;

/** What the person wrote, or undefined when no time came with it. */
export const asked = (sent: unknown): string | undefined =>
  typeof sent === 'string' && TIME.test(sent) ? sent.replace(TIME, '') : undefined;
