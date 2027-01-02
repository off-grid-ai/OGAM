/**
 * A film made on the phone, below the UI.
 *
 * SPEC (OGAM): a film is its shots made one by one, in the storyboard's order, then joined into one
 * film that is saved on the phone and shown as a card in its chat. When my image model is drawing the
 * storyboard's stills and I tap Make it real, the film waits for the stills (they share the phone's one
 * engine) and is then made; it never fails with "already running". Stop during that wait stops the
 * film: no clip is made after it. While a film is made, a clip asked for in chat is refused with a reason.
 *
 * Real: the video seam, the film renderer, the video and image services, the stores, Pro activation.
 * Device boundary only: the native image-and-video engine and film composer, the disk, the RAM sensor,
 * the native downloads.
 */
import { GB } from '../../../harness/nativeBoundary';
import { bootPhoneVideo, closePhoneVideo, until, type PhoneVideo } from '../../../harness/phoneVideoServices';

afterEach(() => closePhoneVideo());

const IMAGE_ID = 'phone-sd-pack';
const TURBO = 'hum-ma/Wan2.2-TI2V-5B-Turbo-GGUF';

/** An iPhone with Wan 2.1 downloaded and picked; with `stills`, an sd.cpp image pack picked too. */
async function ready(stills = false) {
  const phone = await bootPhoneVideo({ ram: { platform: 'ios', totalBytes: 12 * GB, availBytes: 5.9 * GB } });
  await phone.installPack();
  if (stills) {
    // The disk a finished image download leaves: every file of an sd.cpp catalog pack, and its record.
    const { getSDImageModels } = require('../../../../src/services/huggingFaceModelBrowser');
    const { sdImagePackFor } = require('@offgrid/models');
    const template = getSDImageModels().find(
      (model: { fileName: string; huggingFaceFiles?: unknown[] }) => sdImagePackFor(model.fileName) && model.huggingFaceFiles?.length,
    );
    const directory = `${phone.boundary.fs!.DocumentDirectoryPath}/image_models/${IMAGE_ID}`;
    for (const file of template.huggingFaceFiles as Array<{ path: string }>) phone.boundary.fs!.seedFile(`${directory}/${file.path}`, 1024 * 1024);
    const { createONNXImageModel } = require('../../../utils/factories');
    const model = createONNXImageModel({ id: IMAGE_ID, name: 'Phone Image', modelPath: directory, backend: 'sd', size: GB });
    await require('@react-native-async-storage/async-storage').setItem('@local_llm/downloaded_image_models', JSON.stringify([model]));
    // What Home does: list the downloaded image models, then pick one.
    const { modelManager } = require('../../../../src/services/modelManager');
    phone.app().setDownloadedImageModels(await modelManager.getDownloadedImageModels());
    phone.app().setActiveImageModelId(IMAGE_ID);
  }
  const chat = phone.newChat();
  const story = await phone.films.createStory({ sentence: 'a cat chasing a butterfly through a garden', conversationId: chat });
  return { phone, chat, story };
}

const storyOf = (current: PhoneVideo, id: string) => current.studio().stories[id];

it('makes each shot in order, joins them into one saved film, and shows its card in the chat', async () => {
  const { phone, chat, story } = await ready();
  expect(story.shots.length).toBeGreaterThan(1);
  expect(phone.engine.generations).toHaveLength(0);

  await phone.films.startRender(story.id, 'now');
  await until(() => storyOf(phone, story.id)?.state === 'done', 20_000, 'the film');

  const done = storyOf(phone, story.id);
  // Each shot made once, in the storyboard's order.
  expect(phone.engine.generations.map(input => input.prompt)).toEqual(done.shots.map(item => item.prompt));
  const clips = done.shots.map(item => phone.video(item.clipId!)!);
  for (const clip of clips) expect(await phone.onDisk(clip.videoPath)).toBe(true);
  // Joined once, from those clips, in that order.
  expect(phone.engine.films).toHaveLength(1);
  expect(phone.engine.films[0].clips.map(item => item.path)).toEqual(clips.map(clip => clip.videoPath));
  // The film is saved and on the phone, and its card is in the chat.
  const film = phone.video(done.filmId!)!;
  expect(await phone.onDisk(film.videoPath)).toBe(true);
  expect(film.durationSeconds).toBeGreaterThan(0);
  expect(phone.messages(chat).filter(message => message.videoStoryId === story.id)).toHaveLength(1);
  expect(phone.seam.isBusy()).toBe(false);
});

it('Make it real while the stills are drawn waits for them, then makes the film', async () => {
  const { phone, story } = await ready(true);
  phone.engine.holdImages();
  phone.films.makeDraftStills(story.id).catch(() => undefined);
  await until(() => phone.engine.images.length > 0, 10_000, 'a still being drawn');

  await phone.films.startRender(story.id, 'now');
  // Waiting: the film is on its way, but no clip asks the busy engine.
  await new Promise(resolve => setTimeout(resolve, 100));
  expect(storyOf(phone, story.id).state).toBe('rendering');
  expect(phone.seam.isBusy()).toBe(true);
  expect(phone.engine.generations).toHaveLength(0);

  phone.engine.releaseImages();
  await until(() => ['done', 'failed'].includes(storyOf(phone, story.id)?.state), 20_000, 'the film');
  const done = storyOf(phone, story.id);
  expect(done.error).toBeUndefined();
  expect(done.state).toBe('done');
  // Every still was drawn, then every shot made, then joined.
  expect(phone.engine.images).toHaveLength(done.shots.length);
  expect(phone.engine.generations).toHaveLength(done.shots.length);
  expect(phone.engine.films).toHaveLength(1);
});

