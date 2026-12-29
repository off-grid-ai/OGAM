/**
 * QuickSettingsSheet Tests
 *
 * Covers the chat quick-settings menu rows that recently changed:
 * - The "Tools" row is a neutral utility count (its icon must NOT turn green/primary
 *   when tools are enabled).
 * - The "Pro Tools" row (formerly "MCP") uses a package icon and shows a count badge
 *   for whatever is active across pro tools + MCP, hidden when nothing is active.
 * - Tools and Connectors each end in a chevron: both open another screen.
 */

import React from 'react';
import { render, fireEvent, within } from '@testing-library/react-native';
import { QuickSettingsSheet } from '../../../src/components/ChatInput/ComposerSheets';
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
  imageMode: 'auto' as const,
  onImageModeToggle: jest.fn(),
  imageModelLoaded: false,
  supportsThinking: false,
  supportsToolCalling: true,
  enabledToolCount: 2,
};

describe('QuickSettingsSheet', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    // Thinking off, through the store's own action - the state a user is in before they turn it on.
    useAppStore.getState().updateSettings({ thinkingEnabled: false });
  });

  it('keeps the Tools icon neutral (not green) even when tools are enabled', () => {
    const { getByTestId } = render(<QuickSettingsSheet {...baseProps} enabledToolCount={2} />);
    const toolIcon = getByTestId('feather-tool');
    // The quiet secondary ink every row icon uses, never the primary/green accent.
    expect(toolIcon.props.style.color).toBe(COLORS.textSecondary);
    expect(toolIcon.props.style.color).not.toBe(COLORS.primary);
  });

  it('renders a Pro Tools row with a package icon and a chevron (no crown, no MCP label)', () => {
    const { getByText, queryByText, getByTestId, queryByTestId } = render(
      <QuickSettingsSheet {...baseProps} mcpToolCount={0} />,
    );
    expect(getByText('Connectors')).toBeTruthy();
    expect(queryByText('MCP')).toBeNull();
    const proRow = within(getByTestId('quick-pro-tools'));
    expect(proRow.getByTestId('feather-package')).toBeTruthy();
    expect(proRow.getByTestId('feather-chevron-right')).toBeTruthy();
    expect(queryByTestId('mci-crown')).toBeNull();
  });

  it('ends the Tools row in its enabled count and a chevron', () => {
    const { getByTestId } = render(<QuickSettingsSheet {...baseProps} enabledToolCount={2} />);
    const toolsRow = within(getByTestId('quick-tools'));
    expect(toolsRow.getByTestId('feather-chevron-right')).toBeTruthy();
    expect(toolsRow.getByText('2')).toBeTruthy();
  });

  it('shows the active count badge on Pro Tools when something is active', () => {
    const { getByText } = render(<QuickSettingsSheet {...baseProps} mcpToolCount={3} />);
    expect(getByText('3')).toBeTruthy();
  });

  it('hides the Pro Tools badge when nothing is active', () => {
    const { queryByText } = render(<QuickSettingsSheet {...baseProps} mcpToolCount={0} />);
    expect(queryByText('0')).toBeNull();
  });

  it('invokes onMcpPress when the Pro Tools row is pressed', () => {
    const onMcpPress = jest.fn();
    const Composer = () => {
      const [visible, setVisible] = React.useState(true);
      return <QuickSettingsSheet {...baseProps} visible={visible} onClose={() => setVisible(false)} mcpToolCount={1} onMcpPress={onMcpPress} />;
    };
    const { getByTestId, queryByTestId } = render(<Composer />);
    fireEvent.press(getByTestId('quick-pro-tools'));
    expect(onMcpPress).toHaveBeenCalledTimes(1);
    expect(queryByTestId('quick-pro-tools')).toBeNull();
  });
});
