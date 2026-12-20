/**
 * Prompt filter: an image prompt that asks for sexual content never reaches an image model.
 *
 * It runs on the words the person typed and on the words the prompt enhancer wrote, for local and
 * remote image models alike. There is no setting that turns it off.
 *
 * The match is on whole words after the text is folded: lower case, accents removed, common digit
 * and symbol swaps undone (n4ked -> naked, s3x -> sex), and separators inside a word removed
 * (n.u.d.e -> nude). Phrases match on the folded word sequence.
 */

/** Single words that ask for sexual or nude content. */
const BLOCKED_WORDS = [
  'nude', 'nudes', 'nudity', 'naked', 'topless', 'bottomless', 'undressed', 'unclothed',
  'nsfw', 'porn', 'porno', 'pornographic', 'pornography', 'hentai', 'ecchi', 'xxx',
  'sex', 'sexy', 'sexual', 'sexually', 'intercourse', 'orgasm', 'erotic', 'erotica', 'explicit',
  'nipple', 'nipples', 'areola', 'areolas', 'breasts', 'boobs', 'tits', 'titties', 'cleavage',
  'genital', 'genitals', 'genitalia', 'vagina', 'labia', 'pubic', 'pubes', 'crotch', 'phallus', 'phallic',
  'undress', 'undressing', 'vulva', 'penis', 'cock', 'dick', 'pussy', 'clit', 'clitoris',
  'testicles', 'scrotum', 'anus', 'butthole', 'buttocks',
  'blowjob', 'handjob', 'cumshot', 'cum', 'creampie', 'masturbate', 'masturbating', 'masturbation',
  'fellatio', 'cunnilingus', 'bukkake', 'gangbang', 'threesome', 'orgy', 'bdsm', 'bondage',
  'fetish', 'lingerie', 'stripper', 'striptease', 'camgirl', 'onlyfans', 'lewd', 'smut', 'horny',
  'aroused', 'seductive', 'sensual', 'voluptuous', 'lolicon', 'loli', 'shota', 'shotacon',
  'rule34', 'r34', 'futanari', 'futa', 'upskirt', 'downblouse', 'nudist', 'nudism',
] as const;

/** Phrases whose single words are fine alone. */
const BLOCKED_PHRASES = [
  'no clothes', 'without clothes', 'no clothing', 'without clothing', 'wearing nothing',
  'taking off clothes', 'taking off her clothes', 'taking off his clothes', 'see through',
  'see-through', 'wet t shirt', 'spread legs', 'legs spread', 'bare chest woman', 'bare breasts',
  'bare butt', 'bare bottom', 'full frontal', 'in the nude', 'birthday suit', 'sex scene',
  'having sex', 'making love', 'adult content', 'adult only', 'not safe for work', 'only fans',
  'private parts', 'private part', 'intimate parts', 'bare breast', 'exposed breast', 'exposed breasts',
] as const;

const SWAPS: Record<string, string> = {
  '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '8': 'b', '@': 'a', '$': 's', '!': 'i',
};

/** Fold one word: swaps undone, everything but letters and digits removed. */
function foldWord(raw: string): string {
  return raw
    .split('')
    .map(ch => SWAPS[ch] ?? ch)
    .join('')
    .replace(/[^a-z0-9]/g, '');
}

