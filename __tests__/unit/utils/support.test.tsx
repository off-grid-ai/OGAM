import React from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { Alert, Clipboard, Linking, Modal } from 'react-native';
import { ChoiceSheetHost } from '../../../src/components/ChoiceSheet';
import { contactSupport, openSupportSlack, SUPPORT_EMAIL } from '../../../src/utils/support';
import { SLACK_INVITE_URL } from '../../../src/utils/sharePrompt';

/** Ask, then answer the "Talk to us" sheet the way a person does: tap a row, or tap outside it. */
async function contactAnd(tap: 'Join our community' | 'Email us' | 'outside', message: Parameters<typeof contactSupport>[0]) {
  const view = render(<ChoiceSheetHost />);
  let sent!: Promise<void>;
  act(() => { sent = contactSupport(message); });
  expect(view.getByText('Talk to us')).toBeTruthy();
  expect(view.queryByText('Cancel')).toBeNull();
  if (tap === 'outside') fireEvent(view.UNSAFE_getByType(Modal), 'requestClose');
  else fireEvent.press(view.getByText(tap));
  await act(async () => { await sent; });
  await waitFor(() => expect(view.queryByText('Talk to us')).toBeNull());
}

/** Slack's one-button "Your details are copied" note. */
const openSlackFromNote = () =>
  jest.spyOn(Alert, 'alert').mockImplementation((_title, _msg, buttons) => {
    buttons?.find(b => b.text === 'Open Slack')?.onPress?.();
  });

describe('support', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('offers Slack and email, and Slack opens our invite with the details copied', async () => {
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined as never);
    const copy = jest.spyOn(Clipboard, 'setString').mockImplementation(() => undefined);
    openSlackFromNote();

    await contactAnd('Join our community', { subject: 'S', intro: 'Hi', details: 'Off Grid AI v1.2.3' });

    expect(copy).toHaveBeenCalledWith('Off Grid AI v1.2.3');
    expect(openURL).toHaveBeenCalledWith(SLACK_INVITE_URL);
  });

  it('email opens a mail to support with the subject, the message and the details', async () => {
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined as never);
    await contactAnd('Email us', { subject: '[Idea] X', intro: 'Hi', details: 'RAM: 8 GB' });

    const url = openURL.mock.calls[0]?.[0] ?? '';
    expect(url).toContain(`mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent('[Idea] X')}`);
    expect(decodeURIComponent(url)).toContain('RAM: 8 GB');
  });

  it('closing the sheet does nothing', async () => {
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined as never);
    await contactAnd('outside', { subject: 'S', intro: 'Hi' });

    expect(openURL).not.toHaveBeenCalled();
  });

  it('shows the invite link when the device cannot open Slack', async () => {
    jest.spyOn(Linking, 'openURL').mockRejectedValue(new Error('no browser'));
    const alert = jest.spyOn(Alert, 'alert');

    await openSupportSlack();

    expect(alert).toHaveBeenCalledWith('Could Not Open Slack', `Join us at ${SLACK_INVITE_URL}`, [
      { text: 'OK' },
    ]);
  });
});
