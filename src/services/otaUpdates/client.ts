import { HotUpdater } from '@hot-updater/react-native';
import logger from '../../utils/logger';
import { OTA_SOURCE, type OtaClient } from './otaUpdates';

/**
 * The one hot-updater instance. Created when this module loads (index.js imports it first), because
 * init also confirms to the native side that a freshly applied bundle launched: without that, the
 * next start would treat the bundle as crashed and roll it back.
 */
export const otaClient: OtaClient = HotUpdater.init({
  baseURL: OTA_SOURCE.baseURL,
  requestHeaders: { 'x-api-key': OTA_SOURCE.apiKey },
  onError: error => logger.warn('[OTA]', error),
});
