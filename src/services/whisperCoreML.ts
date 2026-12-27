/**
 * Which chip runs a Whisper model's encoder on iOS.
 *
 * whisper.cpp can run the encoder through Core ML on the Neural Engine (ANE) when a converted
 * `ggml-<id>-encoder.mlmodelc` sits next to the model file. whisper.rn turns Core ML off whenever the GPU is on,
 * so the ANE route runs the encoder on the ANE and the decoder on the CPU; the default route keeps the whole
 * model on Metal.
 *
 * A model takes the ANE route only when it is listed in IOS_ANE_ROUTE_MODELS (measured faster on an iPhone)
 * and its encoder is on disk. On a Mac the ANE route was slower than Metal for tiny and small and only ahead for
 * base.en, so the list starts empty until the iPhone measurement says otherwise.
 */
type WhisperEncoderRoute = 'ane' | 'metal' | 'default';

export interface WhisperRouteChoice {
  route: WhisperEncoderRoute;
  /** Extra initWhisper options for this route; empty keeps whisper.rn's defaults. */
  options: { useGpu?: boolean; useCoreMLIos?: boolean };
  /** One line for the log that names the chip and why. */
  reason: string;
}

/** Models measured faster with the ANE encoder on an iPhone. Empty until that proof lands. */
export const IOS_ANE_ROUTE_MODELS: ReadonlySet<string> = new Set<string>();

const GGML_BASE = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main';

/** The converted Core ML encoder whisper.cpp looks for next to `ggml-<id>.bin`, or null for other files. */
export function coreMLEncoderPath(modelPath: string): string | null {
  return /\.bin$/.test(modelPath) ? modelPath.replace(/\.bin$/, '-encoder.mlmodelc') : null;
}

/** Where the prebuilt encoder for a catalog Whisper model is published (a zip of the .mlmodelc folder). */
export function coreMLEncoderUrl(modelId: string): string {
  return `${GGML_BASE}/ggml-${modelId}-encoder.mlmodelc.zip`;
}

/** The catalog id in a `ggml-<id>.bin` path, or null for any other file. */
export function whisperModelIdFromPath(modelPath: string): string | null {
  const m = /(?:^|\/)ggml-([^/]+?)\.bin$/.exec(modelPath);
  return m ? m[1] : null;
}

export function pickWhisperRoute(input: {
  platform: string;
  modelId: string | null;
  encoderPresent: boolean;
  aneModels?: ReadonlySet<string>;
}): WhisperRouteChoice {
  const ane = input.aneModels ?? IOS_ANE_ROUTE_MODELS;
  if (input.platform !== 'ios') {
    return { route: 'default', options: {}, reason: 'not iOS' };
  }
  if (!input.modelId || !ane.has(input.modelId)) {
    return { route: 'metal', options: {}, reason: 'Metal (this model is not measured faster on the Neural Engine)' };
  }
  if (!input.encoderPresent) {
    return { route: 'metal', options: {}, reason: 'Metal (the Core ML encoder is not downloaded)' };
  }
  return {
    route: 'ane',
    options: { useGpu: false, useCoreMLIos: true },
    reason: 'Neural Engine (Core ML encoder) + CPU decoder',
  };
}