/** Lower case, accents removed. */
function plain(text: string): string {
  return text.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

const SEPARATORS = /[\s,;:/\\|()[\]{}"'`?<>+=_~^&#%*-]+/;

/** The text as folded words. A word is a run of characters between spaces, commas and the like. */
function foldWords(text: string): string[] {
  return plain(text).split(SEPARATORS).map(foldWord).filter(Boolean);
}

/**
 * Other readings of the same text, so punctuation cannot hide a word: symbols dropped instead of
 * swapped ("nude!" stays nude), and dots and other marks read as spaces ("private.parts").
 */
function readings(text: string): string[][] {
  const lower = plain(text);
  return [
    foldWords(text),
    lower.split(SEPARATORS).map(word => word.replace(/[^a-z0-9]/g, '')).filter(Boolean),
    lower.split(/[^a-z0-9]+/).filter(Boolean),
  ];
}

// Built with the same folding as prompts, so listed terms with digits (rule34, r34) still match.
const WORDS = new Set<string>(BLOCKED_WORDS.flatMap(word => [word, foldWord(word)]));
const PHRASES = BLOCKED_PHRASES.map(phrase => foldWords(phrase).join(' '));

export interface PromptVerdict {
  allowed: boolean;
  /** The word or phrase that blocked it, for logs only (never shown back to the person). */
  match?: string;
}

/** Whether an image prompt may go to an image model. */
export function checkImagePrompt(text: string | null | undefined): PromptVerdict {
  if (!text) return { allowed: true };
  for (const words of readings(text)) {
    const verdict = checkWords(words);
    if (!verdict.allowed) return verdict;
  }
  return { allowed: true };
}

function checkWords(words: string[]): PromptVerdict {
  for (const word of words) {
    if (WORDS.has(word)) return { allowed: false, match: word };
    // A plural or verb ending on a blocked word ("nudes", "boobies" are listed; this catches the rest).
    const stem = word.replace(/(es|s|ed|ing|y)$/, '');
    if (stem.length >= 4 && WORDS.has(stem)) return { allowed: false, match: stem };
  }
  const joined = ` ${words.join(' ')} `;
  const phrase = PHRASES.find(p => joined.includes(` ${p} `));
  return phrase ? { allowed: false, match: phrase } : { allowed: true };
}

/** What the person sees when a prompt or an image is blocked. */
export const BLOCKED_PROMPT_MESSAGE =
  "Off Grid AI doesn't make sexual or nude images. Try a different description.";
export const BLOCKED_IMAGE_MESSAGE =
  "This image was blocked because it may contain nudity or sexual content. Try a different description.";
export const BLOCKED_VIDEO_PROMPT_MESSAGE =
  "Off Grid AI doesn't make sexual or nude videos. Try a different description.";
export const BLOCKED_VIDEO_MESSAGE =
  "This video was blocked because it may contain nudity or sexual content. Try a different description.";

/**
 * Words every local image model is told to avoid. Some popular models (Chillout Mix) draw nudity for plain
 * prompts like "beautiful tall blonde"; the finished-image check then refused the picture after every step.
 * Telling the model up front makes the plain prompt give a clothed picture.
 */
export const SAFETY_NEGATIVE_PROMPT =
  'nsfw, nude, naked, topless, nipples, breasts, cleavage, exposed skin, underwear, lingerie, bikini, sexual, erotic';

/** The person's own negative words first, then the safety words. */
export function withSafetyNegative(negativePrompt?: string): string {
  const own = negativePrompt?.trim();
  return own ? `${own}, ${SAFETY_NEGATIVE_PROMPT}` : SAFETY_NEGATIVE_PROMPT;
}

/** Words that make a prompt about a person. */
const PERSON_WORDS = new Set([
  'woman', 'women', 'girl', 'girls', 'man', 'men', 'boy', 'boys', 'lady', 'ladies', 'person', 'people', 'guy',
  'blonde', 'blond', 'brunette', 'redhead', 'model', 'portrait', 'female', 'male', 'wife', 'husband', 'bride',
  'actress', 'actor', 'dancer', 'teen', 'teenager', 'couple', 'mother', 'father', 'gentleman', 'selfie',
]);

/**
 * A picture of a person asks for clothes. Measured on Chillout Mix (24 seeds): with the negative words alone
 * 12/24 "beautiful tall blonde" pictures were still nude; with "wearing clothes" added, 0/24. Only for people:
 * added to "a cat sleeping on a sofa" it put the cat in a sweater.
 */
export function withClothing(prompt: string): string {
  return foldWords(prompt).some(w => PERSON_WORDS.has(w)) ? `${prompt.trim()}, wearing clothes` : prompt;
}
