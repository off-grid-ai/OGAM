/**
 * ModelsManagerSheet — the bottom sheet with four drill-in rows
 * (Text/Image/Voice/Speech) + Eject. Tapping a row opens that type's picker.
 */
import React from 'react';
import { render, fireEvent } from '@testing-library/react-native';



import { ModelsManagerSheet } from '../../../src/components/models/ModelsManagerSheet';

const labels = { text: 'Qwen3.5', image: '—', video: '—', voice: 'Kokoro', speech: 'Base' };
const baseProps = {
  visible: true,
  onClose: jest.fn(),
  labels,
  loadingState: { isLoading: false },
  isEjecting: false,
  hasActiveModel: true,
  onOpenRow: jest.fn(),
  onEject: jest.fn(),
};

describe('ModelsManagerSheet', () => {
  it('renders a row per model type', () => {
    const { getByTestId } = render(<ModelsManagerSheet {...baseProps} />);
    ['text', 'image', 'voice', 'speech'].forEach((t) => expect(getByTestId(`models-row-${t}`)).toBeTruthy());
  });

  it('opens the picker for a tapped row', () => {
    const onOpenRow = jest.fn();
    const { getByTestId } = render(<ModelsManagerSheet {...baseProps} onOpenRow={onOpenRow} />);
    fireEvent.press(getByTestId('models-row-voice'));
    expect(onOpenRow).toHaveBeenCalledWith('voice');
  });

  it('shows Eject All only when a model is active', () => {
    const { queryByText, rerender } = render(<ModelsManagerSheet {...baseProps} hasActiveModel />);
    expect(queryByText('Eject all models')).toBeTruthy();
    rerender(<ModelsManagerSheet {...baseProps} hasActiveModel={false} />);
    expect(queryByText('Eject all models')).toBeNull();
  });

  it('a kind with none chosen says how many are downloaded; a chosen kind names its model', () => {
    const { getByTestId } = render(
      <ModelsManagerSheet {...baseProps} counts={{ text: 3, image: 2, video: 0 }} />,
    );
    const { within } = require('@testing-library/react-native');
    expect(within(getByTestId('models-row-text')).getByText('Qwen3.5')).toBeTruthy();
    expect(within(getByTestId('models-row-image')).getByText('2 downloaded')).toBeTruthy();
    expect(within(getByTestId('models-row-video')).getByText('—')).toBeTruthy();
  });
});
