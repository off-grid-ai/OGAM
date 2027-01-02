import { CATALOG, cleanModelName, fitTier, givesGoodAnswers, isLoadableOnDevice, modelSmarts, modelStory, type HelperLevel, isSplitGgufPart, pickModelsForDevice, PHONE_FIT_BUDGET, type FitTier, type ModelEntry, type PickCandidate,
  pickMediaForDevice,
  type DevicePicks,
} from '@offgrid/models';
import { textModelBudget } from './memoryBudget';
import { registerBundledCatalog, withRemoteCatalog } from '../stores/modelCatalogStore';
import { engineLlamaBuild, engineLoadsCatalogModel } from './llamaEngineSupport';
import type { DownloadedModel, ModelFile, ModelInfo } from '../types';
import { isClassifierModel } from './classifierModel';
import { isHalfDownload } from './halfDownload';
import { needsVisionRepair } from './visionRepair';
import { isSuspiciousRecoveredTextModel } from '../utils/modelSelectorFilters';

/** The repo a pick downloads from: the one its download and its record on the phone are kept under. */
export const pickRepo = (pick: DevicePick): string => pick.repoId ?? pick.model.id;

/** A catalog model this phone may offer: not replaced by a newer one, and loadable by its engine. */
function isOfferable(entry: Pick<ModelEntry, 'supersededBy' | 'minLlamaBuild'>): boolean {
  return !entry.supersededBy && engineLoadsCatalogModel(entry);
}

/**
 * Three chat models for this phone, Fast, Balanced and Best, from the shared catalog and the shared
 * picking rule with the phone budget. Desktop draws the same picks from the same rule; this is only
 * the mapping into the phone's download types.
 */
export type PickSlot = 'fast' | 'balanced' | 'best';

export interface DevicePick {
  slot: PickSlot;
  model: ModelInfo;
  file: ModelFile;
  /** Weights plus the vision projector: what the phone downloads. */
  sizeBytes: number;
  /** The repo `file` comes from, when it is another engine's version of the model (modelVersions asBestVersion). */
  repoId?: string;
}

registerBundledCatalog('models', CATALOG);

/** The bundled catalog plus the pool a check fetched. Screens pass `useWithRemoteCatalog('models',
 *  CATALOG)` in, so they re-render when a check changes the pool. */
export function phoneCatalog(): ModelEntry[] {
  return withRemoteCatalog('models', CATALOG);
}

/** The chat models a phone can download from the catalog: ready, chat or vision, one entry per
 *  model (quantization variants are options of their base model, not separate picks). */
function chatEntries(catalog: readonly ModelEntry[]): ModelEntry[] {
  return catalog.filter(entry =>
    (entry.kind === 'text' || entry.kind === 'vision') &&
    entry.availability !== 'coming_soon' &&
    !entry.grounder &&
    !entry.quantOf &&
    isOfferable(entry) &&
    entry.files.some(file => file.role === 'primary' || file.role === undefined),
  );
}

/** A catalog entry as the phone's download request: the primary weights plus the projector. Null for a
 *  model split into parts: the phone downloads one weights file, so it would get only the first part and
 *  read that part's size as the model's (Qwen4 35B, 33 GB, showed as 596 MB and became the Best pick). */
function catalogEntryToDownload(entry: ModelEntry): { model: ModelInfo; file: ModelFile } | null {
  const primary = entry.files.find(file => file.role === 'primary') ?? entry.files.find(file => file.role === undefined);
  if (!primary?.sizeBytes || isSplitGgufPart(primary.name)) return null;
  const mmproj = entry.files.find(file => file.role === 'mmproj');
  const file: ModelFile = {
    name: primary.name,
    size: primary.sizeBytes,
    quantization: entry.quant ?? 'Unknown',
    downloadUrl: primary.url,
    ...(primary.sha256 ? { sha256: primary.sha256 } : {}),
    ...(mmproj?.sizeBytes ? {
      mmProjFile: {
        name: mmproj.name,
        size: mmproj.sizeBytes,
        downloadUrl: mmproj.url,
        ...(mmproj.sha256 ? { sha256: mmproj.sha256 } : {}),
      },
    } : {}),
  };
  const model: ModelInfo = {
    id: entry.id,
    name: entry.name,
    author: entry.org ?? entry.id.split('/')[0],
    description: entry.description ?? '',
    downloads: 0,
    likes: 0,
    tags: [],
    lastModified: '',
    files: [file],
    modelType: entry.kind === 'vision' ? 'vision' : 'text',
    ...(entry.params ? { paramCount: entry.params } : {}),
  };
  return { model, file };
}

/** Whether a catalog model loads on a phone with `ramGB` of RAM, by the shared fit rule: what the
 *  phone downloads (weights plus projector) against the phone budget, the same measure the picks
 *  use. Undefined when the catalog has no size for it. */
export function loadsOnPhone(id: string, ramGB: number, catalog: readonly ModelEntry[] = phoneCatalog()): boolean | undefined {
  const tier = phoneFit(id, ramGB, catalog);
  return tier === undefined ? undefined : tier !== 'wontFit';
}

