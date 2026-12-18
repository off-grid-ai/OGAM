/**
 * ModelsSummaryRow — Home's models as two controls with two jobs: the text model you talk to as a
 * selector, and a Models link that opens the manager (where every other kind has its row and picker).
 */
import React from 'react';
import { render, fireEvent } from '@testing-library/react-native';

import { ModelsSummaryRow } from '../../../src/components/models/ModelsSummaryRow';

const labels = { text: 'Qwen3.5', image: '—', video: '—', voice: 'Kokoro · Warm', speech: 'Base' };

describe('ModelsSummaryRow', () => {
  it('names the text model in use and offers Models, with no per-kind chips or counts', () => {
    const { getByText, getByTestId, queryByText, queryByTestId } = render(
      <ModelsSummaryRow labels={labels} isLoading={false} onPress={jest.fn()} />,
    );
    expect(getByText('Qwen3.5')).toBeTruthy();
    expect(getByText('Models')).toBeTruthy();
    expect(getByTestId('model-summary-text').props.accessibilityState).toEqual({ selected: true });
    ['Image', 'Video', 'Voice', 'Transcription'].forEach((t) => expect(queryByText(t)).toBeNull());
    expect(queryByTestId('model-summary-image-open')).toBeNull();
  });

  it('asks you to pick a text model when none is in use', () => {
    const { getByText, getByTestId } = render(
      <ModelsSummaryRow labels={{ ...labels, text: '—' }} isLoading={false} onPress={jest.fn()} />,
    );
    expect(getByText('Pick a text model')).toBeTruthy();
    expect(getByTestId('model-summary-text').props.accessibilityState).toEqual({ selected: false });
  });

  it('the selector opens the text picker', () => {
    const onPressType = jest.fn();
    const { getByTestId } = render(
      <ModelsSummaryRow labels={labels} isLoading={false} onPress={jest.fn()} onPressType={onPressType} />,
    );
    fireEvent.press(getByTestId('model-summary-text-open'));
    expect(onPressType).toHaveBeenCalledWith('text');
  });

  it('Models opens the manager', () => {
    const onPress = jest.fn();
    const { getByTestId } = render(<ModelsSummaryRow labels={labels} isLoading={false} onPress={onPress} />);
    fireEvent.press(getByTestId('models-summary'));
    expect(onPress).toHaveBeenCalled();
  });
});
