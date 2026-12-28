/**
 * Report a problem (docs/ANALYTICS.md): send the debug log to us, in Slack or by email, the
 * person's pick. Works whether or not analytics is on. The person has already seen the log in the
 * Debug Logs view before this runs.
 *
 * Slack: a Slack link can't carry a file, so the system share sheet opens with the log and the
 * person shares it to Slack.
 * Email: a mail app opens with the support address in To and the subject set (ProblemReportModule).
 * When no mail app can take it, the share sheet is the fallback, with the address in the message.
 *
 * In both, iOS attaches the full log file; Android takes text, so the log's most recent part goes
 * in the message.
 */
import { NativeModules, Platform, Share } from 'react-native';
import RNFS from 'react-native-fs';
import { flushDebugLogNow, getDebugLogPath } from '../utils/debugLogFile';
import { chooseSupportChannel, SUPPORT_EMAIL } from '../utils/support';
import { appBuildLabel, appVersion } from '../utils/appVersion';
import { track } from './analytics/analytics';

/** Android share text stays well under the platform's transaction limit. */
const MAX_INLINE_LOG_CHARS = 100_000;

async function readLog(path: string): Promise<string | null> {
  try {
    if (!(await RNFS.exists(path))) return null;
    return await RNFS.readFile(path, 'utf8');
  } catch {
    return null;
  }
}

interface ProblemReportNative {
  composeEmail(to: string, subject: string, body: string, attachmentPath?: string): Promise<boolean>;
}

async function openMail(subject: string, body: string, attachmentPath?: string): Promise<boolean> {
  const { ProblemReportModule } = NativeModules as { ProblemReportModule?: ProblemReportNative };
  if (!ProblemReportModule) return false;
  try {
    return Platform.OS === 'ios'
      ? await ProblemReportModule.composeEmail(SUPPORT_EMAIL, subject, body, attachmentPath ?? '')
      : await ProblemReportModule.composeEmail(SUPPORT_EMAIL, subject, body);
  } catch {
    return false;
  }
}

/** Send the report by `channel`; without one, the person picks Slack or email first. */
export async function sendProblemReport(channel?: 'slack' | 'email'): Promise<void> {
  const via = channel ?? (await chooseSupportChannel());
  if (!via) return;
  await flushDebugLogNow();
  const path = getDebugLogPath();
  const log = await readLog(path);
  const subject = `[Problem] Off Grid AI v${appVersion()}`;
  const header = `${appBuildLabel()}\n\nWhat went wrong:\n\n`;
  const attachLog = Platform.OS === 'ios' && log !== null;
  const withLog = (h: string) => (attachLog || !log ? h : `${h}---\n${log.slice(-MAX_INLINE_LOG_CHARS)}`);
  track('problem_reported');
  const share = (message: string) =>
    Share.share(
      attachLog ? { title: subject, message, url: `file://${path}` } : { title: subject, message },
      { subject },
    );
  if (via === 'slack') {
    await share(withLog(`For the Off Grid AI Slack\n${header}`));
    return;
  }
  if (await openMail(subject, withLog(header), attachLog ? path : undefined)) return;
  // No mail app: the share sheet cannot set To, so the address leads the message.
  await share(`To: ${SUPPORT_EMAIL}\n${withLog(header)}`);
}
