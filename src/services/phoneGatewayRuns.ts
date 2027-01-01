/**
 * The phone's Gateway beyond chat: each other type runs on the engine the app already uses for it, with the
 * model the person chose. This file finds that model, says where it runs, and turns the result into a reply;
 * the request and reply shapes are shared (@offgrid/models gateway-run).
 */
import { Platform } from 'react-native';
import RNFS from 'react-native-fs';
import { decodeAudioData } from 'react-native-audio-api';
import {
  base64FromBytes,
  gatewayEmbeddings,
  gatewayMedia,
  gatewayRanOn,
  gatewayRerank,
  readAudioInput,
  readEmbedInput,
  readImageInput,
  readRerankInput,
  readSpeechInput,
  readVideoInput,
  wavFromSamples,
  type EngineRanOn,
  type EngineRequest,
  type EngineRuntime,
  type EngineType,
  type GatewayModelEntry,
  type GatewayPlace,
  type GatewayVideoInput,
} from '@offgrid/models';
import { t } from '@offgrid/i18n';
import { HOOKS, callHook } from '../bootstrap/hookRegistry';
import { useAppStore, useRemoteServerStore } from '../stores';
import { useWhisperStore } from '../stores/whisperStore';
import type { GeneratedVideo } from '../types';
import { resolveDocumentPath } from '../utils/resolveDocumentPath';
import { activeModelService } from './activeModelService';
import { activeEmbeddingModel } from './documents/store';
import { ensureWhisperForTranscription } from './ensureWhisperForTranscription';
import { imageGenerationService } from './imageGenerationService';
import { mobileImageSizeLimit } from './imageParameterPolicy';
import { savedPlace } from './modalityBackends';
import { imageRanOn } from './ogaiEngine';
import { isQwenAsrModelId } from './qwenAsrModel';
import { embeddingService } from './rag/embedding';
import { isNpuSearchModel } from './npuSearchModel';
import { RerankTooLongError, installedReranker, rerank, rerankerLoaded } from './reranker';
import { whisperService } from './whisperService';

export type GatewayRunType = Exclude<EngineType, 'chat'>;

/** The model a type runs on here, or why this phone cannot run it now. */
type GatewayModel =
  | { id: string; name: string; loaded: boolean; place: GatewayPlace }
  | { missing: string; status?: number };

type GatewayRunReply =
  | { status: number; error: string }
  | { status: 200; json: unknown }
  | { status: 200; text: string; ranOn: EngineRanOn }
  | { status: 200; bytes: Uint8Array; contentType: string; ranOn: EngineRanOn };

/** What Pro's voice says about itself, and speaks with (HOOKS.audioSynthesize). */
export interface GatewayVoice {
  name: string;
  voice: string;
  runtime: EngineRuntime;
  loaded: boolean;
  missing: string | null;
}

/** A clip Pro's video made, and the chip its engine said it used (HOOKS.videoMake). */
export interface GatewayClip {
  clip: GeneratedVideo;
  device: EngineRanOn['device'];
}

type RunContext = { name: string; place: GatewayPlace; moved: EngineRanOn['fallback_from']; created: number };
type Runner = { model: () => GatewayModel; run: (input: EngineRequest['input'], context: RunContext) => Promise<GatewayRunReply> };

const refuse = (error: string, status = 400): GatewayRunReply => ({ status, error });
const elsewhere = (server: string | undefined): GatewayModel => ({
  missing: t('This phone sends that to {0}. Ask {0} instead, or choose a model on the phone.', server ?? t('another device')),
});
const media = (type: 'image' | 'transcription' | 'voice') => useRemoteServerStore.getState().getActiveRemoteMediaServer(type);

/** OGAI-E's own record of a run, after the chips the request asked for and did not get. */
function asRan(ran: EngineRanOn, moved: EngineRanOn['fallback_from']): EngineRanOn {
  const [first] = moved;
  return first ? { ...ran, planned: { runtime: first.runtime, device: first.device }, fallback_from: [...moved, ...ran.fallback_from] } : ran;
}

