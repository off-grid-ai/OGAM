import { Alert, Clipboard, Linking } from 'react-native';
import { SLACK_INVITE_URL } from './sharePrompt';

/**
 * How people reach us: our Slack community first (fastest, and others can chime in), with email
 * for anyone who'd rather not sign up to Slack.
 */
export const SUPPORT_EMAIL = 'support@getoffgridai.co';

export type SupportChannel = 'slack' | 'email';

/** Ask Slack or email. Resolves null when the person dismisses the choice. */
export function chooseSupportChannel(): Promise<SupportChannel | null> {
  return new Promise(resolve => {
    Alert.alert(
      'Talk to us',
      'Join our Slack to chat with the team and other people using Off Grid AI, or send us an email.',
      [
        { text: 'Join our Slack', onPress: () => resolve('slack') },
        { text: 'Email us', onPress: () => resolve('email') },
        { text: 'Cancel', style: 'cancel', onPress: () => resolve(null) },
      ],
      { cancelable: true, onDismiss: () => resolve(null) },
    );
  });
}

/**
 * Open our Slack. A Slack link can't carry a message, so details (app version, device) go on the
 * clipboard first and the person pastes them in with their message.
 */
export async function openSupportSlack(details?: string): Promise<void> {
  if (details) {
    Clipboard.setString(details);
    await new Promise<void>(resolve => {
      Alert.alert(
        'Your details are copied',
        'Paste them into our Slack with your message, so we can help faster.',
        [{ text: 'Open Slack', onPress: () => resolve() }],
        { cancelable: true, onDismiss: () => resolve() },
      );
    });
  }
  try {
    await Linking.openURL(SLACK_INVITE_URL);
  } catch {
    Alert.alert('Could Not Open Slack', `Join us at ${SLACK_INVITE_URL}`, [{ text: 'OK' }]);
  }
}

interface SupportEmailDraft {
  subject: string;
  body: string;
}

async function openSupportEmail({ subject, body }: SupportEmailDraft): Promise<void> {
  const url = `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  try {
    await Linking.openURL(url);
  } catch {
    Alert.alert('Could Not Open Mail', `Email us at ${SUPPORT_EMAIL}.`, [{ text: 'OK' }]);
  }
}

/** Slack or email, the person's pick. `details` rides along: pasted in Slack, in the email body. */
export async function contactSupport({
  subject,
  intro,
  details,
}: {
  subject: string;
  intro: string;
  details?: string;
}): Promise<void> {
  const channel = await chooseSupportChannel();
  if (channel === 'slack') {
    await openSupportSlack(details);
  } else if (channel === 'email') {
    await openSupportEmail({ subject, body: details ? `${intro}\n\n---\n${details}` : intro });
  }
}
