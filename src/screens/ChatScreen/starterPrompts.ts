/** What a new person can ask straight away: everyday, answered well by a small on-device model. */
export const STARTER_PROMPTS = [
  'Plan a relaxed weekend near the mountains',
  'Explain how compound interest works',
  'Write a short, kind thank-you note',
] as const;

/** The same for the small first model: ones Qwen 3.5 0.8B answered well three times out of three (30 Dec 2026). It got
 *  compound interest wrong and once answered how to boil an egg with "YES", and a wrong first answer is the one
 *  people review. */
export const QUICK_STARTER_PROMPTS = [
  'Give me three tips to sleep better',
  'Give me 5 names for a cat',
  'Write a birthday message for a friend',
] as const;

/** The app's own suggestion, sent as it is: the model answers it from what it knows. */
export function isStarterPrompt(text: string): boolean {
  const asked = text.trim();
  return [...STARTER_PROMPTS, ...QUICK_STARTER_PROMPTS].some(prompt => prompt === asked);
}
