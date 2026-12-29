import { useWhisperStore } from '../stores/whisperStore';
import { WHISPER_MODELS } from '../services/whisperService';
import { findTranscriptionModel } from '../services/whisperModels';
import { useWithRemoteCatalog } from '../stores/modelCatalogStore';
import { selectedRemoteModelName } from '../services/remoteModelSelection';
import { useRemoteServerStore } from '../stores/remoteServerStore';
import { useUiModeStore } from '../stores/uiModeStore';

export const NO_TRANSCRIPTION_MODEL_LABEL = 'No model selected. Tap to choose.';
export const NO_VOICE_MODEL_LABEL = 'No voice selected. Tap to choose.';

/** Where a speech model runs, in the words every model row uses: this phone, or the named server. */
const ON_THIS_PHONE = 'On this phone';
const runsOnLabel = (serverName: string | null | undefined): string =>
  serverName ? `On ${serverName}` : ON_THIS_PHONE;

/**
 * One projection of the selected STT model for every settings surface. The
 * Whisper store owns the selection. Views only decide how to present it and
 * when to open the shared picker.
 */
export function useTranscriptionModelSetting(): {
  modelId: string | null;
  modelName: string | null;
  isRemote: boolean;
  /** "On this phone" or "On <server>": the processor the person chose by choosing the model. */
  runsOn: string;
} {
  const modelId = useWhisperStore(state => state.downloadedModelId);
  const whisperModels = useWithRemoteCatalog('transcription', WHISPER_MODELS);
  const activeServer = useRemoteServerStore(state =>
    state.servers.find(
      server => server.id === state.activeRemoteMediaServerIds.transcription,
    ),
  );
  const remoteModelName = selectedRemoteModelName(
    activeServer,
    'transcription',
  );
  return {
    modelId: remoteModelName
      ? activeServer?.mediaModels?.transcription ?? null
      : modelId,
    modelName:
      remoteModelName ??
      findTranscriptionModel(whisperModels, modelId)?.name ??
      null,
    isRemote: remoteModelName !== null,
    runsOn: runsOnLabel(remoteModelName ? activeServer?.name : null),
  };
}

/**
 * The same projection for the voice that reads replies aloud. A remote server's voice wins over the
 * phone's, as it does when a reply is spoken; the phone's voice is the summary Pro publishes
 * (free builds have none, so the row says nothing is chosen).
 */
export function useVoiceModelSetting(): {
  modelName: string | null;
  isRemote: boolean;
  runsOn: string;
} {
  const localVoice = useUiModeStore(state => state.voiceSummary);
  const activeServer = useRemoteServerStore(state =>
    state.servers.find(server => server.id === state.activeRemoteMediaServerIds.voice),
  );
  const remoteModelName = selectedRemoteModelName(activeServer, 'voice');
  return {
    modelName: remoteModelName ?? localVoice ?? null,
    isRemote: remoteModelName !== null,
    runsOn: runsOnLabel(remoteModelName ? activeServer?.name : null),
  };
}
