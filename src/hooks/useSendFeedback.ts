import RNFS from 'react-native-fs';
import { hardwareService } from '../services';
import { useAppStore, useRemoteServerStore } from '../stores';
import { appBuildLabel, appVersion } from '../utils/appVersion';
import { contactSupport } from '../utils/support';

/** Send feedback: opens Slack or email with this phone's details filled in. */
export function useSendFeedback(): () => Promise<void> {
  const deviceInfo = useAppStore(s => s.deviceInfo);
  return async () => {
    const { downloadedModels, activeModelId } = useAppStore.getState();
    const { activeServerId } = useRemoteServerStore.getState();

    const fsInfo = await RNFS.getFSInfo();

    const ramGB = hardwareService.getTotalMemoryGB().toFixed(1);
    const tier = hardwareService.getDeviceTier();
    const freeGB = (fsInfo.freeSpace / (1024 * 1024 * 1024)).toFixed(1);
    const activeModel = downloadedModels.find(m => m.id === activeModelId);
    const modelLine = activeModel ? activeModel.fileName : 'None';
    const remoteServer = activeServerId ? 'Yes' : 'No';
    const deviceLine = deviceInfo
      ? `Device: ${deviceInfo.deviceModel} (${deviceInfo.systemName} ${deviceInfo.systemVersion})`
      : 'Device: Unknown';

    const details =
      `Off Grid AI v${appVersion()}\n` +
      `App: ${appBuildLabel()}\n` +
      `${deviceLine}\n` +
      `RAM: ${ramGB} GB · Tier: ${tier}\n` +
      `Model: ${modelLine}\n` +
      `Free storage: ${freeGB} GB\n` +
      `Remote server: ${remoteServer}`;
    await contactSupport({
      subject: `[Feedback] Off Grid AI v${appVersion()}`,
      intro: 'Hi,\n\n[Describe your feedback or issue here]',
      details,
    });
  };
}
