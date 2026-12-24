import { NativeModules } from 'react-native';
import RNFS from 'react-native-fs';
import { useAppStore } from '../stores';
import { isLiteRTModel } from '../types';
import logger from '../utils/logger';
import { remoteServerManager } from './remoteServerManager';
import { listDownloadedModels } from './whisperModelFiles';

/**
 * The one engine API running inside this app (Android EngineHost). The app reaches it like any other server, at an
 * address and key that are new on every start. Builds without the engines have no such server.
 */
export const BUILT_IN_ENGINE_ID = 'this-phone';

interface EngineHost {
  isAvailable(): Promise<boolean>;
  start(modelsJson: string): Promise<{ url: string; key: string }>;
}

/** One entry of Lemonade's user_models.json. */
interface EngineModel {
  recipe: 'llamacpp' | 'whispercpp' | 'sd-cpp';
  source: 'local_path';
  labels: string[];
  suggested: true;
  checkpoint?: string;
  checkpoints?: Record<string, string>;
  recipe_options?: Record<string, string | number>;
}

/** Model ids are part of the API's addresses, so they keep to plain characters. */
const engineId = (name: string) => name.replace(/[^\w.-]+/g, '-');

/** What this phone has for the engine: chat and speech files the app downloaded, and packs listed in engine-models. */
async function engineModels(): Promise<Record<string, EngineModel>> {
  const models: Record<string, EngineModel> = {};
  for (const model of useAppStore.getState().downloadedModels) {
    if (isLiteRTModel(model)) continue;
    models[engineId(model.name)] = {
      recipe: 'llamacpp', source: 'local_path', suggested: true,
      labels: model.mmProjPath ? ['custom', 'vision'] : ['custom'],
      checkpoints: { main: model.filePath, ...(model.mmProjPath ? { mmproj: model.mmProjPath } : {}) },
    };
  }
  for (const file of await listDownloadedModels()) {
    if (!file.fileName.endsWith('.bin')) continue;
    models[engineId(`whisper-${file.modelId}`)] = {
      recipe: 'whispercpp', source: 'local_path', suggested: true,
      labels: ['custom', 'transcription'], checkpoint: file.filePath,
    };
  }
  const packs = `${RNFS.DocumentDirectoryPath}/engine-models/models.json`;
  if (await RNFS.exists(packs)) Object.assign(models, JSON.parse(await RNFS.readFile(packs, 'utf8')));
  return models;
}

/** Starts the engine and points its server record at the new address. Call before remote providers are set up. */
export async function startBuiltInEngine(): Promise<void> {
  const host = NativeModules.EngineHost as EngineHost | undefined;
  if (!host || !(await host.isAvailable())) return;
  const models = await engineModels();
  const { url, key } = await host.start(JSON.stringify(models));
  const endpoint = url.replace(/\/api\/v1$/, '');
  if (remoteServerManager.getServer(BUILT_IN_ENGINE_ID)) {
    await remoteServerManager.updateServer(BUILT_IN_ENGINE_ID, { endpoint, apiKey: key });
  } else {
    await remoteServerManager.addServer(
      { name: 'This phone', endpoint, apiKey: key, providerType: 'openai-compatible' },
      BUILT_IN_ENGINE_ID,
    );
  }
  // Reads the model list again, so a model added since the last start is offered under its type.
  await remoteServerManager.testConnection(BUILT_IN_ENGINE_ID);
  logger.log('[BuiltInEngine] ready with', Object.keys(models).length, 'models');
}