/** Where the phone's search model runs: OGAI-E's word once it is loaded, before that where it is set to load. */
function searchPlace(): GatewayPlace {
  const ran = embeddingService.ranOn();
  if (ran && ran.device !== 'unknown') return { runtime: ran.runtime, device: ran.device };
  if (embeddingService.usesNpu()) return { runtime: 'onnxruntime', device: 'hexagon' };
  if (isNpuSearchModel(activeEmbeddingModel()?.id) || savedPlace('embeddings') !== 'gpu') return { runtime: 'llama.cpp', device: 'cpu' };
  return { runtime: 'llama.cpp', device: Platform.OS === 'ios' ? 'metal' : 'opencl' };
}

const embed: Runner = {
  model: () => {
    const chosen = activeEmbeddingModel();
    if (chosen?.remote) return elsewhere(useRemoteServerStore.getState().getServerById(chosen.remote.serverId)?.name);
    return {
      id: chosen?.id ?? 'all-MiniLM-L6-v2', name: chosen?.name ?? 'all-MiniLM-L6-v2',
      loaded: embeddingService.isLoaded(), place: searchPlace(),
    };
  },
  run: async (body, { name, place, moved }) => {
    const input = readEmbedInput(body);
    if (!input.ok) return refuse(input.error);
    await embeddingService.load();
    const vectors = await embeddingService.embedBatch(input.value);
    // The NPU can refuse at load or stop partway; the CPU then answers, and the reply says so.
    const ran = embeddingService.ranOn();
    const stopped = place.device === 'hexagon' && ran?.device !== 'hexagon' ? [...moved, { ...place, reason: 'The NPU did not run it.' }] : moved;
    return { status: 200, json: gatewayEmbeddings(name, vectors, ran ? asRan(ran, stopped) : gatewayRanOn(place, stopped)) };
  },
};

const rerankRunner: Runner = {
  model: () => {
    const model = installedReranker();
    if (!model) return { missing: t('This phone has no reranking model. Download the GGUF file of bge-reranker-v2-m3, then import it in Models.') };
    return { id: model.id, name: model.name, loaded: rerankerLoaded(), place: { runtime: 'llama.cpp', device: 'cpu' } };
  },
  run: async (body, { name, place, moved }) => {
    const input = readRerankInput(body);
    if (!input.ok) return refuse(input.error);
    const model = installedReranker();
    if (!model) return refuse(t('The reranking model is gone.'), 409);
    try {
      const results = await rerank(model, input.value.query, input.value.documents);
      return { status: 200, json: gatewayRerank(name, results.slice(0, input.value.topN), gatewayRanOn(place, moved)) };
    } catch (error) {
      if (error instanceof RerankTooLongError) return refuse(error.message);
      throw error;
    }
  },
};

function activeImageModel() {
  const { activeImageModelId, downloadedImageModels } = useAppStore.getState();
  return downloadedImageModels.find(model => model.id === activeImageModelId);
}

