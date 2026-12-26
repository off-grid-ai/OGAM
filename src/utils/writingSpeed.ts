/** Less writing time than this says nothing about speed: a short reply can reach the app in one piece. */
const SHORTEST_MEASURABLE_SECONDS = 0.1;

/** Tokens a second while writing, from the first token on. 0 when there was too little to measure. */
export function writingSpeed(tokenCount: number, secondsAfterFirstToken: number): number {
  if (tokenCount < 2 || secondsAfterFirstToken < SHORTEST_MEASURABLE_SECONDS) return 0;
  return (tokenCount - 1) / secondsAfterFirstToken;
}
