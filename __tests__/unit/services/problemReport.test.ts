import { modelTransferFsBoundary } from '../../utils/modelTransferFsBoundary';

jest.mock('react-native-fs', () => {
  const {
    modelTransferFsBoundary: boundary,
  } = require('../../utils/modelTransferFsBoundary');
  return { __esModule: true, default: boundary.module };
});

/**
 * Report a problem sends the debug log to us, in Slack or by email.
 *
 * Slack: the share sheet opens with a subject that names the version, a header that says where it
 * goes, and the log. Email: a mail the person can send as is (support's address in To, the subject,
 * the log). Only the OS is faked here - the mail composer, the share sheet and the file system
 * (in memory). The log is written by the real log sink.
 */

interface Shared {
  content: { title?: string; message?: string; url?: string };
  options: { subject?: string };
}

interface Composed {
  to: string;
  subject: string;
  body: string;
  attachmentPath?: string;
}

const shared: Shared[] = [];
const composed: Composed[] = [];
let mailApp = true;
type ComposeEmail = (to: string, subject: string, body: string, attachmentPath?: string) => Promise<boolean>;
const phoneMail: ComposeEmail = async (to, subject, body, attachmentPath) => {
  if (!mailApp) return false;
  composed.push({ to, subject, body, attachmentPath });
  return true;
};
/** The phone's mail composer; undefined is a build without one. */
let composeEmail: ComposeEmail | undefined = phoneMail;
const rn = require('react-native');
Object.defineProperty(rn.NativeModules, 'ProblemReportModule', {
  configurable: true,
  get: () => (composeEmail ? { composeEmail } : undefined),
});
Object.defineProperty(rn.Share, 'share', {
  configurable: true,
  writable: true,
  value: async (content: Shared['content'], options: Shared['options']) => {
    shared.push({ content, options });
    return { action: 'sharedAction' };
  },
});

const logFile = require('../../../src/utils/debugLogFile');
const { sendProblemReport } = require('../../../src/services/problemReport');

function load(os: 'android' | 'ios') {
  rn.Platform.OS = os;
  logFile.initDebugLogFile();
  return {
    sendProblemReport: sendProblemReport as (channel?: 'slack' | 'email') => Promise<void>,
    log: (line: string) => logFile.appendDebugLine('log', line),
    logPath: logFile.getDebugLogPath() as string,
    stop: logFile.stopDebugLogFile as () => void,
    shared,
  };
}

