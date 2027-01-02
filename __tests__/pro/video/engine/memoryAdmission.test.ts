/**
 * Whether the phone has the memory to make a clip, below the UI.
 *
 * SPEC (OGAM): before a clip starts, the phone checks it has the memory for it. On an iPhone each
 * stage of the clip holds its own weights in the app's footprint (Wan 2.2 Turbo's text-encoder stage
 * peaked 4.84 GB over the app's own on an iPhone 17 Pro Max, 27 Dec 2026), so the largest stage is
 * checked: with 5.9 GB free the clip is made without a word about memory, with 3 GB it is refused.
 * An Android phone copies the DiT, so it counts there. A phone that is truly short refuses before the
 * engine starts, says it is memory, and offers Run anyway, which makes it.
 *
 * Real: the video seam, the video services, the residency manager and memory budget, the stores.
 * Device boundary only: the RAM sensor, the native video engine, the disk, the native downloads.
 */
import { GB } from '../../../harness/nativeBoundary';
import { bootPhoneVideo, closePhoneVideo, until } from '../../../harness/phoneVideoServices';
import { createDownloadedModel } from '../../../utils/factories';

afterEach(() => closePhoneVideo());

async function phoneWith(platform: 'ios' | 'android', totalGb: number, freeGb: number) {
  const phone = await bootPhoneVideo({ ram: { platform, totalBytes: totalGb * GB, availBytes: freeGb * GB } });
  await phone.installPack();
  return { phone, chat: phone.newChat() };
}

it('an iPhone 17 Pro Max with 5.9 GB free makes the clip without a memory refusal', async () => {
  const { phone, chat } = await phoneWith('ios', 12, 5.9);
  const clip = (await phone.seam.generate({ prompt: 'a paper boat on a pond', conversationId: chat })) as { id: string };
  expect(phone.video(clip.id)).toBeDefined();
  expect(phone.failure()).toBeUndefined();
});

it('3 GB free is not enough for a clip on an iPhone or on Android: its largest stage does not fit', async () => {
  const ios = await phoneWith('ios', 12, 3);
  await expect(ios.phone.seam.generate({ prompt: 'a candle in the dark', conversationId: ios.chat })).rejects.toThrow(/memory/i);
  expect(ios.phone.engine.generations).toHaveLength(0);
  await closePhoneVideo();

  const android = await phoneWith('android', 12, 3);
  await expect(android.phone.seam.generate({ prompt: 'a candle in the dark', conversationId: android.chat })).rejects.toThrow(
    /memory/i,
  );
  expect(android.phone.engine.generations).toHaveLength(0);
});

it('a phone truly short of memory refuses before the engine starts, says why, and Run anyway makes the clip', async () => {
  const { phone, chat } = await phoneWith('ios', 6, 0.5);

  await expect(phone.seam.generate({ prompt: 'a fox in the snow', conversationId: chat })).rejects.toThrow(/memory/i);
  // Refused before the engine was asked: nothing started, nothing saved, nothing busy.
  expect(phone.engine.generations).toHaveLength(0);
  expect(phone.app().generatedVideos).toHaveLength(0);
  expect(phone.seam.isBusy()).toBe(false);
  expect(phone.service.getState().phase).toBe('failed');
  const card = phone.failure()!;
  expect(`${card.title} ${card.message}`).toMatch(/memory/i);
  expect(card.onLoadAnyway).toEqual(expect.any(Function));
  // In the clip's own chat only: it once showed in the next chat, over a clip that had not been refused.
  expect(card.conversationId).toBe(chat);

  card.onLoadAnyway!();
  await until(() => phone.service.getState().phase === 'succeeded', 10_000, 'the clip run anyway');
  expect(phone.engine.generations).toHaveLength(1);
  expect(phone.engine.generations[0].prompt).toMatch(/^a fox in the snow\. Realistic video footage/);
  const [clip] = phone.app().generatedVideos;
  expect(await phone.onDisk(clip.videoPath)).toBe(true);
  expect(phone.messages(chat).some(message => message.attachments?.some(item => item.id === clip.id))).toBe(true);
});

