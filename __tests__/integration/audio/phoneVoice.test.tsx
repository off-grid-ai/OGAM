/**
 * The phone's own voice as a voice for replies.
 *
 * From the person's side: it is on Models > Voice with nothing to download or delete; it reads a long reply to its
 * end; pause goes on from the moment it stopped at; it speaks for other devices and films too; and when a downloaded voice cannot keep up, the app offers the phone's voice once.
 *
 * Real store, playback machine, engines and screens. Faked at the device edge: the phone's speech
 * service (systemSpeechDevice) and Kokoro's runtime and audio output (speechDevice).
 */
import { launchSpeech, type SpeechApp } from '../../harness/speechDevice';
import { installSystemSpeech, type SystemSpeechOptions } from '../../harness/systemSpeechDevice';

const REPLY = 'The first sentence is here. The second one follows it. And this is the third, the last.';

async function phoneVoiceApp(options?: SystemSpeechOptions) {
  const app = await launchSpeech({ selectEngine: false });
  const phone = installSystemSpeech(options);
  await app.run(() => app.store().setEngine('system'));
  /** Tap Speak on a reply, without waiting for it to be heard. */
  const speak = async (text: string, messageId = 'reply-1') => {
    await app.rtl.act(async () => { app.store().play(messageId, { text }).catch(() => undefined); });
    await app.settle();
  };
  const person = async (does: () => unknown) => {
    await app.rtl.act(async () => { does(); });
    await app.settle();
  };
  /** Let the sound play until nothing is left of it. */
  const hearItOut = async () => {
    for (let i = 0; i < 20 && app.output.sounding().length > 0; i++) await app.play(1);
  };
  return { ...app, phone, speak, person, hearItOut };
}

/** Everything the phone was asked to say. */
const said = (phone: ReturnType<typeof installSystemSpeech>) => phone.said.map(({ text }) => text).join(' ');

describe('the phone voice reads a reply', () => {
  it('reads the whole reply, and is done when it has been heard', async () => {
    const app = await phoneVoiceApp();
    await app.speak(REPLY);
    expect(app.store().playbackStatus).toBe('playing');
    await app.hearItOut();
    expect(said(app.phone)).toBe(REPLY);
    expect(app.store().playbackStatus).toBe('idle');
    await app.close();
  });

  it('starts with the voice the phone is set to, and speaks in the one the person picks', async () => {
    const app = await phoneVoiceApp();
    await app.speak('Hello.');
    expect(app.phone.said[0].voiceId).toBe('en-us-1');
    await app.hearItOut();

    await app.run(() => app.store().setVoice('fr-fr-1'));
    await app.speak('Bonjour.', 'reply-2');
    expect(app.phone.said.at(-1)).toMatchObject({ text: 'Bonjour.', voiceId: 'fr-fr-1' });
    await app.close();
  });

  it('goes on from the moment it was paused at', async () => {
    const app = await phoneVoiceApp();
    await app.speak('Hello.');
    await app.play(0.4);
    const [sound] = app.output.sounding();

    await app.person(() => app.store().pause());
    await app.play(5);
    expect(app.store().playbackStatus).toBe('paused');
    expect(sound.played).toBeCloseTo(0.4);

    await app.person(() => app.store().resume());
    expect(app.store().playbackStatus).toBe('playing');
    await app.play(0.6);
    expect(app.store().playbackStatus).toBe('idle');
    expect(app.phone.said).toHaveLength(1);
    await app.close();
  });

  it('makes speech at the chosen speed, and changes it at once on what is playing', async () => {
    const app = await phoneVoiceApp();
    await app.person(() => app.store().updateSettings({ speed: 1.5 }));
    await app.speak('Hello.');
    expect(app.phone.said[0].speed).toBe(1.5);
    const [sound] = app.output.sounding();
    // Made at that pace, so the speaker leaves it alone: its pitch stays.
    expect(sound.playbackRate.value).toBe(1);

    await app.person(() => app.store().updateSettings({ speed: 0.75 }));
    expect(sound.playbackRate.value).toBe(0.5);
    await app.close();
  });

  it('stops at once', async () => {
    const app = await phoneVoiceApp();
    await app.speak(REPLY);
    await app.person(() => app.store().stop());
    expect(app.output.sounding()).toEqual([]);
    expect(app.store().playbackStatus).toBe('idle');
    await app.close();
  });

  it('ends the reply and says so when the phone fails', async () => {
    const app = await phoneVoiceApp();
    app.phone.fail();
    await app.speak(REPLY);
    expect(app.output.sounding()).toEqual([]);
    expect(app.store().playbackStatus).toBe('idle');
    expect(app.store().error).toMatch(/voice stopped/);
    await app.close();
  });

  it('can speak for another device and for a film', async () => {
    const app = await phoneVoiceApp();
    const { gatewayVoice, synthesizeForGateway } = require('@offgrid/pro/audio/gatewayVoice');
    expect(gatewayVoice()).toMatchObject({ runtime: 'system', missing: null });
    const { samples, sampleRate } = await app.run<{ samples: Float32Array; sampleRate: number }>(() => synthesizeForGateway('Hello.'));
    expect(samples.length / sampleRate).toBe(1);
    expect(app.output.sources).toEqual([]);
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
    installSystemSpeech();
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
    installSystemSpeech();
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
