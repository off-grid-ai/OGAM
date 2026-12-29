/**
 * A video pack that shares a file with one already on the phone.
 *
 * SPEC (OGAM user's view): every Wan pack uses the same text encoder (2.9 GB). With Wan 2.1 on the phone,
 * getting Wan 2.2 Light offers only what is missing, and the download copies the encoder from Wan 2.1
 * instead of fetching it again. Both models keep their own copy, so removing one never breaks the other.
 *
 * The real video download service runs. Device boundaries only: the disk and the background downloader.
 */
import { bootPhoneVideo, closePhoneVideo, until, WAN } from '../../../harness/phoneVideoServices';
import { phoneDownloads } from '../../../harness/nativeVideoEngine';

afterEach(() => closePhoneVideo());

const LIGHT = 'off-grid-ai/Wan2.2-TI2V-5B-GGUF-Q4';
const ENCODER = 'umt5-xxl-encoder-Q3_K_S.gguf';
const STANDARD_ENCODER = 'umt5-xxl-encoder-Q4_K_M.gguf';

it('offers and fetches only the files the phone does not have: the shared encoder is copied', async () => {
  const phone = await bootPhoneVideo();
  await phone.installPack(WAN);
  // Read after boot: the harness loads the app's modules fresh.
  const { videoPacksForPhone } = require('../../../../src/services/phoneVideoPacks');
  const light = videoPacksForPhone(12, 'android').find((model: { id: string }) => model.id === LIGHT);
  const encoder = light.files.find((file: { name: string }) => file.name === ENCODER);
  const whole = light.files.reduce((sum: number, file: { sizeBytes?: number }) => sum + (file.sizeBytes ?? 0), 0);
  const { bytesToFetch } = require('../../../../pro/video/videoProvider');

  // The offer counts what is missing, not the whole pack.
  expect(bytesToFetch(light)).toBe(whole - encoder.sizeBytes);

  // The download fetches every file but the encoder, and the encoder lands beside them all the same.
  // Wan 2.1's own downloads finished; the fake downloader leaves their rows running, so close them as Android does.
  for (const row of phone.boundary.download!.active()) row.status = 'completed';
  const before = phone.boundary.download!.active().length;
  const downloads = phoneDownloads(phone.boundary, async work => work());
  const started = phone.provider.start!({ modelType: 'video', model: light });
  let finished = 0;
  await until(async () => {
    finished += await downloads.finishRunning();
    return finished === light.files.length - 1;
  }, 15_000, 'the missing files to download');
  await started;
  await until(() => phone.app().downloadedVideoModels.some(item => item.id === LIGHT), 10_000, 'Wan 2.2 Light to install');
  const fetched = phone.boundary.download!.active().slice(before).map(row => row.fileName);
  expect(fetched.some(name => name?.endsWith(ENCODER))).toBe(false);
  const { videoModelDirectory } = require('../../../../src/services/videoModelFiles');
  expect(await phone.onDisk(`${videoModelDirectory(LIGHT)}/${ENCODER}`)).toBe(true);
  expect(await phone.onDisk(`${videoModelDirectory(WAN)}/${ENCODER}`)).toBe(true);
}, 60_000);

it('downloads the smaller encoder on a phone, and gives the engine the one the pack holds', async () => {
  const phone = await bootPhoneVideo();
  const { completeVideoPacks } = require('../../../../src/services/phoneVideoPacks');
  for (const os of ['ios', 'android'])
    for (const model of completeVideoPacks(os))
      expect(model.files.map((file: { name: string }) => file.name)).not.toContain(STANDARD_ENCODER);

  await phone.installPack(WAN);
  const { resolveVideoPack } = require('../../../../pro/video/videoPack');
  const installed = phone.app().downloadedVideoModels.find(model => model.id === WAN)!;
  expect((await resolveVideoPack(installed)).encoder).toMatch(new RegExp(`/${ENCODER}$`));
}, 60_000);

it('keeps the standard encoder of a pack downloaded before: nothing is fetched again', async () => {
  // The folder holds every file of the pack as an earlier version of the app left it.
  const phone = await bootPhoneVideo({ keptPack: WAN });
  await phone.provider.reconcile!();
  const kept = phone.app().videoDownloads[WAN]!;
  expect(kept.files.map((file: { name: string }) => file.name)).toContain(STANDARD_ENCODER);

  const before = phone.boundary.download!.active().length;
  await phone.provider.resume!(`video:${WAN}`);
  await until(() => phone.app().downloadedVideoModels.some(model => model.id === WAN), 10_000, 'the kept pack to install');
  expect(phone.boundary.download!.active().length).toBe(before);
  const { resolveVideoPack } = require('../../../../pro/video/videoPack');
  const installed = phone.app().downloadedVideoModels.find(model => model.id === WAN)!;
  expect((await resolveVideoPack(installed)).encoder).toMatch(new RegExp(`/${STANDARD_ENCODER}$`));
}, 60_000);

it('sends a pack with the smaller encoder under names older apps accept, and restores the name on arrival', async () => {
  const phone = await bootPhoneVideo();
  await phone.installPack(WAN);
  const { prepareVideoModelPackage } = require('../../../../pro/sync/videoModelTransferAdapter');
  const { resolvePackageNames } = require('../../../../pro/sync/modelPackageSink');

  const sent = await prepareVideoModelPackage(`video:${WAN}`);
  const at = sent.manifest.files.findIndex((file: { name: string }) => file.name === STANDARD_ENCODER);
  expect(at).toBeGreaterThan(-1);
  // The bytes sent are the ones on this phone.
  expect(sent.filePaths[at]).toMatch(new RegExp(`/${ENCODER}$`));

  const arrived = await resolvePackageNames('/another-phone', sent.manifest);
  expect(arrived.files.map((file: { resolved: string }) => file.resolved)).toEqual(
    sent.filePaths.map((path: string) => path.split('/').pop()),
  );
}, 60_000);