it('a still cut off because the app left the screen is drawn again on return, with no red card', async () => {
  const { phone, story } = await ready(true);
  phone.engine.holdImages();
  const stills = phone.films.makeDraftStills(story.id);
  await until(() => phone.engine.images.length === 1, 10_000, 'a still being drawn');
  phone.boundary.emitAppStateChange('background');
  await new Promise(resolve => setTimeout(resolve, 100));
  expect(phone.engine.images).toHaveLength(1); // nothing is asked of the chip while the app is away
  phone.engine.releaseImages();
  phone.boundary.emitAppStateChange('active');
  await stills;
  const shots = storyOf(phone, story.id).shots;
  expect(shots.every(item => !!item.stillPath)).toBe(true);
  expect(phone.engine.images).toHaveLength(shots.length + 1);
  expect(phone.engine.images[1]).toMatchObject({ prompt: phone.engine.images[0].prompt, seed: phone.engine.images[0].seed });
  expect(require('../../../../src/stores/modelFailureStore').useModelFailureStore.getState().failures).toEqual([]);
});

it("a story is made in the model's own size turned to its shape, and a shot made again is a new one", async () => {
  const phone = await bootPhoneVideo({ keptPack: TURBO, ram: { platform: 'ios', totalBytes: 12 * GB, availBytes: 9 * GB } });
  const { CATALOG } = require('@offgrid/models');
  phone.app().addDownloadedVideoModel(CATALOG.find((entry: { id: string }) => entry.id === TURBO));
  phone.app().setActiveVideoModelId(TURBO);
  await require('../../../../src/services/hardware').hardwareService.getDeviceInfo();
  const story = await phone.films.createStory({ sentence: 'a paper boat on a pond', conversationId: phone.newChat() });
  await phone.films.startRender(story.id, 'now');
  await until(() => ['done', 'failed'].includes(storyOf(phone, story.id)?.state), 20_000, 'the film');
  const made = storyOf(phone, story.id);
  expect(made.error).toBeUndefined();
  // Wan 2.2 makes smeared colours at the 288x512 stories had (iPhone, 2 Jan 2027).
  for (const sent of phone.engine.generations) expect(sent).toMatchObject({ width: 544, height: 960, fps: 8 });
  expect(phone.video(made.filmId!)).toMatchObject({ width: 544, height: 960 });
  const [first, ...others] = phone.engine.generations;
  for (const sent of others) expect(sent.seed).toBe(first.seed); // the shots of a story share a look

  const before = phone.engine.generations.length;
  await phone.films.redoShot(story.id, made.shots[0].id);
  await until(() => storyOf(phone, story.id)?.state === 'done' && !!storyOf(phone, story.id).filmId, 20_000, 'the film again');
  expect(phone.engine.generations).toHaveLength(before + 1);
  const again = phone.engine.generations[before];
  expect(again.prompt).toBe(first.prompt);
  expect(again.seed).not.toBe(first.seed);
});

it('Tonight promises no time before the charger is in, and then counts from when the film starts', async () => {
  const { phone, story } = await ready();
  const DeviceInfo = require('react-native-device-info');
  jest.useFakeTimers({ doNotFake: ['setTimeout', 'clearTimeout', 'setImmediate', 'clearImmediate', 'nextTick', 'queueMicrotask', 'Date', 'performance', 'hrtime'] });
  try {
    await phone.films.startRender(story.id, 'tonight');
    expect(storyOf(phone, story.id)).toMatchObject({ state: 'waiting' });
    expect(storyOf(phone, story.id).readyBy).toBeUndefined(); // "ready by 10:20", said in the morning (iPhone, 2 Jan 2027)

    phone.engine.hold();
    DeviceInfo.getPowerState.mockResolvedValueOnce({ batteryState: 'charging' });
    const before = Date.now();
    jest.advanceTimersByTime(60_000);
    await until(() => storyOf(phone, story.id).state === 'rendering', 10_000, 'the film to start');
    await until(() => (storyOf(phone, story.id).readyBy ?? 0) > before, 10_000, 'its ready-by time');
    await phone.films.stopRender(story.id);
  } finally {
    jest.useRealTimers();
  }
});

