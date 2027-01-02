/**
 * A clip made on the paired computer shows its first frame while it is made.
 *
 * SPEC (OGAM user's view): while my computer makes a clip I described in a chat, the chat shows its
 * progress and, once the computer has one, a live preview of the clip; when the clip lands the
 * preview gives way to it.
 *
 * The real App runs. Device boundaries only: the llama.rn engine, the disk, the RAM sensor and
 * Desktop's gateway at `fetch` (its poll's `preview` and the job's /preview PNG, as Desktop serves them).
 */
jest.unmock('@react-navigation/native');

import { openMediaSheet } from '../../harness/mediaSheet';
import { closeStudioApp, launchStudioApp, makeClipInChat } from '../../harness/videoStudioApp';

afterEach(() => closeStudioApp(), 90_000);

it('shows the computer\'s live preview while the clip is made, then the clip', async () => {
  const app = await launchStudioApp();
  const { view, rtl } = app;
  app.jobs.showPreviews();
  app.jobs.hold();
  const making = makeClipInChat(app, 'a lighthouse beam sweeping the sea');
  // Its card is in the chat from the start, as for an Extend.
  const card = rtl.within(await view.findByTestId('film-card', {}, { timeout: 15_000 }));
  expect(card.getByText(/^On your (computer|Mac) · \d+ (min|h) left$/)).toBeTruthy();
  await openMediaSheet(view, rtl);
  await view.findByLabelText('Live preview of the clip', {}, { timeout: 15_000 });
  expect(view.getByTestId('video-progress')).toBeTruthy();
  expect(view.queryByTestId('chat-clip-card')).toBeNull();
  app.jobs.release();
  await making;
  await rtl.waitFor(() => expect(view.queryByLabelText('Live preview of the clip')).toBeNull());
  expect(view.getByTestId('chat-clip-card')).toBeTruthy();
  expect(view.queryByTestId('film-card')).toBeNull();
}, 60_000);

it('Cancel in the media sheet stops the clip, and the chat keeps no card for it', async () => {
  const app = await launchStudioApp();
  const { view, rtl } = app;
  app.jobs.hold();
  const making = makeClipInChat(app, 'a lighthouse beam sweeping the sea').catch(() => undefined);
  await openMediaSheet(view, rtl);
  await view.findByTestId('video-progress', {}, { timeout: 15_000 });
  rtl.fireEvent.press(view.getByTestId('video-job-cancel'));
  // While it lets go there is nothing left to cancel.
  await rtl.waitFor(() => expect(view.queryByTestId('video-job-cancel')).toBeNull());
  await rtl.waitFor(() => expect(view.queryByTestId('media-jobs-icon')).toBeNull(), { timeout: 15_000 });
  app.jobs.release();
  await making;
  expect(view.queryByTestId('chat-clip-card')).toBeNull();
  await rtl.waitFor(() => expect(view.queryByTestId('unanswered-stopped')).toHaveTextContent(/stopped/i));
}, 60_000);