const image: Runner = {
  model: () => {
    const server = media('image');
    if (server) return elsewhere(server.name);
    const model = activeImageModel();
    if (!model) return { missing: t('This phone has no image model chosen. Choose one in Models.') };
    // Stands in until OGAI-E has drawn: the answer carries its plan and chip (run, below).
    const place: GatewayPlace = { runtime: 'mnn', device: 'cpu' };
    return { id: model.id, name: model.name, loaded: useAppStore.getState().loadedImageModelId === model.id, place };
  },
  run: async (body, { name, place, moved, created }) => {
    const input = readImageInput(body);
    if (!input.ok) return refuse(input.error);
    const { size, prompt, negativePrompt, steps, guidance, seed } = input.value;
    const model = activeImageModel();
    const limit = model ? mobileImageSizeLimit(model) : 512;
    if (size && (size.width !== size.height || size.width > limit || size.width % 64 !== 0)) {
      return refuse(t('This phone draws square pictures up to {0}x{0}, in steps of 64.', String(limit)));
    }
    const result = await imageGenerationService.generateImage({ prompt, negativePrompt, steps, guidanceScale: guidance, seed, size: size?.width });
    if (!result) return refuse(imageGenerationService.getState().error ?? t('The picture was stopped.'), 500);
    const base64 = await RNFS.readFile(resolveDocumentPath(result.imagePath), 'base64');
    const drew = imageRanOn(result);
    return {
      status: 200,
      json: gatewayMedia({
        model: name, created, base64, mimeType: 'image/png', width: result.width, height: result.height, seed: result.seed,
        ranOn: drew ? asRan(drew, moved) : gatewayRanOn(place, moved),
      }),
    };
  },
};

const video: Runner = {
  model: () => {
    const place = callHook<GatewayPlace>(HOOKS.videoPlace);
    if (!place) return { missing: t('Video needs Off Grid AI Pro.'), status: 402 };
    const { activeVideoModelId, downloadedVideoModels } = useAppStore.getState();
    const model = downloadedVideoModels.find(({ id }) => id === activeVideoModelId) ?? downloadedVideoModels[0];
    if (!model) return { missing: t('This phone has no video model. Download one in Models.') };
    return { id: model.id, name: model.name ?? model.id, loaded: false, place };
  },
  run: async (body, { name, place, moved, created }) => {
    const input = readVideoInput(body);
    if (!input.ok) return refuse(input.error);
    const made = await callHook<Promise<GatewayClip | undefined>>(HOOKS.videoMake, input.value satisfies GatewayVideoInput);
    if (!made) return refuse(t('The clip was stopped.'), 500);
    const { clip, device } = made;
    const base64 = await RNFS.readFile(resolveDocumentPath(clip.videoPath), 'base64');
    return {
      status: 200,
      json: gatewayMedia({
        model: name, created, base64, mimeType: 'video/mp4', width: clip.width, height: clip.height, seed: clip.seed,
        ranOn: gatewayRanOn(place, moved, device),
      }),
    };
  },
};

/** Any recording the phone can decode, as the 16 kHz mono WAV the transcribers read. */
async function toTranscriberWav(base64: string, extension: string, stamp: number): Promise<string> {
  const source = `${RNFS.CachesDirectoryPath}/gateway-${stamp}.${extension}`;
  const wav = `${RNFS.CachesDirectoryPath}/gateway-${stamp}-16k.wav`;
  await RNFS.writeFile(source, base64, 'base64');
  try {
    const buffer = await decodeAudioData(`file://${source}` as unknown as ArrayBuffer, 16000);
    const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i));
    const mono = channels.length === 1 ? channels[0]
      : channels[0].map((_, at) => channels.reduce((sum, channel) => sum + channel[at], 0) / channels.length);
    await RNFS.writeFile(wav, base64FromBytes(wavFromSamples(mono, buffer.sampleRate)), 'base64');
    return wav;
  } finally {
    await RNFS.unlink(source).catch(() => undefined);
  }
}

const transcriberReady = (id: string): boolean => whisperService.getLoadedModelPath() === whisperService.getModelPath(id);

