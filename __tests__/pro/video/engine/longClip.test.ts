/**
 * A clip whose settings make it very long on this phone, below the UI.
 *
 * SPEC (OGAM): a clip at the recommended settings just starts. One that is more than twice the work says how long it
 * takes here before it starts, with the recommended settings and "Run anyway" as the two ways on. When memory is short
 * for a clip that asks for more than recommended, the recommended settings are offered there too.
 *
 * The case: 121 frames on a 12 GB OnePlus Nord 5 showed "0 of 4" for 25 minutes, and its refusal blamed memory (2 Jan 2027).
 *
 * Device boundary only: the RAM sensor, the chip's name, the native video engine, the disk, the native downloads.
 */
import { GB } from '../../../harness/nativeBoundary';
import { bootPhoneVideo, closePhoneVideo, until } from '../../../harness/phoneVideoServices';

const TURBO = 'hum-ma/Wan2.2-TI2V-5B-Turbo-GGUF';
const WEIGHT = 'Wan2_2-TI2V-5B-Turbo-Q4_K_S.gguf';

afterEach(() => closePhoneVideo());

async function nord5(frames: number, freeGb = 8) {
  const phone = await bootPhoneVideo({
    keptPack: TURBO,
    ram: { platform: 'android', totalBytes: 11.3 * GB, availBytes: freeGb * GB, kernelAvailBytes: freeGb * GB },
  });
  const { CATALOG } = require('@offgrid/models');
  const { hardwareService } = require('../../../../src/services/hardware');
  phone.app().addDownloadedVideoModel(CATALOG.find((entry: { id: string }) => entry.id === TURBO));
  phone.app().setActiveVideoModelId(TURBO);
  await hardwareService.getDeviceInfo();
  hardwareService.chipName = 'SM8635';
  phone.app().updateSettings({ videoParams: { [WEIGHT]: { frames } } });
  const made = () => until(() => phone.service.getState().phase === 'succeeded', 10_000, 'the clip');
  return { phone, made, clip: () => phone.seam.generate({ prompt: 'a paper boat on a pond', conversationId: phone.newChat() }) };
}

it('a clip of 121 frames says how long it takes before it starts, and the recommended settings make it instead', async () => {
  const { phone, made, clip } = await nord5(121);
  await expect(clip()).rejects.toThrow(/121 frames.*about 2(\.\d)? h on this phone\. With the recommended settings it takes about 10 min\./);
  expect(phone.engine.generations).toHaveLength(0);
  const card = phone.failure()!;
  expect(card.title).toBe('This clip takes long');
  expect(card.message).not.toMatch(/memory/i);
  expect(card.onRetry).toBeUndefined();

  card.action!.onPress();
  await made();
  expect(phone.engine.generations).toHaveLength(1);
  expect(phone.engine.generations[0]).toMatchObject({ frames: 17, width: 960, height: 544, steps: 4 });
  // The next clip does not ask again.
  expect(phone.app().settings.videoParams).toEqual({});
});

it('Run anyway makes the long clip as the person set it', async () => {
  const { phone, made, clip } = await nord5(121);
  await expect(clip()).rejects.toThrow(/121 frames/);
  phone.failure()!.onLoadAnyway!();
  await made();
  expect(phone.engine.generations[0]).toMatchObject({ frames: 121 });
  expect(phone.app().settings.videoParams).toEqual({ [WEIGHT]: { frames: 121 } });
});

it('a yes to a long clip is not a yes to one there is no memory for', async () => {
  const { phone, clip } = await nord5(121, 5.8);
  await expect(clip()).rejects.toThrow(/121 frames/);
  phone.failure()!.onLoadAnyway!();
  await until(() => /memory/i.test(phone.failure()?.message ?? ''), 10_000, 'the memory refusal');
  expect(phone.engine.generations).toHaveLength(0);
  expect(phone.failure()).toMatchObject({ overridable: true, action: { label: 'Use recommended settings' } });
});

it('a clip a little longer than recommended just starts, and short memory offers the recommended settings', async () => {
  const roomy = await nord5(25);
  await roomy.clip();
  expect(roomy.phone.engine.generations[0]).toMatchObject({ frames: 25 });
  await closePhoneVideo();

  const tight = await nord5(25, 5.52);
  await expect(tight.clip()).rejects.toThrow(/memory/i);
  tight.phone.failure()!.action!.onPress();
  await tight.made();
  expect(tight.phone.engine.generations[0]).toMatchObject({ frames: 17 });
});

it('a clip at the recommended settings that is short of memory is not offered them again', async () => {
  const { phone, clip } = await nord5(17, 4.8);
  await expect(clip()).rejects.toThrow(/memory/i);
  expect(phone.failure()!.action).toBeUndefined();
});
