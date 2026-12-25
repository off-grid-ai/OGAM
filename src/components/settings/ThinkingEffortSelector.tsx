/**
 * Thinking effort, in plain words, for the active model only (chat's own settings).
 *
 * Not a setting of its own: each level is the model's thinking switch plus its thinking budget, the
 * same two values the quick Thinking toggle and Thinking budget use, and the level is read back from
 * them. The levels are the ones this model takes (shared rule in @offgrid/models), and the choice is
 * kept per model (appStore.thinkingByModel).
 */
import React from 'react';
import {
  REASONING_BUDGET_AUTO,
  reasoningBudgetLabel,
  thinkingEffortOf,
  THINKING_EFFORT_HINTS,
  thinkingEffortsFor,
  type ThinkingEffort,
} from '@offgrid/models';
import { useAppStore } from '../../stores';
import { useThinkingSupport } from '../../hooks/useThinkingSupport';
import { SegmentedRow } from './segmentedRow';
import { thinkingBudgetSteps } from './textGenAdvancedSections';


export const ThinkingEffortSelector: React.FC = () => {
  const thinking = useAppStore(s => s.settings.thinkingEnabled);
  const budget = useAppStore(s => s.settings.reasoningBudget) ?? REASONING_BUDGET_AUTO;
  const maxTokens = useAppStore(s => s.settings.maxTokens);
  const updateSettings = useAppStore(s => s.updateSettings);
  const { support, modelName, keepsAnswerRoom } = useThinkingSupport();
  const levels = thinkingEffortsFor(support, thinkingBudgetSteps(maxTokens));
  const effort = thinkingEffortOf(levels, thinking, budget);

  if (levels.length === 0) {
    return (
      <SegmentedRow<ThinkingEffort>
        label="Thinking effort"
        description={`${modelName} answers straight away; it does not think first.`}
        options={[]}
        current="off"
        onSelect={() => {}}
      />
    );
  }
  const hint = effort === 'unlimited' && keepsAnswerRoom
    ? 'thinks for as long as the reply allows, and always leaves room for the answer.'
    : effort && THINKING_EFFORT_HINTS[effort];
  return (
    <SegmentedRow<ThinkingEffort>
      label="Thinking effort"
      description={`${modelName} ${
        hint || `thinks up to ${reasoningBudgetLabel(budget)}, set in Thinking budget.`
      }`}
      options={levels.map(level => ({ id: level.effort, label: level.label }))}
      current={(effort ?? '') as ThinkingEffort}
      onSelect={id => {
        const level = levels.find(candidate => candidate.effort === id);
        if (!level) return;
        updateSettings({
          thinkingEnabled: level.thinking,
          ...(level.budget === null ? {} : { reasoningBudget: level.budget }),
        });
      }}
      testIdFor={id => `thinking-effort-${id}-button`}
    />
  );
};
