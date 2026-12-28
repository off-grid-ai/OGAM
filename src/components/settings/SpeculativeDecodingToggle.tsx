import React, { useEffect, useState } from 'react';
import { MOBILE_MTP_DRAFT_TOKENS } from '@offgrid/models';
import { useAppStore } from '../../stores';
import { SliderSetting } from '../SliderSetting';
import { SegmentedRow, type PillOption } from './segmentedRow';
import { MtpHeadDownload } from './MtpHeadDownload';
import { installedDraftHead } from '../../services/draftHeads';
import type { SpeculativeMode } from '../../types/speculative';

type Choice = 'off' | SpeculativeMode;

/**
 * Speculative decoding. Several tokens are drafted per step and verified in a single pass, so a
 * turn finishes in fewer forward passes — the win is wall-clock, not quality: verified tokens are
 * exactly the tokens the model would have produced anyway.
 *
 * N-gram drafts from text already in the chat, on any model. MTP needs a model shipped with MTP
 * draft layers (or a downloaded MTP head). Draft head shows when a DFlash or EAGLE-3 file made for
 * the model is installed beside it. It stays off by
 * default: llama.rn reprocesses the whole prompt each turn while MTP shares the KV cache, so the
 * first token gets slower on long chats. Turned on, the draft length is the one other lever.
 */
export const SpeculativeDecodingToggle: React.FC = () => {
  const { settings, updateSettings } = useAppStore();
  const modelPath = useAppStore(s => s.downloadedModels.find(m => m.id === s.activeModelId)?.filePath);
  const [hasHead, setHasHead] = useState(false);
  useEffect(() => {
    let cancelled = false;
    installedDraftHead(modelPath)
      .then(head => head !== null, () => false)
      .then(found => { if (!cancelled) setHasHead(found); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [modelPath]);
  const current: Choice = settings.speculativeDecoding ? settings.speculativeMode : 'off';
  const options: PillOption<Choice>[] = [
    { id: 'off', label: 'Off' },
    { id: 'ngram', label: 'N-gram' },
    { id: 'mtp', label: 'MTP' },
    ...(hasHead || current === 'head' ? [{ id: 'head' as const, label: 'Draft head' }] : []),
  ];
  return (
    <>
      <SegmentedRow<Choice>
        label="Speculative decoding"
        description="Same replies, sooner. N-gram works with any model, MTP with models built for it. Reloads the model."
        options={options}
        current={current}
        onSelect={(id) => updateSettings(id === 'off' ? { speculativeDecoding: false } : { speculativeDecoding: true, speculativeMode: id })}
        testIdFor={(id) => `speculative-${id === 'mtp' ? 'on' : id}-button`}
      />
      {current === 'mtp' || current === 'head' ? (
        <SliderSetting
          testID="speculative-draft-stepper"
          label="Draft tokens"
          value={settings.speculativeDraftMax || MOBILE_MTP_DRAFT_TOKENS}
          min={1} max={8} step={1}
          onChange={(v) => updateSettings({ speculativeDraftMax: v })}
        />
      ) : null}
      <MtpHeadDownload />
    </>
  );
};
