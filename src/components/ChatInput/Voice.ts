import type React from 'react';
import { useEffect, useRef, useState } from 'react';
import { useWhisperTranscription } from '../../hooks/useWhisperTranscription';
import { useWhisperStore, useAppStore, useRemoteServerStore } from '../../stores';
import { activeModelService } from '../../services/activeModelService';
import { audioRecorderService } from '../../services/audioRecorderService';
import { discardRecording } from '../../services/recordings';
import { whisperService, TranscriptionFailure } from '../../services/whisperService';
import { recordingController } from '../../services/recordingController';
import { useSilenceEndpoint, type SilenceEndpoint } from './useSilenceEndpoint';
import { finaliseRecording, type RecordedAudio } from './finaliseRecording';
import { useVoiceSessionDriver } from './useVoiceSessionDriver';
import { voiceSession } from '../../services/voiceSession';
import { resolveTranscription } from './transcriptionOutcome';
import { ensureWhisperForTranscription } from '../../services/ensureWhisperForTranscription';
import logger from '../../utils/logger';

/** What a recording gave: its words, or why there are none. */
interface Transcribed {
  whisperReady: boolean;
  transcript: string;
  failure?: string;
}
/** A hands-free wait nobody spoke in: there is nothing to transcribe. */
const NOBODY_SPOKE: Transcribed = { whisperReady: true, transcript: '' };

interface UseVoiceInputParams {
  conversationId?: string | null;
  interfaceMode: 'chat' | 'audio';
  onTranscript: (text: string) => void;
  onAudioAttachment?: (audio: { uri: string; format: 'wav' | 'mp3'; durationSeconds?: number; transcription?: string }) => void;
  /** Called in Audio Mode to auto-send. Includes audio info so caller can build attachment atomically. */
  onAutoSend?: (text: string, audio: { uri: string; format: 'wav' | 'mp3'; durationSeconds: number }) => void;
}

/** Stop the recorder and produce the note the person MEANT - dead air cut from both ends. The one
 *  artifact every stop path shares, so two paths cannot disagree about what a recording is. */
async function stopAndFinalise(silence: SilenceEndpoint): Promise<RecordedAudio> {
  return finaliseRecording(
    await audioRecorderService.stopRecording(),
    silence.silenceBeforeSpeech(),
    silence.silenceAfterSpeech(),
  );
}

/** Cancel the active recorder only. Session policy stays with useVoiceInput. */
function cancelActiveCapture(input: {
  isDirectRecording: boolean;
  isAudioModeRecording: boolean;
  setIsDirectRecording: (value: boolean) => void;
  setIsAudioModeRecording: (value: boolean) => void;
  stopWhisperRecording: () => void;
  clearWhisperResult: () => void;
  clearConversation: () => void;
}): void {
  if (input.isDirectRecording || input.isAudioModeRecording) {
    audioRecorderService.cancelRecording();
    if (input.isDirectRecording) input.setIsDirectRecording(false);
    else input.setIsAudioModeRecording(false);
  } else {
    input.stopWhisperRecording();
    input.clearWhisperResult();
  }
  input.clearConversation();
}

/** Build the one readiness boundary shared by realtime and file transcription. */
function createWhisperReadiness(
  downloadedModelId: string | null,
  remoteTranscriptionAvailable: boolean,
): () => Promise<boolean> {
  if (remoteTranscriptionAvailable) return async () => true;
  return () => ensureWhisperForTranscription({
    isSelectedModelLoaded: () => !!downloadedModelId &&
      whisperService.getLoadedModelPath() === whisperService.getModelPath(downloadedModelId),
    hasDownloadedModel: () => !!downloadedModelId,
    loadWhisper: () => useWhisperStore.getState().loadModel(),
    freeGenerationModels: () => activeModelService.unloadAllModels(true).then(() => {}),
  });
}

/** How long a one-line transcription notice stays in the composer. */
const NOTICE_MS = 5000;

/**
 * The latest one line about a recording: why its words are missing (nothing heard, no voice model), or
 * what stood in for the chosen model. Without it a recording that gave no words ended in silence.
 */
function useTranscriptionNotice(error: string | null): string | null {
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    setNotice(error);
    if (!error) return undefined;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [error]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = whisperService.onNotice(message => {
      setNotice(message);
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => setNotice(null), NOTICE_MS);
    });
    return () => {
      unsubscribe();
      if (timer) clearTimeout(timer);
    };
  }, []);
  return notice;
}

