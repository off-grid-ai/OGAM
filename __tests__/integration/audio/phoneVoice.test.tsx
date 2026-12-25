/**
 * The phone's own voice as a voice for replies.
 *
 * From the person's side: it is on Models > Voice with nothing to download or delete; a long reply is
 * handed to the phone whole, so there is no wait between sentences; pause goes on from the word it
 * stopped at; and when a downloaded voice cannot keep up, the app offers the phone's voice once.
 *
 * Real store, playback machine, engines and screens. Faked at the device edge: the phone's speech
 * service (systemSpeechDevice) and Kokoro's runtime and audio output (speechDevice).
 */
import { launchSpeech, type SpeechApp } from '../../harness/speechDevice';
import { installSystemSpeech, type SystemSpeechOptions } from '../../harness/systemSpeechDevice';

const REPLY = 'The first sentence is here. The second one follows it. And this is the third, the last.';

async function phoneVoiceApp(options?: SystemSpeechOptions) {
  const app = await launchSpeech({ selectEngine: false });
  const phone = installSystemSpeech(app.boundary.litertEvents, options);
  await app.run(() => app.store().setEngine('system'));
  /** Tap Speak on a reply, without waiting for it to be heard. */
  const speak = async (text: string, messageId = 'reply-1') => {
    await app.rtl.act(async () => { app.store().play(messageId, { text }).catch(() => undefined); });
    await app.settle();
  };
  const phoneDoes = async (what: () => void) => {
    await app.rtl.act(async () => { what(); });
    await app.settle();
  };
  return { ...app, phone, speak, phoneDoes };
}

/** What the phone is still going to say. */
const toSay = (phone: ReturnType<typeof installSystemSpeech>) => phone.queue.map(({ text }) => text).join(' ');

describe('the phone voice reads a reply', () => {
  it('hands the phone the whole reply at once, and is done when the phone has said it', async () => {
    const app = await phoneVoiceApp();
    await app.speak(REPLY);

    expect(toSay(app.phone)).toBe(REPLY);
    await app.phoneDoes(() => app.phone.reach(0));
    expect(app.store().playbackStatus).toBe('playing');

    while (app.phone.queue.length > 1) {
      await app.phoneDoes(() => app.phone.finishOne());
      expect(app.store().playbackStatus).toBe('playing');
    }
    await app.phoneDoes(() => app.phone.finishOne());
    expect(app.store().playbackStatus).toBe('idle');
    await app.close();
  });

  it('starts with the voice the phone is set to, and speaks in the one the person picks', async () => {
    const app = await phoneVoiceApp();
    await app.speak(REPLY);
    expect(app.phone.queue[0].voiceId).toBe('en-us-1');

    await app.run(() => app.store().setVoice('fr-fr-1'));
    await app.speak('Bonjour.', 'reply-2');
    expect(app.phone.queue).toEqual([expect.objectContaining({ text: 'Bonjour.', voiceId: 'fr-fr-1' })]);
    await app.close();
  });

  it('goes on from the word it was paused at', async () => {
    const app = await phoneVoiceApp();
    await app.speak(REPLY);
    await app.phoneDoes(() => app.phone.reach('The first '.length));

    await app.phoneDoes(() => app.store().pause());
    expect(app.phone.queue).toEqual([]);
    expect(app.store().playbackStatus).toBe('paused');

    await app.phoneDoes(() => app.store().resume());
    expect(toSay(app.phone)).toBe(REPLY.slice('The first '.length));
    expect(app.store().playbackStatus).toBe('playing');

    // Paused a second time, it counts from the reply, not from where it last resumed.
    await app.phoneDoes(() => app.phone.reach('sentence '.length));
    await app.phoneDoes(() => app.store().pause());
    await app.phoneDoes(() => app.store().resume());
    expect(toSay(app.phone)).toBe(REPLY.slice('The first sentence '.length));
    await app.close();
  });

  it('changes speed at the word being said', async () => {
    const app = await phoneVoiceApp();
    await app.speak(REPLY);
    await app.phoneDoes(() => app.phone.reach('The first '.length));

    await app.phoneDoes(() => app.store().updateSettings({ speed: 1.5 }));
    expect(toSay(app.phone)).toBe(REPLY.slice('The first '.length));
    expect(app.phone.queue.every(({ speed }) => speed === 1.5)).toBe(true);
    await app.close();
  });

  it('stops at once', async () => {
    const app = await phoneVoiceApp();
    await app.speak(REPLY);
    await app.phoneDoes(() => app.store().stop());
    expect(app.phone.queue).toEqual([]);
    expect(app.store().playbackStatus).toBe('idle');
    await app.close();
  });

  it('ends the reply and says so when the phone fails, leaving nothing queued', async () => {
    const app = await phoneVoiceApp();
    await app.speak(REPLY);
    await app.phoneDoes(() => app.phone.fail());
    expect(app.phone.queue).toEqual([]);
    expect(app.store().playbackStatus).toBe('idle');
    expect(app.store().error).toMatch(/voice stopped/);
    await app.close();
  });

  it('says what to do on a phone with no voice installed', async () => {
    const app = await phoneVoiceApp({ voices: [] });
    const React = require('react');
    const { ModelFailureCard } = require('../../../src/components/ModelFailureCard');
    const cards = app.rtl.render(React.createElement(ModelFailureCard, {}));
    await app.speak(REPLY);
    expect(cards.getByText(/no voice installed\. Add one in the phone’s text-to-speech settings/)).toBeTruthy();
    expect(app.store().playbackStatus).toBe('idle');
    await app.close();
  });
});

