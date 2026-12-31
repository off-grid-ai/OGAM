import { checkEngineUpdate, startEngineUpdates, type EngineCheckOutcome, type EngineUpdateOptions } from '@ogai/react-native';
import logger from '../utils/logger';
import { useAppStore } from '../stores/appStore';
import { isLiteRTModel } from '../types';
import { modelResidencyManager } from './modelResidency';

/** Runs OGAI-E's test of a new engine on the smallest chat model here, when memory has room for it. */
async function withTestModel<T>(test: (path: string) => Promise<T>): Promise<T | undefined> {
  const [model] = useAppStore
    .getState()
    .downloadedModels.filter(m => !isLiteRTModel(m))
    .sort((a, b) => a.fileSize - b.fileSize);
  if (!model) return undefined;
  const sizeMB = Math.ceil(model.fileSize / (1024 * 1024));
  return modelResidencyManager.runExclusive('verify:engine-pack', async () => {
    const room = await modelResidencyManager.makeRoomFor({ key: 'engine-pack-test', type: 'text', modelId: model.id, sizeMB });
    return room.fits ? test(model.filePath) : undefined;
  });
}

type When = Pick<EngineUpdateOptions, 'now' | 'source'>;
const options = (when: When): EngineUpdateOptions => ({
  ...when,
  enabled: useAppStore.getState().settings.engineUpdates,
  withTestModel,
  onEvent: line => logger.log(`[Engine update] ${line}`),
});

/** After boot: OGAI-E tests an engine update that waits, and looks for a newer one once a day. */
export const startEngineUpdateChecks = (when: When = {}): Promise<void> => startEngineUpdates(options(when));

/** Settings → Engine updates → Check now. */
export const checkEngineUpdateNow = (when: When = {}): Promise<EngineCheckOutcome> => checkEngineUpdate(options(when));
