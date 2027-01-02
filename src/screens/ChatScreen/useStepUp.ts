/**
 * When the chat offers a smarter model, and what its taps do. Four moments, one card: a photo is about to go to a
 * small model, the person tapped "Try this with a smarter model", they have had an answer from either starter, the
 * quick one or the everyday one (asked once, in one chat), or the smarter model has arrived. It waits while the
 * keyboard is open: the answer comes first.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Keyboard } from 'react-native';
import type { SmarterReason } from '../../components/SmarterModelCard';
import { useKeyboardVisible } from '../../hooks/useKeyboardVisible';
import { useSmarterModel, type SmarterModel } from '../../hooks/useSmarterModel';
import { stepUp as reportStepUp } from '../../services/analytics/analytics';
import { answeredByWeaker } from '../../services/devicePicks';
import { useAppStore } from '../../stores/appStore';
import type { DownloadedModel, Message } from '../../types';

interface StepUpChat {
  activeModel: unknown;
  activeModelId: string | null;
  activeModelInfo: { isRemote: boolean };
  activeConversationId?: string | null;
  displayMessages: readonly unknown[];
  isStreaming: boolean;
  isThinking: boolean;
  isGeneratingForThisConversation: boolean;
}

export interface StepUp {
  smarter: SmarterModel;
  /** Why the card shows, or null while it does not. */
  reason: SmarterReason | null;
  onSwitch: () => void;
  onClose: () => void;
}

const isAnswer = (message?: Message): message is Message =>
  message?.role === 'assistant' && !message.isSystemInfo && !message.toolCalls?.length && !!message.content?.trim();

export function useStepUp(chat: StepUpChat, askAgain: (message: Message) => unknown) {
  const current = chat.activeModel as DownloadedModel | null;
  const smarter = useSmarterModel(current, chat.activeModelInfo.isRemote);
  const downloadedModels = useAppStore(s => s.downloadedModels);
  const answer = useAppStore(s => s.smarterModelAnswer);
  const setAnswer = useAppStore(s => s.setSmarterModelAnswer);
  const offerChatId = useAppStore(s => s.smarterOfferChatId);
  const setOfferChatId = useAppStore(s => s.setSmarterOfferChatId);
  const typing = useKeyboardVisible();
  const readyClosedFor = useAppStore(s => s.smarterReadyClosedFor);
  const closeReady = useAppStore(s => s.closeSmarterReady);
  const leftModelId = useAppStore(s => s.leftChatModelId);
  const [photo, setPhoto] = useState(false);
  const [photoClosed, setPhotoClosed] = useState(false);
  const [progressClosed, setProgressClosed] = useState(false);
  /** The answer they asked to have again from a smarter model. */
  const [asked, setAsked] = useState<Message | null>(null);

  // A new photo is a new question; so is another chat.
  const onPhotoAttached = useCallback((attached: boolean) => { setPhoto(attached); setPhotoClosed(false); }, []);
  useEffect(() => setAsked(null), [chat.activeConversationId]);

  const messages = chat.displayMessages as readonly Message[];
  const last = messages[messages.length - 1];
  const busy = chat.isStreaming || chat.isThinking || chat.isGeneratingForThisConversation;
  const answered = !busy && isAnswer(last) ? last : undefined;

  // The answer is asked again once the chat runs on the model just chosen, so it can never go to the old one.
  const pending = useRef<{ modelId: string; message: Message } | null>(null);
  const askAgainRef = useRef(askAgain);
  askAgainRef.current = askAgain;
  const switchTo = (message?: Message | null) => {
    const modelId = smarter?.use();
    setAsked(null);
    if (modelId && message) pending.current = { modelId, message };
  };
  useEffect(() => {
    const next = pending.current;
    if (!next || next.modelId !== chat.activeModelId) return;
    pending.current = null;
    askAgainRef.current(next.message);
  }, [chat.activeModelId]);

  // They had it and changed to this one: only their own tap on "Try this with a smarter model" brings it back.
  const justLeft = smarter?.step.kind === 'ready' && smarter.step.modelId === leftModelId;
  const offers = (): boolean => {
    if (!smarter || !answered || justLeft || typing) return false;
    // What they asked for is told in any chat; an offer is made in one.
    if (answer !== 'yes' && offerChatId && offerChatId !== chat.activeConversationId) return false;
    if (smarter.step.kind === 'ready') {
      // Someone on an everyday model with a smarter one beside it chose that, unless they took the offer here.
      const chosen = smarter.current.level !== 'quick' && answer !== 'yes';
      return !chosen && readyClosedFor !== smarter.step.modelId;
    }
    if (smarter.step.kind === 'coming') return answer === 'yes' && !progressClosed;
    return answer === null;
  };
  let reason: SmarterReason | null = null;
  if (smarter && photo && !photoClosed && !justLeft && smarter.current.level === 'quick') reason = 'photo';
  else if (smarter && asked && !typing) reason = 'asked';
  else if (offers()) reason = 'offer';
  const offeredIn = reason === 'offer' && !offerChatId ? chat.activeConversationId : null;
  useEffect(() => { if (offeredIn) setOfferChatId(offeredIn); }, [offeredIn, setOfferChatId]);

  const onClose = () => {
    if (reason === 'photo') { setPhotoClosed(true); return; }
    setAsked(null);
    if (smarter?.step.kind === 'ready') closeReady(smarter.step.modelId);
    else if (smarter?.step.kind === 'coming') setProgressClosed(true);
    else setAnswer('no');
  };
  // A finished reply keeps the handler it was drawn with, so the tap reads what is true now, not then.
  const trySmarterRef = useRef<(message: Message) => void>(() => undefined);
  // They switched after a small model answered: the model in use now is already the smarter one, so it answers.
  const fromWeaker = (message?: Message): boolean => !!message && !!current && !chat.activeModelInfo.isRemote
    && answeredByWeaker(message.generationMeta?.modelName, current, downloadedModels);
  trySmarterRef.current = message => {
    if (fromWeaker(message)) askAgain(message);
    else if (smarter?.step.kind === 'ready') {
      reportStepUp('asked', 'switch', smarter.current.level);
      switchTo(message);
    }
    else { Keyboard.dismiss(); setAsked(message); }
  };
  const onTrySmarter = useCallback((message: Message) => trySmarterRef.current(message), []);
  const stepUp: StepUp | null = smarter && {
    smarter, reason, onClose,
    onSwitch: () => switchTo(reason === 'photo' || asked?.id !== answered?.id ? null : asked),
  };
  return {
    stepUp,
    onPhotoAttached,
    /** The reply that carries "Try this with a smarter model": the newest answer, while no card says the same. */
    trySmarterId: (smarter && !reason) || fromWeaker(answered) ? answered?.id : undefined,
    onTrySmarter,
  };
}
