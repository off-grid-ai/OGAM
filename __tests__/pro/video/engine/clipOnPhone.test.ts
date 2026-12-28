/**
 * A clip made on the phone, below the UI.
 *
 * SPEC (OGAM): I pick a downloaded video model, describe a clip in a chat and Send. The phone's engine
 * makes it with progress I can see, the clip is saved on the phone at the size and frame rate it was
 * made with, and it lands in the chat as a playable clip. Stop ends it quietly and the phone can make
 * the next one at once. A second clip asked for while one is made is refused with a reason, never
 * dropped. A clip the engine could not make stays failed, says why, and Retry makes it.
 *
 * Real: the video seam, the video services, the residency manager, the stores, Pro activation.
 * Device boundary only: the native video engine, the disk, the RAM sensor, the native downloads.
 */
import { bootPhoneVideo, closePhoneVideo, until, type PhoneVideo } from '../../../harness/phoneVideoServices';

const GB = 1024 ** 3;

afterEach(() => closePhoneVideo());

async function ready(): Promise<{ phone: PhoneVideo; chat: string }> {
  const phone = await bootPhoneVideo();
  await phone.installPack();
  return { phone, chat: phone.newChat() };
}

it('a clip runs with progress, is saved with its frames and rate, and lands in the chat playable', async () => {
  const { phone, chat } = await ready();
  phone.engine.hold();
  const making = phone.seam.generate({ prompt: 'a hummingbird over a red flower', conversationId: chat });

  // In flight: the engine is on its first sampling step, and nothing is saved yet.
  await until(() => phone.service.getState().progress?.step === 1, 10_000, 'the first step');
  const running = phone.service.getState();
  expect(running.phase).toBe('running');
  expect(running.progress!.total).toBeGreaterThan(1);
  expect(phone.seam.isBusy()).toBe(true);
  expect(phone.app().generatedVideos).toHaveLength(0);
  expect(phone.messages(chat).some(message => message.attachments?.some(item => item.type === 'video'))).toBe(false);

  phone.engine.release();
  const clip = (await making) as { id: string };

  // Saved: the file on the phone, its frame rate and frame count as the engine was asked to make them.
  const saved = phone.video(clip.id)!;
  expect(saved).toBeDefined();
  expect(await phone.onDisk(saved.videoPath)).toBe(true);
  const asked = phone.engine.generations[0];
  expect(saved.fps).toBe(asked.fps);
  expect(saved.frames).toBe(asked.frames);
  expect(saved.fps).toBeGreaterThan(0);
  expect(saved.durationSeconds).toBeCloseTo(saved.frames / saved.fps);
  expect(asked.outputPath).toBe(saved.videoPath);

  // In the chat: one message that plays that file.
  const withClip = phone.messages(chat).filter(message => message.attachments?.some(item => item.id === saved.id));
  expect(withClip).toHaveLength(1);
  expect(withClip[0].attachments![0]).toMatchObject({ type: 'video', uri: `file://${saved.videoPath}` });

  // Done: the engine is free and nothing is reported as failed.
  expect(phone.service.getState().phase).toBe('succeeded');
  expect(phone.seam.isBusy()).toBe(false);
  expect(phone.failure()).toBeUndefined();
});

it('Stop mid-render ends the clip with no error, keeps nothing, and the next clip runs', async () => {
  const { phone, chat } = await ready();
  phone.engine.hold();
  const making = phone.seam.generate({ prompt: 'waves rolling onto a beach', conversationId: chat });
  await until(() => phone.service.getState().progress?.step === 1, 10_000, 'the first step');
  const output = String(phone.engine.generations[0].outputPath);
  expect(phone.seam.isBusy()).toBe(true);

  await phone.seam.cancel();

  // Stopped, not failed: the promise settles without an error, and no card says it failed.
  await expect(making).resolves.toBeUndefined();
  expect(phone.service.getState().phase).toBe('cancelled');
  expect(phone.failure()).toBeUndefined();
  expect(phone.app().generatedVideos).toHaveLength(0);
  expect(await phone.onDisk(output)).toBe(false);
  expect(phone.seam.isBusy()).toBe(false);

  // The engine is free for the next clip.
  const next = (await phone.seam.generate({ prompt: 'a lighthouse at dusk', conversationId: chat })) as { id: string };
  expect(phone.video(next.id)).toBeDefined();
  expect(phone.engine.generations).toHaveLength(2);
});

it('a second clip asked for while one is made is refused with a reason; the first still lands', async () => {
  const { phone, chat } = await ready();
  phone.engine.hold();
  const first = phone.seam.generate({ prompt: 'a red kite in the wind', conversationId: chat });
  await until(() => phone.service.getState().progress?.step === 1, 10_000, 'the first step');

  await expect(phone.seam.generate({ prompt: 'a blue kite in the wind', conversationId: chat })).rejects.toThrow(
    /already running/i,
  );
  // Refused before it reached the engine; the first clip is untouched.
  expect(phone.engine.generations).toHaveLength(1);
  expect(phone.service.getState().phase).toBe('running');

  phone.engine.release();
  const clip = (await first) as { id: string };
  expect(phone.video(clip.id)?.prompt).toBe('a red kite in the wind');
  expect(phone.app().generatedVideos).toHaveLength(1);
});

