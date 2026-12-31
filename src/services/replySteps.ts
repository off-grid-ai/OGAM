// The engine counts its steps for the whole app. OGAI-E keeps its own jobs apart; an engine that does not run through it
// yet (Qwen speech to text) says here when it works, so a reply it overlaps claims no processor share.
let running = 0;
let started = 0;

/** Run engine work that OGAI-E does not know of. */
export async function besideReplies<T>(work: () => Promise<T>): Promise<T> {
  running++;
  started++;
  try {
    return await work();
  } finally {
    running--;
  }
}

/** Call as a reply starts; the function it returns says whether the reply had the engine to itself. */
export function watchOtherWork(): () => boolean {
  const mixed = running > 0;
  const before = started;
  return () => !mixed && started === before;
}
