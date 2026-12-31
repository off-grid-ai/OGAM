import RNFS from 'react-native-fs';
import { splitGgufPartNames } from '@offgrid/models';
import { AlertState, hideAlert, showAlert } from '../utils/alertState';
import logger from '../utils/logger';
import { useAppStore } from '../stores';
import type { DownloadedModel, ModelFile } from '../types';
import { parseHuggingFaceUrl } from '../utils/modelOrigin';
import { resolveOwnedDocumentPath } from '../utils/resolveDocumentPath';
import { huggingFaceService } from './huggingface';
import { canKeepMmProjLink } from './mmproj';
import { modelManager } from './modelManager';
import { modelNotReadyAlert, reasonFromLoadError, WRONG_KIND } from './modelFailureReasons';
import { startModelDownload } from './startModelDownload';

/** The Hugging Face repo a model came from, or null for a file the person brought themselves. */
function repoOf(model: DownloadedModel): string | null {
  if (model.engine !== 'llama') return null;
  if (model.origin) return model.origin.repoId;
  const suffix = `/${model.fileName}`;
  const repo = model.id.endsWith(suffix) ? model.id.slice(0, -suffix.length) : '';
  return /^[\w.-]+\/[\w.-]+$/.test(repo) ? repo : null;
}

async function linkProjector(modelId: string, path: string): Promise<void> {
  await modelManager.saveModelWithMmproj(modelId, path);
  useAppStore.getState().setDownloadedModels(await modelManager.getDownloadedModels());
}

/**
 * The old copy goes, every part of it. The first file (and with it the record) may already be gone, which leaves
 * the other parts behind. Anything still there would be taken for the new download, so then the model stays and
 * the sheet says so.
 */
async function removeOldCopy(model: DownloadedModel, keepProjector: boolean): Promise<void> {
  await modelManager.deleteModel(model.id, { keepProjector }).catch(err => logger.log('[BrokenModel] not deleted by its record', err));
  const path = resolveOwnedDocumentPath(model.filePath, modelManager.getModelsDirectory());
  for (const file of path ? [path, ...splitGgufPartNames(path).slice(1)] : [model.filePath]) {
    if (path && await RNFS.exists(file)) await RNFS.unlink(file).catch(err => logger.log('[BrokenModel] not removed', err));
    if (await RNFS.exists(file)) throw new Error("The old copy couldn't be removed. Try again.");
  }
}

/** The same file in the repo's list: by its recorded path, since two folders can each hold one of this name. */
function sameFile(files: ModelFile[], model: DownloadedModel): ModelFile | undefined {
  const named = files.filter(f => f.name.split('/').pop() === model.fileName);
  const path = model.origin?.path;
  const atPath = path ? named.find(f => parseHuggingFaceUrl(f.downloadUrl)?.path === path) : undefined;
  // Moved to another folder since: taken only when there is no doubt which one it is.
  return atPath ?? (path && named.length > 1 ? undefined : named[0]);
}

/**
 * Replaces a model's files with a fresh copy, as one download row. The old files go only once the repo
 * answers with the same file, so with no connection nothing is lost.
 */
async function downloadModelAgain(model: DownloadedModel, repoId: string, onError: (error: Error) => void): Promise<void> {
  const revision = model.engine === 'llama' ? model.origin?.revision : undefined;
  const file = sameFile(await huggingFaceService.getModelFiles(repoId, revision), model);
  if (!file) throw new Error('This model is no longer published. Choose another model.');
  // The repo no longer ships the projector this model sees with: the one on the phone stays and is linked again.
  const projector = model.engine === 'llama' ? model.mmProjPath : undefined;
  const kept = projector && !file.mmProjFile && canKeepMmProjLink(model.fileName, projector.split('/').pop()!) ? projector : undefined;
  await removeOldCopy(model, !!kept);
  useAppStore.getState().removeDownloadedModel(model.id);
  await startModelDownload(repoId, kept ? { ...file, keptProjectorFileName: kept.split('/').pop() } : file, {
    autoSelectIfEmpty: true,
    keepFailedRow: true,
    onError,
    ...(kept ? { onRegistered: fresh => { linkProjector(fresh.id, kept).catch(err => logger.error('[BrokenModel] projector not linked', err)); } } : {}),
  });
}

/**
 * The sheet for a chat model that would not load because of its file, with the next step on it: a fresh
 * copy of a damaged one, another model for a kind this engine cannot run. Null when the file is not why.
 *
 * It used to say only "Failed to load model" with the engine's own words. On 0.0.136, 37 people on iPhone
 * had a model whose file was not whole (a download picked up after a restart) and no way out but to work
 * out that it must be deleted first (Dec 2026).
 */
export function brokenModelAlert(
  error: unknown,
  model: DownloadedModel | null | undefined,
  ui: { setAlertState: (alert: AlertState) => void; onChooseModel?: () => void },
): AlertState | null {
  const code = (error as { code?: string } | null)?.code ?? '';
  const wrongKind = WRONG_KIND.has(code);
  // Only a file known to be damaged or gone is worth gigabytes again; an engine that would not start is not.
  const needsCopy = code === 'model_file_damaged' || reasonFromLoadError(error) === 'not-downloaded';
  const tooNew = code === 'engine_outdated';
  if (!model || (!wrongKind && !needsCopy && !tooNew)) return null;
  const close = () => ui.setAlertState(hideAlert());
  const choose = ui.onChooseModel ? [{ text: 'Choose another model', onPress: ui.onChooseModel }] : [];
  const cancel = { text: 'Cancel', style: 'cancel' as const, onPress: close };
  if (tooNew) {
    const { title, message } = modelNotReadyAlert('needs-update');
    return showAlert(title, message, [...choose, cancel]);
  }
  const repoId = wrongKind ? null : repoOf(model);
  if (!repoId) {
    return showAlert(
      "This model can't run here",
      `The app can't open ${model.name}. Choose another model to carry on.`,
      [...choose.map(button => ({ ...button, style: 'primary' as const })), cancel],
    );
  }
  const failed = (err: unknown) => {
    logger.error('[BrokenModel] download again failed:', err);
    ui.setAlertState(showAlert("Couldn't download it again", err instanceof Error ? err.message : 'Check your connection, then try again.'));
  };
  return showAlert(
    "This model won't open",
    `${model.name} needs a fresh copy. Download it again and carry on. Your chats stay.`,
    [
      { text: 'Download again', style: 'primary', onPress: () => { close(); downloadModelAgain(model, repoId, failed).catch(failed); } },
      ...choose,
      cancel,
    ],
  );
}