function useRemoteTranscriptionAvailable(): boolean {
  return useRemoteServerStore(state => {
    const server = state.servers.find(item => item.id === state.activeRemoteMediaServerIds.transcription);
    return !!server?.mediaModels?.transcription;
  });
}

/**
 * Who a stopped turn's transcript belongs to. Transcription takes seconds and the person can open
 * another chat meanwhile; the composer's callbacks then belong to that chat. A turn claims its result
 * for the chat it was recorded in, and the claim is checked right before dispatch, after every wait.
 */
function useTurnResultOwnership(
  conversationId: string | null | undefined,
  recordingConversationIdRef: React.MutableRefObject<string | null>,
) {
  const conversationIdRef = useRef<string | null>(conversationId ?? null);
  conversationIdRef.current = conversationId ?? null;
  // Bumped when a turn's result must be dropped although its chat is still open (a cancel).
  const tokenRef = useRef(0);
  return {
    /** Returns a check that holds while the turn is not cancelled and its chat is still on screen. */
    claim: (): (() => boolean) => {
      const token = tokenRef.current;
      const chat = recordingConversationIdRef.current ?? conversationIdRef.current;
      return () => tokenRef.current === token && chat === conversationIdRef.current;
    },
    invalidate: () => { tokenRef.current += 1; },
    /** A result that no longer belongs to the open chat: nothing is sent and the floor is released. */
    drop: () => {
      logger.log('[TURN] result dropped - its chat is no longer open');
      voiceSession.dispatch('nothingHeard');
      voiceSession.dispatch('nothingHeard');
    },
  };
}

