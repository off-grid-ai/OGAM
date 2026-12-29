/**
 * The picture in the media sheet. Before there is a preview it shows a placeholder; then the preview takes its
 * place (device, 2026-07-16: both showed). The preview has not been checked yet, so it is blurred.
 */
import React from 'react';
import { render } from '@testing-library/react-native';
import { ImageJobRow } from '../../../src/components/MediaJobs/ImageJobRow';
import { nextPace } from '../../../src/components/MediaJobs/useMediaJobs';
import { UNCHECKED_PREVIEW_BLUR_RADIUS } from '../../../src/services/contentSafety';

const row = (previewPath: string | null, remainingMs: number | null = null) =>
  render(
    <ImageJobRow
      remainingMs={remainingMs}
      state={{
        phase: 'generating', isGenerating: true, progress: { step: 7, totalSteps: 8 }, status: 'Refining image',
        previewPath, prompt: 'a red bicycle', conversationId: null, messageId: null, error: null, result: null,
      }}
    />,
  );

it('shows the placeholder, the words and the step before a preview exists', () => {
  const view = row(null);
  expect(view.queryByTestId('image-progress-placeholder-icon')).not.toBeNull();
  expect(view.getByTestId('image-job-prompt')).toHaveTextContent('a red bicycle');
  expect(view.getByText('7/8')).toBeTruthy();
  expect(view.queryByTestId('image-job-time-left')).toBeNull();
});

it('shows the preview blurred, in place of the placeholder', () => {
  const view = row('file:///tmp/preview.png');
  expect(view.queryByTestId('image-progress-placeholder-icon')).toBeNull();
  const preview = view.getByTestId('image-job-preview');
  expect(preview.props.source).toEqual({ uri: 'file:///tmp/preview.png' });
  expect(preview.props.blurRadius).toBe(UNCHECKED_PREVIEW_BLUR_RADIUS);
  expect(UNCHECKED_PREVIEW_BLUR_RADIUS).toBeGreaterThanOrEqual(20);
});

it.each([[20_000, 'Less than a minute left'], [130_000, 'About 2 min left']])('%s ms left reads as %s', (ms, words) => {
  expect(row(null, ms).getByTestId('image-job-time-left')).toHaveTextContent(words);
});

it('counts the pace from the first step on, which also loads the model', () => {
  const step = (n: number) => ({ step: n, totalSteps: 10 });
  let pace = nextPace(null, step(1), 50_000);
  pace = nextPace(pace, step(2), 53_000);
  expect(pace!.remainingMs).toBeNull();
  pace = nextPace(pace, step(3), 56_000);
  expect(pace!.remainingMs).toBe(21_000);
  // The next picture starts its own count.
  expect(nextPace(pace, step(1), 90_000)!.remainingMs).toBeNull();
  expect(nextPace(pace, null, 90_000)).toBeNull();
});