it('the memory the card says the phone can spare counts the chat model that would be unloaded', async () => {
  const TURBO = 'hum-ma/Wan2.2-TI2V-5B-Turbo-GGUF';
  const phone = await bootPhoneVideo({ keptPack: TURBO, ram: { platform: 'ios', totalBytes: 12 * GB, availBytes: 2.2 * GB } });
  const { CATALOG } = require('@offgrid/models');
  phone.app().addDownloadedVideoModel(CATALOG.find((entry: { id: string }) => entry.id === TURBO));
  phone.app().setActiveVideoModelId(TURBO);
  const chatModel = createDownloadedModel({ id: 'm', filePath: '/docs/models/m.gguf', fileName: 'm.gguf', fileSize: 1 * GB });
  phone.boundary.fs!.seedFile(chatModel.filePath, chatModel.fileSize);
  phone.app().addDownloadedModel(chatModel);
  phone.app().setActiveModelId('m');
  phone.boundary.llama!.scriptCompletion({ text: 'A white paper boat drifts slowly across a still pond, wide shot.' });

  // The chat model describes the idea, so it is loaded when the clip asks for memory.
  await expect(phone.seam.generate({ prompt: 'a paper boat on a pond', conversationId: phone.newChat() })).rejects.toThrow(/memory/i);
  expect(phone.boundary.llama!.calls.completion).toHaveLength(1);
  const spare = Number(/can spare about ([\d.]+) GB/.exec(phone.failure()!.message)![1]);
  expect(spare).toBeGreaterThanOrEqual(3.1);
});

/** A 12 GB OnePlus Nord 5 with Turbo on it, a fresh app and no chat model loaded. */
async function nord5(free: { androidSays: number; kernelSays: number }) {
  const TURBO = 'hum-ma/Wan2.2-TI2V-5B-Turbo-GGUF';
  const phone = await bootPhoneVideo({
    keptPack: TURBO,
    ram: { platform: 'android', totalBytes: 11.3 * GB, availBytes: free.androidSays * GB, kernelAvailBytes: free.kernelSays * GB },
  });
  const { CATALOG } = require('@offgrid/models');
  phone.app().addDownloadedVideoModel(CATALOG.find((entry: { id: string }) => entry.id === TURBO));
  phone.app().setActiveVideoModelId(TURBO);
  return { phone, clip: () => phone.seam.generate({ prompt: 'a paper boat on a pond', conversationId: phone.newChat() }) };
}

it('an Android clip is judged on the memory the kernel has free, as its engine is: a fresh 12 GB phone makes it', async () => {
  // 2 Jan 2027: 5.8 GB free, Android said 5.1, and every clip was refused. Run anyway then started each one.
  const { phone, clip } = await nord5({ androidSays: 5.1, kernelSays: 5.8 });
  await clip();
  expect(phone.failure()).toBeUndefined();
  expect(phone.engine.generations).toHaveLength(1);
});

it('an Android clip is refused when the kernel has too little free, whatever Android says', async () => {
  const { phone, clip } = await nord5({ androidSays: 6.5, kernelSays: 4.8 });
  await expect(clip()).rejects.toThrow(/needs about 5\.0 GB of memory\. This phone can spare about 4\.3 GB/);
  expect(phone.engine.generations).toHaveLength(0);
});

it('a full-size Wan 2.1 clip is refused on a 12 GB phone, iPhone or Android, before turning it into pictures ends the app', async () => {
  // That step alone holds about 11 GB at 832x480. Counted as 3 GB, the clip started and the phone closed the app.
  for (const platform of ['ios', 'android'] as const) {
    const { phone, chat } = await phoneWith(platform, 12, 8);
    phone.app().updateSettings({ videoParams: { default: { width: 832, height: 480 } } });
    // Full size is over twice the work of this phone's own size, so its time is asked first; a yes still meets the memory check.
    await expect(phone.seam.generate({ prompt: 'a lighthouse at night', conversationId: chat })).rejects.toThrow(/longer on this phone/);
    phone.failure()!.onLoadAnyway!();
    await until(() => /needs about 1[01]\.\d GB/.test(phone.failure()?.message ?? ''), 10_000, 'the memory refusal');
    expect(phone.engine.generations).toHaveLength(0);
    await closePhoneVideo();
  }
});

/**
 * An iPhone 17 Pro Max whose chat model is on LiteRT, and the memory iOS reports (GB) before its load, after it, and
 * once the model is gone. `phone` is what the whole phone has free, when iOS says.
 */