it('films that wait for the charger when the video model is deleted each say what is missing', async () => {
  const { phone, chat, story } = await ready();
  const other = await phone.films.createStory({ sentence: 'a paper boat on a pond', conversationId: chat });
  const DeviceInfo = require('react-native-device-info');
  jest.useFakeTimers({ doNotFake: ['setTimeout', 'clearTimeout', 'setImmediate', 'clearImmediate', 'nextTick', 'queueMicrotask', 'Date', 'performance', 'hrtime'] });
  try {
    for (const { id } of [story, other]) await phone.films.startRender(id, 'tonight');
    await require('../../../../pro/video/videoProvider').videoProvider.remove(phone.app().activeVideoModelId);
    expect(phone.app().downloadedVideoModels).toEqual([]);

    DeviceInfo.getPowerState.mockResolvedValueOnce({ batteryState: 'charging' });
    jest.advanceTimersByTime(60_000);
    for (const { id } of [story, other]) {
      await until(() => storyOf(phone, id).state === 'failed', 5_000, 'the film to say what is missing');
      expect(storyOf(phone, id).error).toBe('Select a video model in Models.');
    }
  } finally {
    jest.useRealTimers();
  }
});

it("moves its ready-by time with the pace of the shot being made, and counts the other shots at that pace", async () => {
  const { phone, story } = await ready();
  // A cool phone made the last film quickly, so this one is promised soon.
  const shots = story.shots;
  phone.studio().recordSpeed('phone', 1_000);
  let clock = Date.now();
  const now = jest.spyOn(Date, 'now').mockImplementation(() => clock);
  try {
    phone.engine.hold();
    await phone.films.startRender(story.id, 'now');
    await until(() => phone.service.getState().progress?.step === 1, 10_000, 'the first step');
    const total = phone.service.getState().progress!.total;
    const promised = storyOf(phone, story.id).readyBy!;

    // The warm phone takes 100 s a step: 200 s for two.
    clock += 200_000;
    phone.boundary.litertEvents.emit('OgaiVideoProgress', { stage: 'generating', step: 2, total });
    const left = storyOf(phone, story.id).readyBy! - clock;
    const shotMs = 100_000 * (total + 1);
    const others = shots.slice(1).reduce((sum, item) => sum + (shotMs * item.seconds) / shots[0].seconds, 0);
    expect(clock + left).toBeGreaterThan(promised);
    expect(left).toBeGreaterThanOrEqual(100_000 * (total - 1) + others);
    // And no more than the joining on top of it.
    expect(left).toBeLessThan(100_000 * (total - 1) + others + 2 * 60_000);
  } finally {
    now.mockRestore();
    await phone.films.stopRender(story.id);
  }
});

it('a film made from a wide clip stays wide, whatever shape was chosen before, and that shape is the one advised', async () => {
  const { phone, story } = await ready();
  phone.studio().setFormat('portrait');
  const clip = { id: 'wide', prompt: 'a paper boat', modelId: TURBO, width: 960, height: 544, frames: 17, fps: 8, durationSeconds: 2, videoPath: '/documents/wide.mp4', createdAt: new Date().toISOString() } as never;
  phone.app().addGeneratedVideo(clip);
  const film = await phone.films.createStory({ sentence: 'a paper boat on a pond', openingClips: [clip] });
  expect(film.format).toBe('landscape');
  expect(phone.films.suitedFormat(film)).toBe('landscape');
  expect(phone.films.suitedFormat(story)).toBe('portrait');
});

describe.each([
  ["the chat's Stop", (current: PhoneVideo) => current.seam.cancel()],
  ["the film's own Stop", (current: PhoneVideo, storyId: string) => current.films.stopRender(storyId)],
])('%s while the film waits for its stills', (_name, stop) => {
  it('stops the film: no clip is made after it', async () => {
    const { phone, story } = await ready(true);
    phone.engine.holdImages();
    phone.films.makeDraftStills(story.id).catch(() => undefined);
    await until(() => phone.engine.images.length > 0, 10_000, 'a still being drawn');
    await phone.films.startRender(story.id, 'now');
    expect(storyOf(phone, story.id).state).toBe('rendering');

    await stop(phone, story.id);
    expect(storyOf(phone, story.id).state).toBe('draft');
    // The film lets go at once, while the stills are still drawn: a chat clip is no longer told
    // "A film is being made".
    await until(() => phone.films.renderingStoryId() === null, 2_000, 'the film to let go after Stop');

    phone.engine.releaseImages();
    await until(() => storyOf(phone, story.id).shots.every(item => !!item.stillPath), 10_000, 'the stills to finish');
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(phone.engine.generations).toHaveLength(0);
    expect(phone.engine.films).toHaveLength(0);
    expect(storyOf(phone, story.id).state).toBe('draft');
  });
});

it('a clip asked for in chat while a film is made is refused with a reason', async () => {
  const { phone, chat, story } = await ready();
  phone.engine.hold();
  await phone.films.startRender(story.id, 'now');
  await until(() => phone.engine.generations.length === 1, 10_000, 'the first shot');

  await expect(phone.seam.generate({ prompt: 'a dog on a skateboard', conversationId: chat })).rejects.toThrow(/film/i);
  expect(phone.engine.generations).toHaveLength(1);

  phone.engine.release();
  await until(() => storyOf(phone, story.id)?.state === 'done', 20_000, 'the film');
  expect(phone.engine.generations.map(input => input.prompt)).not.toContain('a dog on a skateboard');
});
