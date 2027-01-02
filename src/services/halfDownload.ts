import { CATALOG } from '@offgrid/models';
import { withRemoteCatalog } from '../stores/modelCatalogStore';
import type { DownloadedModel } from '../types';
import { chatModelName } from '../utils/modelHelpers';

/** Whether a file has all the bytes its download was for: the same 0.1% the native downloader allows. */
export const hasAllBytes = (actual: number, expected: number): boolean => actual >= expected * 0.999;

/** No build of a model is smaller than a bit for each of its weights. */
const SMALLEST_BYTES_PER_WEIGHT = 1 / 8;

/**
 * Whether only part of this model's file is on the phone: a copy cut short (a full disk, the app closed) keeps the
 * model's own name, and no engine opens it. It is not a model the person has, so nothing offers it; its download is
 * offered instead and fetches it whole. Qwen 3.5 9B, 65 MB of it here, was the Quality pick (iPhone, 2 Jan 2027).
 * It still shows in Downloads, where it can be deleted. Our own offgrid/ files are not judged, as in the download.
 * A download that was checked against its publisher's own list is whole, also when our catalog knows another size.
 */
export function isHalfDownload(model: Pick<DownloadedModel, 'id' | 'name' | 'fileName' | 'fileSize' | 'downloadedWhole'>): boolean {
  if (!model.fileSize || model.downloadedWhole || model.id.startsWith('offgrid/')) return false;
  const catalog = withRemoteCatalog('models', CATALOG);
  // Two repos can publish one file name at different sizes: only the model's own repo says what a whole one has. A
  // file found on the phone after a reinstall has no repo, so the smallest published one is the least it can be.
  const repo = model.id.endsWith(`/${model.fileName}`) ? `/${model.id.slice(0, -model.fileName.length)}` : '';
  const sizes = catalog.flatMap(entry => entry.files)
    .filter(file => file.name === model.fileName && !!file.sizeBytes && file.url.includes(repo))
    .map(file => file.sizeBytes!);
  if (sizes.length > 0) return !hasAllBytes(model.fileSize, Math.min(...sizes));
  const name = chatModelName(model);
  const weights = catalog.find(entry => entry.name === name)?.params;
  return weights !== undefined && model.fileSize < weights * 1e9 * SMALLEST_BYTES_PER_WEIGHT;
}