async function afterLiteRT(free: { before: number; loaded: number; gone: number; later?: number; phone?: number }, unloaded: Promise<void> = Promise.resolve()) {
  const TURBO = 'hum-ma/Wan2.2-TI2V-5B-Turbo-GGUF';
  const ram = (gb: number) => ({ platform: 'ios' as const, totalBytes: 12 * GB, availBytes: gb * GB, systemAvailBytes: free.phone && free.phone * GB });
  const phone = await bootPhoneVideo({ keptPack: TURBO, ram: ram(free.before) });
  const { CATALOG } = require('@offgrid/models');
  phone.app().addDownloadedVideoModel(CATALOG.find((entry: { id: string }) => entry.id === TURBO));
  phone.app().setActiveVideoModelId(TURBO);
  const model = createDownloadedModel({ id: 'q', engine: 'litert', filePath: '/docs/models/Qwen3.5-0.8B-VL_int8.litertlm', fileName: 'Qwen3.5-0.8B-VL_int8.litertlm', fileSize: 1.3 * GB });
  phone.boundary.fs!.seedFile(model.filePath, model.fileSize);
  phone.app().addDownloadedModel(model);
  phone.app().setActiveModelId('q');
  const native = require('react-native').NativeModules.OgaiLiteRt;
  const load = native.loadModel.getMockImplementation();
  native.loadModel.mockImplementation((...args: unknown[]) => {
    phone.boundary.setRam(ram(free.loaded));
    return load(...args);
  });
  native.unloadModel.mockImplementation(async () => {
    await unloaded;
    phone.boundary.setRam(ram(free.gone));
    if (free.later) setTimeout(() => phone.boundary.setRam(ram(free.later!)), 300);
  });
  phone.boundary.litert.scriptTurn({ content: 'A lighthouse on a cliff at dusk, its light turning slowly, wide shot.' });
  // The chat model describes the idea, so it is loaded when the clip asks for memory.
  const chat = phone.newChat();
  return {
    phone,
    setFree: (gb: number) => phone.boundary.setRam(ram(gb)),
    clip: (input: { enhancePrompt?: boolean } = {}) => phone.seam.generate({ prompt: 'a lighthouse at dusk', conversationId: chat, ...input }),
    chats: require('../../../../src/services/activeModelService').activeModelService as typeof import('../../../../src/services/activeModelService').activeModelService,
    models: require('../../../../src/services/modelResidency').modelResidencyManager as typeof import('../../../../src/services/modelResidency').modelResidencyManager,
  };
}
const spareIn = (message: string): number => Number(/can spare about ([\d.]+) GB/.exec(message)![1]);

it('an iPhone clip after a LiteRT chat has the memory that model took, which iOS still counts as used', async () => {
  // 2 Jan 2027: "needs about 4.6 GB, can spare about 4.2", and Run anyway then made the clip.
  const { phone, clip } = await afterLiteRT({ before: 5.4, loaded: 4.1, gone: 4.3 });
  await clip();
  expect(phone.failure()).toBeUndefined();
  expect(phone.engine.generations).toHaveLength(1);
});

it.each([
  ['there was too little before the model loaded', { before: 4.5, loaded: 3.3, gone: 3.5 }, 4.4],
  ['the model took less than is missing', { before: 5.4, loaded: 5.2, gone: 4.1 }, 4.2],
  ['part came back by itself, which counts once', { before: 4.5, loaded: 3.3, gone: 3.5, later: 4.2 }, 4.4],
])('that clip is still refused when %s', async (_why, free, spare) => {
  const { phone, clip } = await afterLiteRT(free);
  await expect(clip()).rejects.toThrow(/memory/i);
  expect(phone.engine.generations).toHaveLength(0);
  expect(Number(/can spare about ([\d.]+) GB/.exec(phone.failure()!.message)![1])).toBeCloseTo(spare, 1);
}, 30_000);

it('that clip waits until the LiteRT model is gone: its memory does not count before that', async () => {
  let gone = () => {};
  const { phone, clip } = await afterLiteRT({ before: 5.4, loaded: 4.1, gone: 4.3 }, new Promise<void>(resolve => { gone = resolve; }));
  const made = clip();
  const { unloadModel } = require('react-native').NativeModules.OgaiLiteRt;
  await until(() => unloadModel.mock.calls.length > 0, 10_000, 'the unload asked for');
  await new Promise(resolve => setTimeout(resolve, 500));
  expect(phone.engine.generations).toHaveLength(0);
  gone();
  await made;
  expect(phone.engine.generations).toHaveLength(1);
});

it.each([
  ['is made, for the model gives back what its load took, not its estimated size', 4.95, undefined],
  ['is refused when the whole phone is still short once it is gone', 4.07, 4.0],
])('a clip beside a LiteRT model that took more than its size %s', async (_which, phoneGb, spare) => {
  // iPhone 17 Pro Max, 2 Jan 2027: the load took 3.2 GB and was counted as 2.1, so a second clip in the chat was refused.
  const { phone, clip } = await afterLiteRT({ before: 5.49, loaded: 2.29, gone: 4.3, phone: phoneGb });
  const made = clip();
  if (spare === undefined) await made;
  else {
    await expect(made).rejects.toThrow(/memory/i);
    expect(spareIn(phone.failure()!.message)).toBeCloseTo(spare, 1);
  }
  expect(phone.engine.generations).toHaveLength(spare === undefined ? 1 : 0);
  // It had to go before anyone could tell.
  expect(require('react-native').NativeModules.OgaiLiteRt.unloadModel).toHaveBeenCalledTimes(1);
}, 30_000);

it('that clip is refused when the whole phone is short of free pages, whatever the app itself may still take', async () => {
  const { phone, clip } = await afterLiteRT({ before: 5.4, loaded: 4.1, gone: 4.3, phone: 3.6 });
  await expect(clip()).rejects.toThrow(/memory/i);
  expect(phone.engine.generations).toHaveLength(0);
  expect(spareIn(phone.failure()!.message)).toBeCloseTo(3.5, 1);
});