describe.each([
  ['the engine runs out of memory', 'The video engine ran out of memory.'],
  ['the encoder writes no frames', 'Video encoder produced no file.'],
])('when %s', (_case, reason) => {
  it('the clip stays failed with the reason, and Retry makes it', async () => {
    const { phone, chat } = await ready();
    phone.engine.failNext(reason);

    await expect(phone.seam.generate({ prompt: 'a fox in the snow', conversationId: chat })).rejects.toThrow(reason);
    expect(phone.service.getState()).toMatchObject({ phase: 'failed', error: reason });
    expect(phone.app().generatedVideos).toHaveLength(0);
    expect(phone.seam.isBusy()).toBe(false);
    // The failure card says why and offers Retry.
    const card = phone.failure()!;
    expect(card.message).toContain(reason);
    expect(card.onRetry).toEqual(expect.any(Function));

    // Still failed a moment later: nothing quietly clears it.
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(phone.service.getState().phase).toBe('failed');

    card.onRetry!();
    await until(() => phone.service.getState().phase === 'succeeded', 10_000, 'the retried clip');
    expect(phone.engine.generations).toHaveLength(2);
    expect(phone.engine.generations[1].prompt).toMatch(/^a fox in the snow\. Realistic video footage/);
    const [clip] = phone.app().generatedVideos;
    expect(await phone.onDisk(clip.videoPath)).toBe(true);
    expect(phone.messages(chat).some(message => message.attachments?.some(item => item.id === clip.id))).toBe(true);
    expect(phone.failure()).toBeUndefined();
  });
});

it('a Wan 2.1 clip renders at its trained size on a phone that can hold it, and smaller on one that cannot', async () => {
  // SPEC (2026-11-04): Wan 2.1 at its trained 832x480 failed to allocate on a 12 GB Nord's first step;
  // turning it into pictures takes about 11 GB, so it takes a 24 GB phone (28 Dec 2026). A 12 or 16 GB
  // phone draws 480x272: 320x192 came out as bands and neon. All use the shift Wan publishes, 8.
  const sizeOn = async (totalBytes: number) => {
    const phone = await bootPhoneVideo({ ram: { platform: 'android', totalBytes, availBytes: totalBytes - 4 * GB } });
    await phone.installPack();
    await phone.seam.generate({ prompt: 'a lighthouse at night', conversationId: phone.newChat() });
    const asked = phone.engine.generations[0];
    await closePhoneVideo();
    return [asked.width, asked.height, asked.flowShift];
  };
  expect(await sizeOn(24 * GB)).toEqual([832, 480, 8]);
  expect(await sizeOn(16 * GB)).toEqual([480, 272, 8]);
  expect(await sizeOn(12 * GB)).toEqual([480, 272, 8]);
});

it('draws on the GPU of an Adreno phone, also after Fastest settings once saved the CPU for video', async () => {
  const { phone, chat } = await ready();
  const deviceInfo = require('react-native-device-info');
  const info = deviceInfo.default ?? deviceInfo;
  info.getHardware = deviceInfo.getHardware = jest.fn(async () => 'qcom');
  await require('../../../../src/services/ogaiEngine').loadPhoneFacts();

  // Fastest settings places video on the GPU now; an earlier version saved the CPU on every Adreno phone.
  const placed = await require('../../../../src/services/modalityPlacement').placeOtherModalities();
  expect(placed.find((item: { modality: string }) => item.modality === 'video')).toMatchObject({ place: 'gpu' });
  phone.app().updateSettings({ modalityBackends: { video: 'cpu' } });
  await phone.seam.generate({ prompt: 'a fox in snow', conversationId: chat });
  expect(phone.engine.generations[0].backend).toBeUndefined();

  // The Gateway names that route: OpenCL, which Wan takes on Adreno, not Vulkan.
  const { gatewayVideoPlace } = require('../../../../pro/video/gatewayVideo');
  expect(gatewayVideoPlace()).toEqual({ runtime: 'sd.cpp', device: 'opencl' });
});

it('draws Wan on the CPU of a Mali phone and says so, and through Vulkan on an Exynos', async () => {
  await ready();
  const { hardwareService } = require('../../../../src/services/hardware');
  const { placeOtherModalities } = require('../../../../src/services/modalityPlacement');
  const { gatewayVideoPlace } = require('../../../../pro/video/gatewayVideo');
  const video = async () => (await placeOtherModalities()).find((item: { modality: string }) => item.modality === 'video');

  hardwareService.chipName = 'Tensor G4';
  expect(await video()).toMatchObject({ place: 'cpu' });
  expect(gatewayVideoPlace()).toEqual({ runtime: 'sd.cpp', device: 'cpu' });

  hardwareService.chipName = 'SM8475';
  expect(gatewayVideoPlace()).toEqual({ runtime: 'sd.cpp', device: 'opencl' });

  hardwareService.chipName = 's5e8845';
  expect(await video()).toMatchObject({ place: 'gpu' });
  expect(gatewayVideoPlace()).toEqual({ runtime: 'sd.cpp', device: 'vulkan' });
});