/** How a catalog model fits this phone, by the same measure. Undefined when the catalog has no size for it. */
export function phoneFit(id: string, ramGB: number, catalog: readonly ModelEntry[] = phoneCatalog()): FitTier | undefined {
  const entry = catalog.find(candidate => candidate.id === id);
  const download = entry ? catalogEntryToDownload(entry) : null;
  if (!download) return undefined;
  return fitTier((download.file.size + (download.file.mmProjFile?.size ?? 0)) / 1e9, ramGB, textModelBudget(ramGB));
}

/** Best, Balanced and Fast among image or transcription models: the public test of that kind sets the order
 *  (shared rule), with the phone budget. The highest score comes first; empty slots are left out. */
export function picksAmong<T>(
  items: readonly T[],
  describe: (item: T) => PickCandidate,
  ramGB: number,
): { slot: PickSlot; item: T }[] {
  return inSlots(items, describe, pickMediaForDevice(items.map(describe), ramGB, PHONE_FIT_BUDGET, 'runsWell')).reverse();
}

function inSlots<T>(items: readonly T[], describe: (item: T) => PickCandidate, picks: DevicePicks): { slot: PickSlot; item: T }[] {
  const byId = new Map(items.map(item => [describe(item).id, item]));
  return (['fast', 'balanced', 'best'] as const).flatMap(slot => {
    const item = picks[slot] ? byId.get(picks[slot]!) : undefined;
    return item ? [{ slot, item }] : [];
  });
}

/** Every chat model the phone can download, as the phone's download request with its full size. */
function chatDownloads(catalog: readonly ModelEntry[]) {
  return chatEntries(catalog).flatMap(entry => {
    const download = catalogEntryToDownload(entry);
    return download ? [{ ...download, entry, sizeBytes: download.file.size + (download.file.mmProjFile?.size ?? 0) }] : [];
  });
}

/** The chat picks for a phone with `ramGB` of RAM, in Fast, Balanced, Best order. */
export function devicePicks(ramGB: number, catalog: readonly ModelEntry[] = phoneCatalog()): DevicePick[] {
  return pickChat(chatDownloads(catalog), ramGB);
}

/** A first model's most it should download: small enough to finish on a phone's first try. */
const STARTER_MAX_BYTES = 1e9;

/**
 * The first model a new person gets: the best one under 1 GB, by the same picking rule. Most phone
 * downloads never finished, and the bigger the file the fewer did (PostHog, 2026-11-09), so a first
 * model that arrives in a few minutes matters more than its size. Bigger models stay one tap away.
 * Null when no catalog model that small runs well on this phone.
 */
export function starterPick(ramGB: number, catalog: readonly ModelEntry[] = phoneCatalog()): DevicePick | null {
  const small = chatDownloads(catalog).filter(d => d.sizeBytes < STARTER_MAX_BYTES);
  const picks = pickChat(small, ramGB);
  return picks.find(p => p.slot === 'best') ?? picks.at(-1) ?? null;
}

function pickChat(downloads: ReturnType<typeof chatDownloads>, ramGB: number): DevicePick[] {
  // The catalog's own facts drive the choice: the public score ranks, active parameters set the speed, and
  // replaced or too-new models are never picked.
  const describe = (d: (typeof downloads)[number]): PickCandidate => ({
    id: d.model.id,
    sizeBytes: d.sizeBytes,
    params: d.model.paramCount,
    org: d.entry.org,
    publicScore: d.entry.publicScore,
    quality: d.entry.quality,
    activeParams: d.entry.activeParams,
    supersededBy: d.entry.supersededBy,
    // Builds of one model share it, so a model takes one slot at most.
    sourceModelId: d.entry.sourceModelId,
    nonCommercial: d.entry.nonCommercial,
    minLlamaBuild: d.entry.minLlamaBuild,
    kind: d.entry.kind,
  });
  const picks = pickModelsForDevice(downloads.map(describe), ramGB, textModelBudget(ramGB), 'runsWell', engineLlamaBuild() ?? 0);
  return inSlots(downloads, describe, picks)
    .map(({ slot, item }) => ({ slot, ...item }));
}

/** The way forward when memory refuses a chat model: a smaller one on the phone, or the starter. */
export type SmallerChatModel =
  | { kind: 'use'; model: DownloadedModel }
  | { kind: 'download'; pick: DevicePick };

/**
 * A smaller chat model for one that memory refused: the biggest chat model already on the phone
 * that is smaller than it, else the starter pick if it is smaller and not yet here. Null when none is
 * smaller. About one phone user in seven had a chat model refused (PostHog, 2026-11-19), and the
 * only ways forward were Load Anyway or the full model list.
 */