it('what the app itself took since the chat model loaded is in use, not held back', async () => {
  const { phone, clip, chats, setFree } = await afterLiteRT({ before: 5.4, loaded: 4.1, gone: 3.5 });
  await chats.loadTextModel('q');
  setFree(3.3); // Pictures and documents took 0.8 GB.
  await expect(clip()).rejects.toThrow(/memory/i);
  expect(phone.engine.generations).toHaveLength(0);
  // 3.5 free and 1.1 of the model's 1.3 held back, less the margin.
  expect(spareIn(phone.failure()!.message)).toBeCloseTo(4.5, 1);
});

it.each([
  ['a second clip in the same chat, for which the chat model loads again,', {}],
  ['the next shot of a film, which needs no chat model,', { enhancePrompt: false }],
])('%s is made when the first was', async (_which, input) => {
  const { phone, clip } = await afterLiteRT({ before: 5.4, loaded: 4.1, gone: 4.3 });
  await clip();
  phone.boundary.litert.scriptTurn({ content: 'A lighthouse at dusk, waves below, wide shot.' });
  await clip(input);
  phone.boundary.litert.scriptTurn({ content: 'A lighthouse at night, waves below, wide shot.' });
  await clip(input);
  expect(phone.failure()).toBeUndefined();
  expect(phone.engine.generations).toHaveLength(3);
});

it.each([
  ['the app holds more memory after the first', 3.6, 4.6],
  ['iOS took the held back memory back during the first, and something else used it', 5.4, 4.1],
])('a second clip is refused when %s', async (_why, afterFirst, spare) => {
  const { phone, clip, models, setFree } = await afterLiteRT({ before: 5.4, loaded: 4.1, gone: 4.3 });
  await clip();
  setFree(afterFirst);
  await models.freeWithHeldBackMB();
  if (afterFirst > 4.3) setFree(4.2);
  await expect(clip({ enhancePrompt: false })).rejects.toThrow(/memory/i);
  expect(phone.engine.generations).toHaveLength(1);
  expect(spareIn(phone.failure()!.message)).toBeCloseTo(spare, 1);
}, 30_000);

it.each([
  ['for the clip, after the chat model', false],
  ['for the clip, when the chat model was ejected before', true],
])('a voice that goes %s gives back its own memory, not the chat model\'s', async (_when, ejected) => {
  const { phone, clip, chats, models, setFree } = await afterLiteRT({ before: 5.0, loaded: 3.8, gone: 3.1 });
  await chats.loadTextModel('q');
  setFree(3.0);
  models.register({ key: 'tts', type: 'tts', sizeMB: 820 }, async () => setFree(3.9));
  if (ejected) await chats.unloadTextModel(true);
  await clip({ enhancePrompt: false });
  expect(models.isResident('tts')).toBe(false);
  expect(phone.failure()).toBeUndefined();
  expect(phone.engine.generations).toHaveLength(1);
});

it('a voice never counts for more than its size: the rest was held back memory coming back', async () => {
  const { phone, clip, chats, models, setFree } = await afterLiteRT({ before: 4.5, loaded: 3.3, gone: 3.2 });
  await chats.loadTextModel('q');
  setFree(3.0);
  models.register({ key: 'tts', type: 'tts', sizeMB: 307 }, async () => setFree(4.0));
  await expect(clip({ enhancePrompt: false })).rejects.toThrow(/memory/i);
  expect(phone.engine.generations).toHaveLength(0);
  // 4.0 free, and 1.0 held back of which 0.5 came back with the voice's 0.3.
  expect(spareIn(phone.failure()!.message)).toBeCloseTo(4.4, 1);
}, 30_000);

it('every shot of a two-shot film is made when the first was', async () => {
  const { phone, setFree } = await afterLiteRT({ before: 5.3, loaded: 4.1, gone: 4.2 });
  const story = await phone.films.createStory({ sentence: 'a lighthouse at dusk', conversationId: phone.newChat() });
  for (const extra of story.shots.slice(2)) phone.films.removeShot(story.id, extra.id);
  const native = require('react-native').NativeModules.OgaiSdCpp;
  const generate = native.generate;
  native.generate = async (...args: unknown[]) => {
    setFree(0.7); // The clip reuses the held back memory.
    try { return await generate(...args); } finally { setFree(4.2); }
  };
  await phone.films.startRender(story.id, 'now');
  const film = () => phone.studio().stories[story.id];
  await until(() => film()?.state === 'done' || !!phone.failure(), 20_000, 'the film');
  expect(phone.failure()).toBeUndefined();
  expect(film()?.state).toBe('done');
  expect(phone.engine.generations).toHaveLength(2);
}, 40_000);
