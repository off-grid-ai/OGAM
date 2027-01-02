/**
 * What the dark theme and a narrow card hid (Android emulator, 2027-01-02): a waiting question's icons and a sent file's
 * size were black on black, and a failed download's reason ran off the card, which cut the word Retry out of it.
 */
import React from 'react';
import { StyleSheet } from 'react-native';
import { render } from '@testing-library/react-native';
import { QueueRow } from '../../../src/components/ChatInput/Toolbar';
import { createStyles as messageStyles } from '../../../src/components/ChatMessage/styles';
import { ActiveDownloadCard } from '../../../src/screens/DownloadManagerScreen/items';
import { COLORS_DARK, SHADOWS_DARK } from '../../../src/theme/palettes';

jest.mock('react-native-vector-icons/Feather', () => 'Icon');

it('every icon of a waiting question has a colour of the theme', () => {
  const view = render(<QueueRow queue={{ items: [{ id: '1', text: 'Name one planet' }] }} />);
  const icons = view.UNSAFE_getAllByType('Icon' as never);
  expect(icons).toHaveLength(3);
  for (const icon of icons) expect((icon.props as { color?: string }).color).toMatch(/^#|^rgb/);
});

it('the size of a file someone sent uses the theme\'s own text colour', () => {
  const styles = messageStyles(COLORS_DARK, SHADOWS_DARK);
  expect(styles.documentBadgeSizeUser.color).toBe(COLORS_DARK.textMuted);
});

it('the reason a download failed wraps beside its icon', () => {
  const none = () => {};
  const view = render(
    <ActiveDownloadCard
      item={{ type: 'active', modelType: 'text', modelId: 'a/b', fileName: 'b.gguf', author: 'a', quantization: 'Q4', fileSize: 100, bytesDownloaded: 50, progress: 0.5,
        status: 'failed', reason: 'The download finished but could not be saved. Tap Retry to save it.', reasonCode: 'finalize_failed' } as never}
      onRemove={none} onRetry={none} onPause={none} onResume={none}
    />,
  );
  const reason = view.getByText(/Tap Retry to save it/);
  expect(StyleSheet.flatten(reason.props.style).flexShrink).toBe(1);
});