export function useVoiceInput({ conversationId, interfaceMode, onTranscript, onAudioAttachment, onAutoSend }: UseVoiceInputParams) {
  const recordingConversationIdRef = useRef<string | null>(null);
  const turnResult = useTurnResultOwnership(conversationId, recordingConversationIdRef);
  const onTranscriptRef = useRef(onTranscript);
  onTranscriptRef.current = onTranscript;
  const onAudioAttachmentRef = useRef(onAudioAttachment);
  onAudioAttachmentRef.current = onAudioAttachment;
  const onAutoSendRef = useRef(onAutoSend);
  onAutoSendRef.current = onAutoSend;
  const downloadedModelId = useWhisperStore(state => state.downloadedModelId);
  const transcriptionLanguage = useWhisperStore(state => state.transcriptionLanguage);
  const remoteTranscriptionAvailable = useRemoteTranscriptionAvailable();
  const [isDirectRecording, setIsDirectRecording] = useState(false);
  const [isAudioModeRecording, setIsAudioModeRecording] = useState(false);
  /** Hands-free: the mic is open but nobody has spoken yet, so the turn has not begun. */

  const [isTranscribingFile, setIsTranscribingFile] = useState(false);
  const [directError, setDirectError] = useState<string | null>(null);

  const supportsDirectAudio = (): boolean =>
    activeModelService.supportsAudioInput() && audioRecorderService.supportsDirectAudioInput();

  // The rendered composer mode is the recording mode. Passing it in prevents the
  // Voice layout and recorder from observing two different store snapshots.
  const isInAudioInterfaceMode = (): boolean => interfaceMode === 'audio';

  // Use file-based transcription path when: Audio Mode + Whisper available + not direct audio model
  const shouldUseFilePath = (): boolean =>
    isInAudioInterfaceMode() && !!downloadedModelId && !supportsDirectAudio();

  const ensureWhisper = createWhisperReadiness(downloadedModelId, remoteTranscriptionAvailable);

  const {
    isRecording: isWhisperRecording,
    isModelLoading,
    isStartingRecording,
    isTranscribing: isWhisperTranscribing,
    partialResult,
    finalResult,
    error: whisperError,
    startRecording: startWhisperRecording,
    stopRecording: stopWhisperRecording,
    clearResult,
  } = useWhisperTranscription({
    ensureModelReady: ensureWhisper,
    // The capture closed itself (it stops at its length cap). The session must leave "listening", or every
    // later tap is refused. Dictation ends as a stop ends it; voice mode gets no reply from this, so it
    // ends the session the way an empty turn does instead of handing the floor to an assistant.
    onCaptureEnded: () => {
      logger.log('[TURN] capture ended by itself');
      if (isInAudioInterfaceMode()) {
        voiceSession.dispatch('nothingHeard');
        voiceSession.dispatch('nothingHeard');
        return;
      }
      voiceSession.dispatch('turnCaptured');
      voiceSession.dispatch('dictationFinished');
    },
  });

  const isTranscribing = isWhisperTranscribing || isTranscribingFile;
  const isRecording = isDirectRecording || isAudioModeRecording || isWhisperRecording;
  const error = directError ?? whisperError;
  const transcriptionNotice = useTranscriptionNotice(error);

  // voiceAvailable: direct audio OR whisper downloaded
  const voiceAvailable = supportsDirectAudio() || !!downloadedModelId || remoteTranscriptionAvailable;

  useVoiceSessionDriver({
    // Hands-free auto-arm is voice-mode only (a global setting leaves the session in `listen`, so
    // without this it armed the mic in a text/image chat too); tap-to-dictate via recordingController
    // is deliberately NOT gated. No silencing: a reply only plays while speaking, so the mic can't collide.
    // A reading that began over an open mic closed it; in a text chat nothing opens it again, so the
    // session must not say it listens, or the next mic tap would only "stop" a recording that isn't there.
    startTurn: afterReplay => {
      if (isInAudioInterfaceMode()) void startRef.current({ silenceAssistant: false });
      else if (afterReplay) voiceSession.dispatch('dictationFinished');
    },
  });
  const silence = useSilenceEndpoint({
    isInAudioInterfaceMode,
    // stopRef is assigned below and kept current every render, so this is never a stale closure.
    stopTurn: () => void stopRef.current(),
  });
  const listenForSilence = silence.listen;
  const stopListeningForSilence = silence.stop;

  const startRecording = async (opts: { silenceAssistant?: boolean } = {}) => {
    // Taking the floor by TAPPING silences the assistant, as it always did. A hands-free ARM must not:
    // it opens the mic before the assistant has even started speaking, so stopping speech here killed
    // autoplay outright. Echo cancellation is what makes the overlap safe, and barge-in stops the
    // assistant on actual detected speech instead - which is the honest trigger for it.
    const { silenceAssistant = true } = opts;
    // The session decides whether a mic may be open. Nothing else needs asking.
    if (!voiceSession.micShouldBeOpen()) {
      logger.log('[TURN] start refused - session is not listening');
      return;
    }
    logger.log(
      `[TURN] start (${silenceAssistant ? 'tapped' : 'hands-free arm'}) direct=${supportsDirectAudio()} file=${shouldUseFilePath()}`,
    );
    recordingConversationIdRef.current = conversationId || null;
    setDirectError(null);

    if (supportsDirectAudio() || remoteTranscriptionAvailable) {
      try {
        setIsDirectRecording(true);
        await audioRecorderService.startRecording();
        listenForSilence();
      } catch (err) {
        setIsDirectRecording(false);
        const msg = err instanceof Error ? err.message : 'Recording failed';
        logger.error('[Voice] Direct audio recording error:', err);
        setDirectError(msg);
      }
      return;
    }

    if (shouldUseFilePath()) {
      try {
        setIsAudioModeRecording(true);
        await audioRecorderService.startRecording();
        listenForSilence();
      } catch (err) {
        setIsAudioModeRecording(false);
        const msg = err instanceof Error ? err.message : 'Recording failed';
        logger.error('[Voice] Audio mode recording error:', err);
        setDirectError(msg);
      }
      return;
    }

    // The whisper path drives its own recorder, so this turn's token would otherwise be held by a
    // mic this code never opened.
    await startWhisperRecording();
  };

  /** Tell the person nothing was heard. Each strike is one empty-turn verdict for the session. */
  const reportNothingHeard = (message: string, strikes: number) => {
    for (let i = 0; i < strikes; i++) voiceSession.dispatch('nothingHeard');
    setDirectError(message);
    setTimeout(() => setDirectError(null), NOTICE_MS);
  };

  // Transcribe a just-recorded file, toggling the transcribing flag around the work.
  // whisperReady tracks whether the MODEL loaded — a throw from transcribeFile after a
  // successful load is not a load failure, so whisperReady stays true and `failure` says why.
  const transcribeRecordedFile = async (path: string, errLabel: string): Promise<Transcribed> => {
    let whisperReady = false;
    let transcript = '';
    let failure: string | undefined;
    if (downloadedModelId || remoteTranscriptionAvailable) {
      setIsTranscribingFile(true);
      try {
        whisperReady = await ensureWhisper();
        if (whisperReady) transcript = await whisperService.transcribeFile(path, { language: transcriptionLanguage });
      } catch (err) {
        logger.error(errLabel, err);
        failure = err instanceof TranscriptionFailure ? err.message : "Couldn't turn that into words, try again";
      }
      setIsTranscribingFile(false);
    }
    return { whisperReady, transcript, failure };
  };

  // Direct-audio model: after stopping, transcribe and either auto-send (Audio Mode) or
  // attach the transcript (Chat mode). In ANY mode we send a TRANSCRIPT, never raw audio.
  const stopDirectRecording = async () => {
    try {
      const { path, durationSeconds } = await stopAndFinalise(silence);
      setIsDirectRecording(false);
      // Only a voice note keeps its file: the chat plays it.
      let isVoiceNote = false;
      if (!recordingConversationIdRef.current || recordingConversationIdRef.current === conversationId) {
        const stillOwned = turnResult.claim();
        const format = audioRecorderService.getFormat();
        // In Audio Mode, transcribe FIRST, then auto-send with the text.
        // Sending audio with EMPTY text made the intent router classify on "" — so a
        // voice request like "draw a dog" always routed to the text model (image gen
        // needs the transcribed prompt, which never reached routing). We still attach
        // the audio so multimodal text models get the original speech; the text is what
        // lets routing pick image vs text.
        // CHAT mode: STT is dictation-into-the-input-box on EVERY engine — the SAME behavior a non-audio
        // (llama) model's hold-to-talk has. Transcribe the recording and drop the text into the composer
        // for the user to review/edit/send; do NOT build a voice-note attachment (that was the litert-only
        // divergence). The temp recording file is transient there.
        const autoSend = !!onAutoSendRef.current && isInAudioInterfaceMode();
        const { whisperReady, transcript, failure } = silence.endedUnheard()
          ? NOBODY_SPOKE
          : await transcribeRecordedFile(
            path,
            autoSend ? '[Voice] transcription error:' : '[Voice] chat-mode dictation transcription error:',
          );
        // NEVER dispatch an empty transcript — that misroutes to the text model.
        const outcome = resolveTranscription(whisperReady, transcript, failure);
        if (!stillOwned()) turnResult.drop();
        // Nothing to send. Hands-free must NOT re-open the mic: on device that spun - record, hear the
        // room, transcribe to nothing, arm again - three turns in eight seconds with no output. Two
        // verdicts end the session; a person tapping the mic resumes it.
        else if (!outcome.dispatch) reportNothingHeard(outcome.message, 2);
        else if (autoSend) {
          isVoiceNote = true;
          onAutoSendRef.current?.(outcome.text, { uri: path, format, durationSeconds });
        } else onTranscriptRef.current(outcome.text);
      }
      if (!isVoiceNote) await discardRecording(path);
      recordingConversationIdRef.current = null;
    } catch (err) {
      setIsDirectRecording(false);
      logger.error('[Voice] Failed to stop direct recording:', err);
    }
  };

  // Audio Mode with a Whisper model: stop, transcribe the file, then auto-send or attach.
  const stopAudioModeRecording = async () => {
    try {
      const { path, durationSeconds } = await stopAndFinalise(silence);
      setIsAudioModeRecording(false);
      if (recordingConversationIdRef.current && recordingConversationIdRef.current !== conversationId) {
        recordingConversationIdRef.current = null;
        await discardRecording(path);
        return;
      }
      const stillOwned = turnResult.claim();
      const { whisperReady, transcript, failure } = silence.endedUnheard()
        ? NOBODY_SPOKE
        : await transcribeRecordedFile(path, '[Voice] File transcription error:');
      recordingConversationIdRef.current = null;
      // NEVER dispatch an empty transcript — that misroutes to the text model.
      const outcome = resolveTranscription(whisperReady, transcript, failure);
      if (!stillOwned()) {
        turnResult.drop();
        await discardRecording(path);
      } else if (!outcome.dispatch) {
        reportNothingHeard(outcome.message, 1);
        await discardRecording(path);
      } else if (onAutoSendRef.current) {
        onAutoSendRef.current(outcome.text, { uri: path, format: 'wav', durationSeconds });
      } else {
        onAudioAttachmentRef.current?.({ uri: path, format: 'wav', durationSeconds, transcription: outcome.text });
        onTranscriptRef.current(outcome.text);
      }
    } catch (err) {
      setIsAudioModeRecording(false);
      setIsTranscribingFile(false);
      logger.error('[Voice] Failed to stop audio mode recording:', err);
    }
  };

  const stopRecording = async () => {
    // The ONE place that learns how this turn ended, because every path - button, silence, cancel -
    // arrives here. A stop that silence did not cause is a deliberate one, and it suspends hands-free
    // until the person taps for the floor again.
    logger.log('[TURN] stop requested');
    const isChatDictation = !isInAudioInterfaceMode();
    // The person's turn is over and there is audio to work on, so the assistant takes the floor now -
    // before any reply exists. That is what keeps the mic shut while it transcribes and thinks.
    voiceSession.dispatch('turnCaptured');
    // Released on EVERY stop path, so a mic that closed can never keep the floor.
    stopListeningForSilence();
    try {
      if (isDirectRecording) {
        await stopDirectRecording();
        return;
      }

      if (isAudioModeRecording) {
        await stopAudioModeRecording();
        return;
      }

      await stopWhisperRecording();
    } finally {
      // Chat dictation only edits the draft. It does not start an assistant turn,
      // so report its own lifecycle event instead of borrowing Voice-mode reset.
      if (isChatDictation) voiceSession.dispatch('dictationFinished');
    }
  };

  const cancelRecording = () => {
    const isReplayCancellation = !!voiceSession.current().replayReturnsTo;
    stopListeningForSilence();
    try {
      cancelActiveCapture({
        isDirectRecording,
        isAudioModeRecording,
        setIsDirectRecording,
        setIsAudioModeRecording,
        stopWhisperRecording,
        clearWhisperResult: clearResult,
        clearConversation: () => { recordingConversationIdRef.current = null; turnResult.invalidate(); },
      });
    } finally {
      // A user cancellation ends the manual turn. A replay cancellation is
      // different: replayStarted already owns the floor and replayEnded returns it.
      if (!isReplayCancellation) voiceSession.dispatch('dictationFinished');
    }
  };

  // Register this recorder's concrete intents with the single recording-controller
  // owner, and report phase transitions to it (the controller is the one source of
  // truth every mic reads). Stable wrappers call the latest closures via refs so
  // re-registration isn't needed each render.
  const isTranscribingRef = useRef(isTranscribing);
  isTranscribingRef.current = isTranscribing;
  const startRef = useRef(startRecording);
  startRef.current = startRecording;
  const stopRef = useRef(stopRecording);
  stopRef.current = stopRecording;
  const cancelRef = useRef(cancelRecording);
  cancelRef.current = cancelRecording;
  useEffect(() => {
    return recordingController.registerHandlers({
      start: () => startRef.current(),
      stop: () => {
        // In hands-free there was no tap to start, so the stop button means STOP THE SESSION - and a
        // user-induced stop never returns to listening on its own. In the tapped modes the same button
        // is how a person ends their question, so it just hands the floor over and the answer follows.
        if ((useAppStore.getState().settings.voiceTurnMode ?? 'silence') === 'handsfree') {
          voiceSession.dispatch('userStop');
        }
        stopRef.current();
      },
      cancel: () => cancelRef.current(),
    });
  }, []);



  // Switching chats discards a finished whisper result from the old chat. The recording keeps its
  // chat: forgetting it here made a stop that ran after the switch treat the turn as unowned and
  // deliver the old chat's transcript into the new one. The stop and finalResult paths release it.
  useEffect(() => {
    if (recordingConversationIdRef.current && recordingConversationIdRef.current !== conversationId) {
      clearResult();
    }
  }, [conversationId, clearResult]);

  useEffect(() => {
    if (finalResult) {
      if (!recordingConversationIdRef.current || recordingConversationIdRef.current === conversationId) {
        onTranscriptRef.current(finalResult);
      }
      clearResult();
      recordingConversationIdRef.current = null;
    }
  }, [finalResult, clearResult, conversationId]);

  return {
    isRecording,
    isAwaitingSpeech: silence.isAwaitingSpeech,
    isModelLoading,
    isStartingRecording,
    isTranscribing,
    partialResult,
    error,
    transcriptionNotice,
    voiceAvailable,
    // INTENTS, not mechanics: the controller's registered handlers own the session decisions
    // (userStart out of stopped, userStop on a deliberate hands-free stop). Handing out the raw
    // closures let the stop button bypass that - the stop read as a captured turn and re-armed.
    startRecording: () => recordingController.start(),
    stopRecording: () => recordingController.stop(),
    cancelRecording: () => recordingController.cancel(),
    clearResult,
    /** True when model accepts audio directly (no Whisper needed) */
    isDirectAudioMode: supportsDirectAudio(),
    /** True when recording in Audio Mode for file-based transcription */
    isAudioModeRecording,
  };
}
