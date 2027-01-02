/**
 * Function-hook seam. Pro features register plain functions against named hooks
 * during activation; core calls them when present and falls back to a no-op /
 * default when absent. Use this for behaviour (not UI — see slotRegistry for UI):
 * reading the audio interface mode, triggering speech after generation, and
 * augmenting the prompt in voice mode.
 *
 * Free builds register nothing, so callHook returns undefined and core keeps
 * its default behaviour.
 */
type HookFn = (...args: any[]) => any;

const hooks: Record<string, HookFn> = {};

export function registerHook(name: string, fn: HookFn): () => void {
  hooks[name] = fn;
  return () => {
    if (hooks[name] === fn) delete hooks[name];
  };
}

/** Whether a hook is registered (Pro features present and active). */
export function hasHook(name: string): boolean {
  return name in hooks;
}

/** Call a hook if registered; returns its result, or undefined when absent. */
export function callHook<R = any>(name: string, ...args: any[]): R | undefined {
  const fn = hooks[name];
  return fn ? (fn(...args) as R) : undefined;
}

export function _clearHooksForTesting(): void {
  for (const key of Object.keys(hooks)) {
    delete hooks[key];
  }
}

/** Known hook names, centralised so core and pro stay in sync. */
export const HOOKS = {
  /** Chats were deleted (ids): the document services drop what no remaining chat uses. */
  conversationsDeleted: 'chat.conversationsDeleted',
  /** () => boolean | Promise<boolean> — whether a message can be spoken with available voice files. */
  audioCanSpeak: 'audio.canSpeak',
  /** (text: string, messageId: string) => void — speak a message aloud. */
  audioSpeak: 'audio.speak',
  /** () => boolean — whether speech is playing or being generated right now. Hands-free asks before
   *  it re-opens the mic, so the assistant is never recorded as if it were the person talking. */
  audioIsSpeaking: 'audio.isSpeaking',
  /** () => void — stop speech that is running or pending, WITHOUT disturbing an idle engine. Fired at
   *  the start of a turn to kill stale playback; must stay cheap because it runs constantly. */
  audioStop: 'audio.stop',
  /** () => void — the person LEFT. Stop and tear down unconditionally: there is no warm engine worth
   *  protecting for a screen nobody is on, and a guard that reasons about flags is exactly how audio
   *  kept playing after the chat was closed. */
  audioStopForExit: 'audio.stopForExit',
  /** () => Promise<void> — Pro stops the active Desktop task started by this chat. */
  taskStopActive: 'task.stopActive',
  /** (content: string) => void — fired as the assistant message streams; pro
   *  uses it to synthesize/play speech sentence-by-sentence while generation is
   *  still in progress (no-op unless voice mode + engine ready). */
  audioOnStreamingToken: 'audio.onStreamingToken',
  /** (conversationId: string) => void — when streaming ends, speak the final
   *  assistant message if voice mode is active (pro checks mode/readiness). */
  audioOnStreamingEnd: 'audio.onStreamingEnd',
  /** () => void — app went to background: pause speech if playing. */
  audioOnAppBackground: 'audio.onAppBackground',
  /** () => void — app returned to foreground: resume paused speech. */
  audioOnAppForeground: 'audio.onAppForeground',
  /** (basePrompt: string) => string — augment the prompt when in voice mode. */
  audioAugmentPrompt: 'audio.augmentPrompt',
  /** (language: string) => void — keep the active speech voice aligned with STT. */
  audioSelectLanguage: 'audio.selectLanguage',
  /** () => Promise<Array<{ engineId: string; name: string; sizeBytes: number }>>
   *  — downloaded TTS (voice) models, surfaced in the Download Manager. */
  downloadsListVoiceModels: 'downloads.listVoiceModels',
  /** (engineId: string) => Promise<void> — delete a downloaded TTS voice model. */
  downloadsDeleteVoiceModel: 'downloads.deleteVoiceModel',
  /** () => Promise<void> — warm the active TTS engine at boot if its model is
   *  downloaded and fits the residency budget (no-op otherwise). */
  audioPreload: 'audio.preload',
  /** (mutation: SyncMutation) => void — a core data owner committed a record
   *  change. Pro records it in the state-sync op-log; free builds do nothing. */
  syncRecordLocalMutation: 'sync.recordLocalMutation',
  /** (conversationId: string) => void — a local resend/regenerate replaced the reply. Pro drops the
   *  live previews it holds for the conversation; the durable tombstone is emitted by the caller. */
  chatStreamDiscardConversation: 'chatStream.discardConversation',

  /** (mutation: KnowledgeDocumentMutation) => void — the RAG owner committed
   *  a document lifecycle change. Pro transfers or reconciles it with peers. */
  syncKnowledgeDocumentMutation: 'sync.knowledgeDocumentMutation',
  /** (listener: () => void) => () => void — knowledge-base files moving to or from a paired device
   *  changed. Pro calls it a few times a second at most; free builds register nothing. */
  syncKnowledgeTransfersSubscribe: 'sync.knowledgeTransfers.subscribe',
  /** (projectId: string) => KnowledgeDocumentTransfer[] — the project's files moving now, and the
   *  ones that failed, so the knowledge-base list can draw them. */
  syncKnowledgeTransfersSnapshot: 'sync.knowledgeTransfers.snapshot',
  /** (transfer: KnowledgeDocumentTransfer) => void — forget a failed transfer the person has read. */
  syncKnowledgeTransferDismiss: 'sync.knowledgeTransfers.dismiss',
  /** (text: string, timestamp: number) => void — core copied text locally. Pro records it through
   *  the shared clipboard owner instead of waiting for a delayed native clipboard notification. */
  clipboardRecordLocalText: 'clipboard.recordLocalText',
  /** () => Record<string, boolean> — Pro features switched on, for the daily analytics
   *  `features_snapshot` (tts, mcp_tool, sync, clipboard, meetings, browser_action). */
  analyticsProFeatures: 'analytics.proFeatures',
  /** () => Record<string, number> — Pro counts for the daily analytics `usage_snapshot`, raw (core
   *  buckets them): films, models_tts, mcp_servers, paired_devices. */
  analyticsProUsage: 'analytics.proUsage',
  /** () => GatewayVoice — the voice this phone speaks with, or why it cannot speak now. */
  audioVoice: 'audio.voice',
  /** (text: string) => Promise<{ samples: Float32Array; sampleRate: number }> — make speech with nothing played. */
  audioSynthesize: 'audio.synthesize',
  /** Video is Pro. Core asks these through `videoSeam`; free builds register none of them. */
  /** () => boolean — a video job (clip or film) is running. */
  videoIsBusy: 'video.isBusy',
  /** () => VideoJob — the clip's live state; the same object until it changes. */
  videoJob: 'video.job',
  /** (listener: () => void) => () => void — hear each change of it. */
  videoJobSubscribe: 'video.jobSubscribe',
  /** () => string | null — the chat a film is being made for now. Its shots are not clips of that chat. */
  videoFilmChat: 'video.filmChat',
  /** () => boolean — a video is running or requested for after the current reply. */
  videoHasPending: 'video.hasPending',
  /** () => Promise<void> — stop the running video and drop requested ones. */
  videoCancel: 'video.cancel',
  /** (input: { prompt: string; conversationId: string; initImagePath?: string }) => Promise<unknown>
   *  — make one clip in the chat. */
  videoGenerate: 'video.generate',
  /** () => GatewayPlace — the engine and chip this phone makes clips with. */
  videoPlace: 'video.place',
  /** (input: GatewayVideoInput) => Promise<GatewayClip | undefined> — make one clip on this phone, outside any chat. */
  videoMake: 'video.make',
  /** (conversationId: string, input: { prompt: string; film?: boolean; startImage?: 'last_image' })
   *  => void — the model asked for a clip (generate_video) or a film (make_film); start it after
   *  this reply. */
  videoDefer: 'video.defer',
  /** (conversationId: string, stopped: boolean) => Promise<void> — the reply ended; start the
   *  requested video unless the person stopped. */
  videoFinishDeferred: 'video.finishDeferred',
  /** (conversationId: string) => void — the reply failed; forget the requested video. */
  videoDiscardDeferred: 'video.discardDeferred',
  /** (text: string, target: 'plain' | 'markdown') => string — Scribe formats dictated text
   *  (spoken lists, quotes, corrections). Free builds insert the transcript as heard. */
  dictationFormat: 'dictation.format',
} as const;