const stt: Runner = {
  model: () => {
    const server = media('transcription');
    if (server) return elsewhere(server.name);
    const id = useWhisperStore.getState().downloadedModelId;
    if (!id) return { missing: t('This phone has no transcription model. Download one in Models.') };
    const runtime = isQwenAsrModelId(id) ? 'llama.cpp' : 'whisper.cpp';
    const loaded = transcriberReady(id);
    const device = (loaded && whisperService.getDevice()) || (Platform.OS === 'ios' ? 'metal' : 'cpu');
    return { id, name: id, loaded, place: { runtime, device } };
  },
  run: async (body, { name, place, moved, created }) => {
    const input = readAudioInput(body);
    if (!input.ok) return refuse(input.error);
    const id = useWhisperStore.getState().downloadedModelId ?? '';
    let wav: string;
    try {
      wav = await toTranscriberWav(input.value.audio, input.value.extension, created);
    } catch {
      return refuse(t('This phone could not read that recording. Send it as WAV, MP3 or M4A.'));
    }
    // A transcriber that fails hands the recording to a Whisper model and says so in a notice.
    const notices: string[] = [];
    const stopListening = whisperService.onNotice(notice => notices.push(notice));
    try {
      const ready = await ensureWhisperForTranscription({
        isSelectedModelLoaded: () => transcriberReady(id),
        hasDownloadedModel: () => !!id,
        loadWhisper: () => useWhisperStore.getState().loadModel(),
        freeGenerationModels: () => activeModelService.unloadAllModels(true).then(() => undefined),
      });
      if (!ready) return refuse(t('The transcription model could not be loaded.'), 503);
      const language = input.value.language ?? useWhisperStore.getState().transcriptionLanguage;
      const text = await whisperService.transcribeFile(wav, { language });
      const [notice] = notices;
      // The chip is known only once the model is loaded.
      const device = whisperService.getDevice() ?? place.device;
      const ranOn = notice
        ? gatewayRanOn({ runtime: 'whisper.cpp', device }, [...moved, { ...place, reason: notice }])
        : gatewayRanOn({ ...place, device }, moved);
      return input.value.plainText ? { status: 200, text, ranOn } : { status: 200, json: { text, model: name, ran_on: ranOn } };
    } finally {
      stopListening();
      await RNFS.unlink(wav).catch(() => undefined);
    }
  },
};

const tts: Runner = {
  model: () => {
    const server = media('voice');
    if (server) return elsewhere(server.name);
    const voice = callHook<GatewayVoice>(HOOKS.audioVoice);
    if (!voice) return { missing: t('Speech needs Off Grid AI Pro.'), status: 402 };
    if (voice.missing) return { missing: voice.missing };
    return { id: voice.name, name: voice.name, loaded: voice.loaded, place: { runtime: voice.runtime, device: 'cpu' } };
  },
  run: async (body, { place, moved }) => {
    const input = readSpeechInput(body);
    if (!input.ok) return refuse(input.error);
    const spoken = await callHook<Promise<{ samples: Float32Array; sampleRate: number }>>(HOOKS.audioSynthesize, input.value.text);
    if (!spoken) return refuse(t('Speech needs Off Grid AI Pro.'), 402);
    return { status: 200, bytes: wavFromSamples(spoken.samples, spoken.sampleRate), contentType: 'audio/wav', ranOn: gatewayRanOn(place, moved) };
  },
};

/** A job the Gateway's API has and this phone has no model for, so it is refused in words. */
const notOnPhone: Runner = {
  model: () => ({ missing: t("This phone can't do this kind of request."), status: 501 }),
  run: async () => refuse(t("This phone can't do this kind of request."), 501),
};

export const GATEWAY_RUNNERS: Record<GatewayRunType, Runner> = {
  embed,
  rerank: rerankRunner,
  image,
  video,
  stt,
  tts,
  label: notOnPhone,
  ocr: notOnPhone,
};

/** Every type but chat this phone can run now, for the model list. */
export function gatewayRunModels(): GatewayModelEntry[] {
  return (Object.keys(GATEWAY_RUNNERS) as GatewayRunType[]).flatMap(type => {
    const model = GATEWAY_RUNNERS[type].model();
    return 'missing' in model ? [] : [{ id: model.name, type, loaded: model.loaded }];
  });
}

/** True while the phone is making a picture or a clip for the person using it. */
export function phoneIsMaking(): boolean {
  return imageGenerationService.getState().isGenerating || callHook<boolean>(HOOKS.videoIsBusy) === true;
}