describe('Report a problem', () => {
  const originalOS = rn.Platform.OS;
  let stop: (() => void) | undefined;

  beforeEach(() => {
    modelTransferFsBoundary.reset();
    modelTransferFsBoundary.seedDir(modelTransferFsBoundary.DocumentDirectoryPath);
    shared.length = 0;
    composed.length = 0;
    mailApp = true;
    composeEmail = phoneMail;
  });

  afterEach(() => {
    stop?.();
    rn.Platform.OS = originalOS;
  });

  it('on Android shares the subject, a Slack header and the log in the message', async () => {
    const app = load('android');
    stop = app.stop;
    app.log('video render failed at frame 4');

    await app.sendProblemReport('slack');

    expect(app.shared).toHaveLength(1);
    const [{ content, options }] = app.shared;
    expect(content.title).toBe('[Problem] Off Grid AI v0.0.103');
    expect(options.subject).toBe('[Problem] Off Grid AI v0.0.103');
    expect(content.message).toContain('For the Off Grid AI Slack');
    expect(content.message).toContain('What went wrong:');
    expect(content.message).toContain('video render failed at frame 4');
    expect(content.message).not.toContain('@getoffgridai.co');
  });

  it('on iOS shares the full log file', async () => {
    const app = load('ios');
    stop = app.stop;
    app.log('sync replay stalled');

    await app.sendProblemReport('slack');

    const [{ content }] = app.shared;
    expect(content.url).toBe(`file://${app.logPath}`);
    const attached = await modelTransferFsBoundary.module.readFile(app.logPath, 'utf8');
    expect(attached).toContain('sync replay stalled');
    expect(content.message).toContain('What went wrong:');
  });

  it('a log the phone cannot read still sends the report, without the log', async () => {
    const app = load('android');
    stop = app.stop;
    app.log('this line cannot be read back');
    // The disk refuses the read (the file-system boundary).
    modelTransferFsBoundary.module.readFile.mockRejectedValueOnce(new Error('EIO: i/o error'));

    await app.sendProblemReport('slack');

    const [{ content }] = app.shared;
    expect(content.message).toContain('What went wrong:');
    expect(content.message).not.toContain('this line cannot be read back');
  });

  it('with no log on disk, iOS still shares the report, with nothing attached', async () => {
    const app = load('ios');
    stop = app.stop;
    app.stop();
    stop = undefined;
    await modelTransferFsBoundary.module.unlink(app.logPath).catch(() => undefined);

    await app.sendProblemReport('slack');

    const [{ content }] = app.shared;
    expect(content.url).toBeUndefined();
    expect(content.message).toContain('What went wrong:');
  });

  it('by email on Android opens a mail to support with the subject and the log in the message', async () => {
    const app = load('android');
    stop = app.stop;
    app.log('video render failed at frame 4');

    await app.sendProblemReport('email');

    expect(composed).toHaveLength(1);
    const [mail] = composed;
    expect(mail.to).toBe('support@getoffgridai.co');
    expect(mail.subject).toBe('[Problem] Off Grid AI v0.0.103');
    expect(mail.body).toContain('video render failed at frame 4');
    expect(app.shared).toHaveLength(0);
  });

  it('by email on iOS attaches the full log file', async () => {
    const app = load('ios');
    stop = app.stop;
    app.log('sync replay stalled');

    await app.sendProblemReport('email');

    const [mail] = composed;
    expect(mail.to).toBe('support@getoffgridai.co');
    expect(mail.attachmentPath).toBe(app.logPath);
  });

  it('by email with no mail app, the share sheet carries the address and the log', async () => {
    const app = load('android');
    stop = app.stop;
    app.log('download stopped at 40%');
    mailApp = false;

    await app.sendProblemReport('email');

    const [{ content }] = app.shared;
    expect(content.message).toContain('support@getoffgridai.co');
    expect(content.message).toContain('download stopped at 40%');
  });

  it.each([
    ['the mail composer fails', () => { composeEmail = async () => { throw new Error('no composer'); }; }],
    ['this build has no mail composer', () => { composeEmail = undefined; }],
  ])('by email when %s, the share sheet carries the address and the log', async (_case, breakMail) => {
    const app = load('android');
    stop = app.stop;
    app.log('download stopped at 40%');
    breakMail();

    await app.sendProblemReport('email');

    const [{ content }] = app.shared;
    expect(content.message).toContain('support@getoffgridai.co');
    expect(content.message).toContain('download stopped at 40%');
  });

  it('by email on iOS with no log on disk opens the mail with nothing attached', async () => {
    const app = load('ios');
    app.stop();
    await modelTransferFsBoundary.module.unlink(app.logPath).catch(() => undefined);

    await app.sendProblemReport('email');

    const [mail] = composed;
    expect(mail.attachmentPath).toBe('');
    expect(mail.body).toContain('What went wrong:');
  });

  it('asks Slack or email first, and sends nothing when the person closes the sheet', async () => {
    const app = load('android');
    stop = app.stop;
    const React = require('react');
    const { act, fireEvent, render } = require('@testing-library/react-native');
    const { ChoiceSheetHost } = require('../../../src/components/ChoiceSheet');
    const view = render(React.createElement(ChoiceSheetHost));

    let sent!: Promise<void>;
    act(() => { sent = app.sendProblemReport(); });
    expect(view.getByText('Join our community')).toBeTruthy();
    expect(view.getByText('Email us')).toBeTruthy();
    fireEvent(view.UNSAFE_getByType(rn.Modal), 'requestClose');
    await act(async () => { await sent; });

    expect(app.shared).toHaveLength(0);
    expect(composed).toHaveLength(0);
  });
});