export function smallerChatModel(
  refused: Pick<DownloadedModel, 'id' | 'fileSize'>,
  downloaded: readonly DownloadedModel[],
  ramGB: number,
  opts: { classifierModelId?: string | null; catalog?: readonly ModelEntry[] } = {},
): SmallerChatModel | null {
  const onPhone = downloaded
    .filter(model => model.id !== refused.id && model.fileSize > 0 && model.fileSize < refused.fileSize
      && !isClassifierModel(model.id, opts.classifierModelId) && !isSuspiciousRecoveredTextModel(model) && !isHalfDownload(model))
    .sort((a, b) => b.fileSize - a.fileSize)[0];
  if (onPhone) return { kind: 'use', model: onPhone };
  const starter = starterPick(ramGB, opts.catalog);
  if (!starter || starter.sizeBytes >= refused.fileSize) return null;
  if (downloaded.some(model => model.fileName === starter.file.name)) return null;
  return { kind: 'download', pick: starter };
}

/** A step up from the chat model in use: a smarter one already on the phone, or one to download. */
export type SmarterChatModel =
  | { kind: 'use'; model: DownloadedModel }
  | { kind: 'download'; pick: DevicePick };

/** The most a step up downloads when there is a choice: bigger files finish far less often on a phone. */
const STEP_UP_MAX_BYTES = 4e9;

/** What we can say about a model on the phone. Its id is its repo and its file; a curated LiteRT file shares one
 *  parent id with the others, and an imported file has no repo, so then the file's own name says which model it is. */
export function downloadedModelStory(model: Pick<DownloadedModel, 'id' | 'fileName'>): { level?: HelperLevel; smarts?: number } {
  const known = [model.id.split('/').slice(0, 2).join('/'), `file/${cleanModelName(model.fileName).replace(/ /g, '-')}`].find(id => modelSmarts(id) !== undefined);
  const story = known === undefined ? undefined : modelStory(known);
  return story?.kind === 'known' ? { level: story.level, smarts: modelSmarts(known!) } : {};
}

/** Whether the model that gave an answer, known by the name it was recorded under, is less smart than `current`. */
export function answeredByWeaker(
  answeredBy: string | undefined, current: Pick<DownloadedModel, 'id' | 'fileName' | 'name'>, downloaded: readonly DownloadedModel[],
): boolean {
  if (!answeredBy || answeredBy === current.name) return false;
  const model = downloaded.find(item => item.name === answeredBy);
  const before = model ? downloadedModelStory(model).smarts : downloadedModelStory({ id: '', fileName: answeredBy }).smarts;
  const now = downloadedModelStory(current).smarts;
  return before !== undefined && now !== undefined && before < now;
}

/** Without its vision file it reads none, and the step up that fetches it is the better offer. */
const readsPhotos = (model: DownloadedModel): boolean => !needsVisionRepair(model) && (
  ('liteRTVision' in model && !!model.liteRTVision) || ('mmProjPath' in model && !!model.mmProjPath) || ('isVisionModel' in model && !!model.isVisionModel)
);

/**
 * The smarter chat model to offer in place of `current`, always one that reads photos, so one step up serves both a
 * better answer and a photo. It has to give good answers (about 4B and up): one already on the phone first, else the
 * smartest under STEP_UP_MAX_BYTES, or the smallest of them. Only when the phone runs none of those, the smartest it
 * does run, again one already here first. Null when the phone runs nothing smarter, or
 * when `current` is a model we can't speak for: then we don't know what is better.
 */
export function smarterChatModel(
  current: Pick<DownloadedModel, 'id' | 'fileName'>,
  downloaded: readonly DownloadedModel[],
  ramGB: number,
  opts: { classifierModelId?: string | null; catalog?: readonly ModelEntry[] } = {},
): SmarterChatModel | null {
  const { smarts } = downloadedModelStory(current);
  if (smarts === undefined) return null;
  const catalog = opts.catalog ?? phoneCatalog();
  const onPhone = downloaded
    .filter(model => model.id !== current.id && readsPhotos(model)
      && !isClassifierModel(model.id, opts.classifierModelId) && !isSuspiciousRecoveredTextModel(model) && !isHalfDownload(model)
      && isLoadableOnDevice(model.fileSize / 1e9, ramGB, textModelBudget(ramGB)))
    .map(model => ({ model, ...downloadedModelStory(model) }))
    .filter(item => (item.smarts ?? 0) > smarts)
    .sort((a, b) => (b.smarts ?? 0) - (a.smarts ?? 0))[0];
  const use = onPhone ? { kind: 'use' as const, model: onPhone.model } : null;
  if (use && onPhone.level !== 'quick' && onPhone.level !== 'everyday') return use;
  const picks = devicePicks(ramGB, catalog.filter(entry => entry.kind === 'vision' && (modelSmarts(entry.id) ?? 0) > smarts))
    .sort((a, b) => (modelSmarts(b.model.id) ?? 0) - (modelSmarts(a.model.id) ?? 0));
  const good = picks.filter(item => givesGoodAnswers(item.model.id));
  if (use && good.length === 0) return use;
  const pick = good.find(item => item.sizeBytes <= STEP_UP_MAX_BYTES) ?? [...good].sort((a, b) => a.sizeBytes - b.sizeBytes)[0] ?? picks[0];
  return pick ? { kind: 'download', pick } : null;
}
