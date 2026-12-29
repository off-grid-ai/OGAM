/**
 * SegmentedRow: each segment's label stays on one centered line. A long label ("Aggressive") broke
 * mid-word on Android's wider metrics; now it shrinks a little to fit instead of wrapping.
 *
 * The component and the real theme run as they ship; nothing of ours is mocked.
 */
import React from 'react';
import { Platform, StyleSheet } from 'react-native';
import { render, fireEvent } from '@testing-library/react-native';
import { SegmentedRow } from '../../../src/components/settings/segmentedRow';

const OPTIONS = [
  { id: 'off', label: 'Off' },
  { id: 'balanced', label: 'Balanced' },
  { id: 'aggressive', label: 'Aggressive' },
] as const;

function Row({ onSelect = () => undefined }: { onSelect?: (id: string) => void }) {
  return (
    <SegmentedRow
      label="Memory"
      description="How hard the app frees memory."
      options={[...OPTIONS]}
      current="balanced"
      onSelect={onSelect}
      testIdFor={id => `memory-${id}`}
    />
  );
}

describe('SegmentedRow', () => {
  it('draws every label on one centered line, shrinking a long one to fit', () => {
    const { getByText } = render(<Row />);
    for (const { label } of OPTIONS) {
      const text = getByText(label);
      expect(text.props.numberOfLines).toBe(1);
      expect(text.props.adjustsFontSizeToFit).toBe(true);
      expect(text.props.minimumFontScale).toBe(0.8);
      // It fits the button's width, not its own: iOS shrank "Off" to 4 points against its own width.
      expect(StyleSheet.flatten(text.props.style)).toMatchObject({ textAlign: 'center', alignSelf: 'stretch' });
      // And it is taller than its line: a box a third of a point short drew "Off" at 4 points (iPhone, 28 Dec 2026).
      const { lineHeight, minHeight } = StyleSheet.flatten(text.props.style);
      expect(minHeight).toBeGreaterThanOrEqual(lineHeight + 1);
    }
  });

  // The iPhone's extra height grew Android's buttons and left "Manual" and "5s" at the top of them (Nord 5, 28 Dec 2026).
  it('adds no height above the line on Android, where the label then sits off centre', () => {
    const os = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, get: () => 'android' });
    try {
      const { getByText } = render(<Row />);
      expect(StyleSheet.flatten(getByText('Off').props.style).minHeight).toBeUndefined();
    } finally {
      Object.defineProperty(Platform, 'OS', { configurable: true, get: () => os });
    }
  });

  it('a pressed segment selects its option', () => {
    let picked = '';
    const { getByTestId } = render(<Row onSelect={id => { picked = id; }} />);
    fireEvent.press(getByTestId('memory-aggressive'));
    expect(picked).toBe('aggressive');
  });
});
