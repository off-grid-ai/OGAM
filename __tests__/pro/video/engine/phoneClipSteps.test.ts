/**
 * How many steps a clip takes when this phone draws it.
 *
 * SPEC (OGAM): every model draws with its publisher's settings, but Wan and LingBot publish 40 to 50 steps
 * and a phone would need most of an hour. A phone draws them in 20. Turbo is made for 4 and keeps 4. The
 * steps I set myself are always used. Settings
 * recommends the number the clip really takes (VideoGenerationSection.test.tsx).
 *
 * Real: the video services, the shared model settings, the residency manager and the stores. Device
 * boundary only: the native video engine, the disk, the RAM sensor, downloads.
 */
import { CATALOG, videoModelDefaults } from '@offgrid/models';
import { bootPhoneVideo, closePhoneVideo } from '../../../harness/phoneVideoServices';

afterEach(() => closePhoneVideo());

const WAN21 = 'off-grid-ai/Wan2.1-T2V-1.3B-GGUF-Q4';
const TURBO = 'hum-ma/Wan2.2-TI2V-5B-Turbo-GGUF';
const weightOf = (id: string) => CATALOG.find(entry => entry.id === id)!.files.find(file => file.role === 'primary')!.name;

async function clipOn(id: string, mine?: { steps: number }) {
  const phone = await bootPhoneVideo({ keptPack: id });
  phone.app().addDownloadedVideoModel(require('@offgrid/models').CATALOG.find((entry: { id: string }) => entry.id === id));
  phone.app().setActiveVideoModelId(id);
  if (mine) phone.app().updateSettings({ videoParams: { [weightOf(id)]: mine } });
  await phone.seam.generate({ prompt: 'a red kite over green hills', conversationId: phone.newChat() });
  return phone.engine.generations.at(-1)!;
}

it('Wan 2.1 takes 20 steps on a phone, not the 50 it publishes, and keeps the rest of its settings', async () => {
  const published = videoModelDefaults(weightOf(WAN21));
  expect(published.steps).toBe(50);
  expect(await clipOn(WAN21)).toMatchObject({ steps: 20, guidance: published.guidance, fps: published.fps });
});

it('Turbo keeps the 4 steps it is made for', async () => {
  expect((await clipOn(TURBO)).steps).toBe(4);
});

it('the steps I set are the steps it takes', async () => {
  expect((await clipOn(WAN21, { steps: 35 })).steps).toBe(35);
});

it('no video model a phone can hold starts above 20 steps', () => {
  const { completeVideoPacks, phoneVideoFit } = require('../../../../src/services/phoneVideoPacks');
  const packs = [...completeVideoPacks('ios'), ...completeVideoPacks('android')];
  expect(packs.length).toBeGreaterThan(0);
  for (const pack of packs) expect(phoneVideoFit(weightOf(pack.id), 12).steps).toBeLessThanOrEqual(20);
});
