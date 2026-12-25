/**
 * QuickSettingsPopover Tests
 *
 * Covers the chat quick-settings menu rows that recently changed:
 * - The "Tools" row is a neutral utility count (its icon must NOT turn green/primary
 *   when tools are enabled).
 * - The "Pro Tools" row (formerly "MCP") uses a package icon and shows a count badge
 *   for whatever is active across pro tools + MCP, hidden when nothing is active.
 * - Tools and Connectors each end in a chevron: both open another screen.
 */

import React from 'react';
import { Dimensions, StyleSheet } from 'react-native';
import { render, fireEvent, within } from '@testing-library/react-native';
import { QuickSettingsPopover } from '../../../src/components/ChatInput/Popovers';
import { useAppStore } from '../../../src/stores';
import { getTheme } from '../../../src/theme';

/** The palette the component is actually given, read from the real theme rather than invented here. */
const COLORS = getTheme('light').colors;

jest.mock('react-native-vector-icons/Feather', () => {
  const { Text } = require('react-native');
  return ({ name, color }: any) => <Text testID={`feather-${name}`} style={{ color }}>{name}</Text>;
});
jest.mock('react-native-vector-icons/MaterialCommunityIcons', () => {
  const { Text } = require('react-native');
  return ({ name, color }: any) => <Text testID={`mci-${name}`} style={{ color }}>{name}</Text>;
});

const baseProps = {
  visible: true,
  onClose: jest.fn(),
  anchorY: 0,
  anchorX: 0,
  imageMode: 'auto' as const,
  onImageModeToggle: jest.fn(),
  imageModelLoaded: false,
  supportsThinking: false,
  supportsToolCalling: true,
  enabledToolCount: 2,
};

describe('QuickSettingsPopover', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    // Thinking off, through the store's own action - the state a user is in before they turn it on.
    useAppStore.getState().updateSettings({ thinkingEnabled: false });
  });

  it('keeps the Tools icon neutral (not green) even when tools are enabled', () => {
    const { getByTestId } = render(<QuickSettingsPopover {...baseProps} enabledToolCount={2} />);
    const toolIcon = getByTestId('feather-tool');
    // The quiet secondary ink every row icon uses, never the primary/green accent.
    expect(toolIcon.props.style.color).toBe(COLORS.textSecondary);
    expect(toolIcon.props.style.color).not.toBe(COLORS.primary);
  });

  it('renders a Pro Tools row with a package icon and a chevron (no crown, no MCP label)', () => {
    const { getByText, queryByText, getByTestId, queryByTestId } = render(
      <QuickSettingsPopover {...baseProps} mcpToolCount={0} />,
    );
    expect(getByText('Connectors')).toBeTruthy();
    expect(queryByText('MCP')).toBeNull();
    const proRow = within(getByTestId('quick-pro-tools'));
    expect(proRow.getByTestId('feather-package')).toBeTruthy();
    expect(proRow.getByTestId('feather-chevron-right')).toBeTruthy();
    expect(queryByTestId('mci-crown')).toBeNull();
  });

  it('ends the Tools row in its enabled count and a chevron', () => {
    const { getByTestId } = render(<QuickSettingsPopover {...baseProps} enabledToolCount={2} />);
    const toolsRow = within(getByTestId('quick-tools'));
    expect(toolsRow.getByTestId('feather-chevron-right')).toBeTruthy();
    expect(toolsRow.getByText('2')).toBeTruthy();
  });

  it('shows the active count badge on Pro Tools when something is active', () => {
    const { getByText } = render(<QuickSettingsPopover {...baseProps} mcpToolCount={3} />);
    expect(getByText('3')).toBeTruthy();
  });

  it('hides the Pro Tools badge when nothing is active', () => {
    const { queryByText } = render(<QuickSettingsPopover {...baseProps} mcpToolCount={0} />);
    expect(queryByText('0')).toBeNull();
  });

  it('invokes onMcpPress when the Pro Tools row is pressed', () => {
    const onMcpPress = jest.fn();
    const { getByTestId } = render(
      <QuickSettingsPopover {...baseProps} mcpToolCount={1} onMcpPress={onMcpPress} />,
    );
    fireEvent.press(getByTestId('quick-pro-tools'));
    expect(onMcpPress).toHaveBeenCalledTimes(1);
  });

  // The Nord 5 lays out 360 wide; the gear's right edge sits at 290.
  it.each([
    ['at the gear', 70],
    ['pulled in, for a control too far left to open beside', 200],
  ])('stays wholly on a 360-wide screen: %s', (_where, anchorX) => {
    const width = jest.spyOn(Dimensions, 'get').mockReturnValue({ width: 360, height: 793, scale: 3, fontScale: 1 });
    const { getByTestId } = render(<QuickSettingsPopover {...baseProps} anchorX={anchorX} />);
    let view = getByTestId('quick-pro-tools').parent;
    while (view && StyleSheet.flatten(view.props.style)?.right === undefined) view = view.parent;
    const menu = StyleSheet.flatten(view?.props.style);
    expect(360 - menu.right - menu.width).toBeGreaterThanOrEqual(8);
    expect(menu.right).toBeGreaterThanOrEqual(8);
    width.mockRestore();
  });
});
