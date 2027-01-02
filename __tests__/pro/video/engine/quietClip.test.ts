/**
 * A clip on this phone that makes no progress for minutes.
 *
 * SPEC (OGAM): while a step takes as long as it should here, a person is told so. Once it takes far longer, the clip
 * says so and offers to stop and try again: the same clip, from its last finished step, with one tap. The one who
 * waits for the clip gets it. An engine that does not let go is said too.
 *
 * The case: a OnePlus showed "0 of 4" for over 10 minutes with nothing to tell or to tap (2 Jan 2027).
 *
 * Device boundary only: the native video engine, the disk, the RAM sensor, and the phone's repeating timer.
 */
import { GB } from '../../../harness/nativeBoundary';
import { bootPhoneVideo, closePhoneVideo, until, type PhoneVideo } from '../../../harness/phoneVideoServices';

const TURBO = 'hum-ma/Wan2.2-TI2V-5B-Turbo-GGUF';
const MINUTE = 60_000;

afterEach(async () => {
  jest.useRealTimers();
  await closePhoneVideo();
});

/** A clip on a 12 GB OnePlus, held after its first step, with the phone's repeating timer in the test's hands. */
async function heldClip() {
  const phone = await bootPhoneVideo({
    keptPack: TURBO,
    ram: { platform: 'android', totalBytes: 11.3 * GB, availBytes: 8 * GB, kernelAvailBytes: 8 * GB },
  });
  const { CATALOG } = require('@offgrid/models');
  const { hardwareService } = require('../../../../src/services/hardware');
  phone.app().addDownloadedVideoModel(CATALOG.find((entry: { id: string }) => entry.id === TURBO));
  phone.app().setActiveVideoModelId(TURBO);
  await hardwareService.getDeviceInfo();
  hardwareService.chipName = 'SM8635';
  jest.useFakeTimers({
    doNotFake: ['setTimeout', 'clearTimeout', 'setImmediate', 'clearImmediate', 'nextTick', 'queueMicrotask', 'Date', 'performance', 'hrtime'],
  });
  phone.engine.hold();
  const made = phone.seam.generate({ prompt: 'a paper boat on a pond', conversationId: phone.newChat() });
  await until(() => phone.service.getState().progress?.step === 1, 10_000, 'the first step');
  return { phone, made };
}

const said = (phone: PhoneVideo, over: object = {}) => {
  const { aboutQuietClip } = require('../../../../pro/video/clipQuiet');
  const state = phone.service.getState();
  return aboutQuietClip({ ...state, stopping: state.error === 'Stopping', ...over });
};

it('a stuck clip says so, and one tap makes it from its last finished step', async () => {
  const { phone, made } = await heldClip();
  jest.advanceTimersByTime(4 * MINUTE);
  expect(said(phone)).toBeNull();
  jest.advanceTimersByTime(2 * MINUTE);
  expect(said(phone)).toEqual({ line: 'No progress for 6 min, longer than this clip should need.', canStartOver: true });

  phone.service.startOver();
  const clip = await made;
  expect(clip).toMatchObject({ prompt: 'a paper boat on a pond' });
  expect(phone.engine.generations).toHaveLength(2);
  expect(phone.engine.startedFrom).toEqual([0, 1]);
  expect(phone.failure()).toBeUndefined();
  expect(phone.app().generatedVideos).toHaveLength(1);
});

it('a new step sets the count back', async () => {
  const { phone, made } = await heldClip();
  jest.advanceTimersByTime(6 * MINUTE);
  expect(phone.service.getState().quietMs).toBe(6 * MINUTE);
  phone.engine.release();
  await made;
  expect(phone.service.getState().quietMs).toBe(0);
  jest.advanceTimersByTime(6 * MINUTE);
  expect(phone.service.getState().quietMs).toBe(0);
});

it('a step that is long by the settings is called normal until it takes three times as long', async () => {
  const { phone } = await heldClip();
  const at = (quietMs: number) => said(phone, { stage: 'generating', stepMs: 24 * MINUTE, quietMs });
  expect(at(2 * MINUTE)).toBeNull();
  expect(at(10 * MINUTE)).toEqual({ line: 'Still working. With these settings one step takes about 24 min.', canStartOver: false });
  expect(at(72 * MINUTE)?.canStartOver).toBe(true);
  // Loading has no pace to compare with.
  expect(said(phone, { stage: 'preparing', stepMs: undefined, quietMs: 9 * MINUTE })).toBeNull();
  expect(said(phone, { stage: 'preparing', stepMs: undefined, quietMs: 10 * MINUTE })?.canStartOver).toBe(true);
});

it('Stop still wins over a clip that is starting again, and a stop that hangs is said', async () => {
  const { phone, made } = await heldClip();
  expect(said(phone, { stopping: true, quietMs: 30_000 })).toBeNull();
  expect(said(phone, { stopping: true, quietMs: MINUTE })).toMatchObject({ line: expect.stringMatching(/close Off Grid AI/), canStartOver: false });
  phone.service.startOver();
  await phone.service.cancelGeneration();
  await made;
  expect(phone.engine.generations).toHaveLength(1);
  expect(phone.app().generatedVideos).toHaveLength(0);
  expect(phone.failure()).toBeUndefined();
});