describe('Models > Voice', () => {
  const panel = (app: Pick<SpeechApp, 'rtl'>) => {
    const React = require('react');
    const { VoiceModelsPanel } = require('@offgrid/pro/audio/ui/VoiceModelsPanel');
    return app.rtl.render(React.createElement(VoiceModelsPanel, { showRemoteModels: false }));
  };

  it('lists the phone voice ready to use, with nothing to download or delete', async () => {
    const app = await launchSpeech({ download: false });
    installSystemSpeech(app.boundary.litertEvents);
    const view = panel(app);
    const card = view.getByTestId('voice-model-system');
    expect(app.rtl.within(card).queryByText(/MB/)).toBeNull();
    expect(view.queryByTestId('voice-model-system-download')).toBeNull();
    expect(view.queryByTestId('voice-model-system-delete')).toBeNull();

    app.rtl.fireEvent.press(card);
    await app.rtl.waitFor(() => expect(app.store().settings.engineId).toBe('system'));

    // It is not a download, so Downloads does not list it.
    const { ttsProvider } = require('@offgrid/pro/audio/ttsDownloadProvider');
    expect((await ttsProvider.list()).map(({ id }: { id: string }) => id)).not.toContain('tts:system');
    await app.close();
  });

  it('leaves it out of an app build that cannot use it', async () => {
    const app = await launchSpeech({ download: false });
    const view = panel(app);
    expect(view.getByTestId('voice-model-kokoro')).toBeTruthy();
    expect(view.queryByTestId('voice-model-system')).toBeNull();
    await app.close();
  });
});

describe('a voice that cannot keep up', () => {
  /** Kokoro speaks three sentences, and the second and third each arrive `lateMs` after the silence began. */
  async function speakWithGaps(lateMs: number) {
    const app = await launchSpeech();
    installSystemSpeech(app.boundary.litertEvents);
    const React = require('react');
    const { ModelFailureCard } = require('../../../src/components/ModelFailureCard');
    const cards = app.rtl.render(React.createElement(ModelFailureCard, {}));
    const makers: Array<() => void> = [];
    const later = () => ({ seconds: 1, after: new Promise<void>(resolve => { makers.push(resolve); }) });
    app.runtime.reply({ seconds: 1 }, later(), later());

    const engine = app.engine()!;
    app.useTTSStore.setState({ currentMessageId: 'reply-1' });
    ['One.', 'Two.', 'Three.'].forEach(text => { engine.speak(text, { enqueue: true }).catch(() => undefined); });
    await app.settle();
    let now = Date.now();
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
    for (const make of makers) {
      await app.play(1);
      now += lateMs;
      make();
      await app.settle();
    }
    clock.mockRestore();
    return { ...app, cards };
  }

  it('offers the phone voice once, and switches to it', async () => {
    const app = await speakWithGaps(1500);
    app.rtl.fireEvent.press(await app.cards.findByText('Use phone voice'));
    await app.rtl.waitFor(() => expect(app.store().settings.engineId).toBe('system'));
    expect(app.cards.queryByText('Use phone voice')).toBeNull();
    expect(app.store().settings.phoneVoiceOffered).toBe(true);
    await app.close();
  });

  it('says nothing about a breath between sentences', async () => {
    const app = await speakWithGaps(200);
    expect(app.cards.queryByText('Use phone voice')).toBeNull();
    await app.close();
  });
});
