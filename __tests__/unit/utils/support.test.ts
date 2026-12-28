import { Alert, Clipboard, Linking } from 'react-native';
import { contactSupport, openSupportSlack, SUPPORT_EMAIL } from '../../../src/utils/support';
import { SLACK_INVITE_URL } from '../../../src/utils/sharePrompt';

/** The person's tap in an OS dialog: press the button with this label. */
function pick(label: string) {
  return jest.spyOn(Alert, 'alert').mockImplementation((_title, _msg, buttons) => {
    buttons?.find(b => b.text === label || b.text === 'Open Slack')?.onPress?.();
  });
}

describe('support', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('offers Slack and email, and Slack opens our invite with the details copied', async () => {
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined as never);
    const copy = jest.spyOn(Clipboard, 'setString').mockImplementation(() => undefined);
    const alert = pick('Join our Slack');

    await contactSupport({ subject: 'S', intro: 'Hi', details: 'Off Grid AI v1.2.3' });

    expect(alert.mock.calls[0]?.[2]?.map(b => b.text)).toEqual(['Join our Slack', 'Email us', 'Cancel']);
    expect(copy).toHaveBeenCalledWith('Off Grid AI v1.2.3');
    expect(openURL).toHaveBeenCalledWith(SLACK_INVITE_URL);
  });

  it('email opens a mail to support with the subject, the message and the details', async () => {
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined as never);
    pick('Email us');

    await contactSupport({ subject: '[Idea] X', intro: 'Hi', details: 'RAM: 8 GB' });

    const url = openURL.mock.calls[0]?.[0] ?? '';
    expect(url).toContain(`mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent('[Idea] X')}`);
    expect(decodeURIComponent(url)).toContain('RAM: 8 GB');
  });

  it('cancel does nothing', async () => {
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined as never);
    pick('Cancel');

    await contactSupport({ subject: 'S', intro: 'Hi' });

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
