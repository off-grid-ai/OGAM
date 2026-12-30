import { HELPER_WORDS } from '@offgrid/models';
import type { CuratedLiteRTEntry } from '../../services/curatedLiteRTRegistry';

// LiteRT-specific per-file metadata (display name + highlight) used to render
// individual file cards in the detail view. Derived from the curated registry —
// the registry is the single source of truth; this map is just a UI-shaped view.
export const liteRTFileMeta = (
  entries: readonly CuratedLiteRTEntry[],
): Record<string, { displayName: string; highlight: string }> =>
  Object.fromEntries(entries.map(e => [e.fileName, { displayName: e.displayName, highlight: e.highlight }]));

export const LITERT_PARENT_RECOMMENDED = {
  pillLabel: 'Recommended',
  chips: [HELPER_WORDS.everyday.name], // both Gemma builds; the card marks Vision itself
  // No highlightText — the model description already carries it (rendered commonly).
};
