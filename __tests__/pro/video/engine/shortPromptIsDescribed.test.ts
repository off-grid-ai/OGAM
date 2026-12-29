/**
 * A short prompt for a video model that needs a described scene.
 *
 * SPEC (OGAM): I pick Wan 2.2 Turbo and send "a red kite over green hills". My chat model describes the
 * scene, and the video model draws from my words with that description after them. I never have to find a
 * switch. Turning "Rewrite video prompts" off sends my words alone, and stays off after a restart. A long
 * prompt of mine goes in as I wrote it. Without a chat model the clip is still made, and the app says why
 * the prompt was not described; so it does when the chat model answers with nothing but its thinking. Wan 2.1
 * needs no chat model: a line asking for real-looking footage follows my words, at every size.
 *
 * Real: the video services, the text engine service, the residency manager, the stores and their saved
 * state. Device boundary only: the native video and text engines, the disk, the RAM sensor, downloads.
 */
import { bootPhoneVideo, closePhoneVideo, WAN, type PhoneVideo } from '../../../harness/phoneVideoServices';
import { GB, type RamProfile } from '../../../harness/nativeBoundary';
import { createDownloadedModel } from '../../../utils/factories';

const TURBO = 'hum-ma/Wan2.2-TI2V-5B-Turbo-GGUF';
const IDEA = 'a red kite over green hills';
const SCENE = 'A bright red kite with a long tail sways in a clear blue sky above rolling green hills, wide shot.';

afterEach(() => closePhoneVideo());

async function phoneWith(videoModel: string, chatModel = true, ram?: RamProfile): Promise<PhoneVideo> {
  // The finished pack on the disk: Turbo's files carry checksums that a fake download cannot match.
  const phone = await bootPhoneVideo({ keptPack: videoModel, ram });
  const { CATALOG } = require('@offgrid/models');
  phone.app().addDownloadedVideoModel(CATALOG.find((entry: { id: string }) => entry.id === videoModel));
  phone.app().setActiveVideoModelId(videoModel);
  if (chatModel) {
    const model = createDownloadedModel({ id: 'm', filePath: '/docs/models/m.gguf', fileName: 'm.gguf' });
    phone.boundary.fs!.seedFile(model.filePath, model.fileSize);
    phone.app().addDownloadedModel(model);
    phone.app().setActiveModelId('m');
    phone.boundary.llama!.scriptCompletion({ text: SCENE });
  }
  return phone;
}

const make = async (phone: PhoneVideo, prompt = IDEA) => {
  await phone.seam.generate({ prompt, conversationId: phone.newChat() });
  return phone.engine.generations.at(-1)!.prompt;
};
const notices = () =>
  require('../../../../src/stores/modelFailureStore').useModelFailureStore.getState().failures.map((item: { message: string }) => item.message);

it('Wan 2.2 Turbo draws from my words with the chat model\'s description after them', async () => {
  const phone = await phoneWith(TURBO);
  expect(await make(phone)).toBe(`${IDEA}. ${SCENE}`);
  // The description is what the clip was made from, so the clip keeps it.
  expect(phone.app().generatedVideos[0].prompt).toBe(`${IDEA}. ${SCENE}`);
});

it('a prompt I described myself goes in as I wrote it', async () => {
  const phone = await phoneWith(TURBO);
  const mine = `${SCENE} The grass ripples in the wind below while two small white clouds drift past from left to right.`;
  expect(await make(phone, mine)).toBe(mine);
  expect(phone.boundary.llama!.calls.completion).toHaveLength(0);
});

it('switched off, my words go in alone, and the switch is still off after a restart', async () => {
  const phone = await phoneWith(TURBO);
  phone.app().updateSettings({ describeVideoPrompts: false });
  expect(await make(phone)).toBe(IDEA);
  await closePhoneVideo();

  const again = await bootPhoneVideo({ relaunch: true, keptPack: TURBO });
  expect(again.app().settings.describeVideoPrompts).toBe(false);
});

it('without a chat model the clip is still made, and the app says why it was not described', async () => {
  const phone = await phoneWith(TURBO, false);
  expect(await make(phone)).toBe(IDEA);
  expect(notices()).toEqual([expect.stringMatching(/original prompt.*no text model is selected/)]);
});

it('a chat model that fails never costs me the clip', async () => {
  const phone = await phoneWith(TURBO);
  phone.boundary.llama!.scriptCompletion({ throwMessage: 'context is full' });
  expect(await make(phone)).toBe(IDEA);
  expect(notices()).toEqual([expect.stringMatching(/original prompt/)]);
});

it('a chat model that only thinks never costs me the clip, and the app says it was not described', async () => {
  const phone = await phoneWith(TURBO);
  phone.boundary.llama!.scriptCompletion({ text: '<think>A kite. The user wants a scene, so first I' });
  expect(await make(phone)).toBe(IDEA);
  expect(notices()).toEqual([expect.stringMatching(/original prompt.*wrote no description/)]);
});

it('the chat model is asked to describe without thinking first, also when I keep thinking on for chats', async () => {
  const phone = await phoneWith(TURBO);
  phone.app().updateSettings({ thinkingEnabled: true });
  await make(phone);
  expect(phone.boundary.llama!.calls.completion.at(-1)![0]).toMatchObject({ enable_thinking: false });
});

/**
 * LiteRT gives a reply no length limit, so a model that thinks first still reaches its description. Gemma 4
 * thinks only when its system prompt carries "<|think|>" (its chat template's default is off).
 */
it('a chat model on LiteRT describes the scene, asked without thinking, and its thoughts stay out of the prompt', async () => {
  const phone = await phoneWith(TURBO, false);
  const model = createDownloadedModel({ id: 'g', engine: 'litert', filePath: '/docs/models/gemma-4-E2B-it.litertlm', fileName: 'gemma-4-E2B-it.litertlm' });
  phone.boundary.fs!.seedFile(model.filePath, model.fileSize);
  phone.app().addDownloadedModel(model);
  phone.app().setActiveModelId('g');
  phone.app().updateSettings({ thinkingEnabled: true });
  const { litert } = phone.boundary;
  litert.scriptTurn({ reasoning: 'The user wants a kite.', content: SCENE });
  expect(await make(phone)).toBe(`${IDEA}. ${SCENE}`);
  expect(String(litert.calls.resetConversation.at(-1))).not.toContain('<|think|>');
  // An imported model can write its thoughts into the reply itself.
  litert.scriptTurn({ content: `<think>${'The user wants a kite. '.repeat(120)}</think>\n${SCENE}` });
  expect(await make(phone)).toBe(`${IDEA}. ${SCENE}`);
});

it('Wan 2.1 gets a line asking for real footage, with no chat model on the phone', async () => {
  const phone = await phoneWith(WAN, false, { platform: 'android', totalBytes: 12 * GB, availBytes: 9 * GB });
  expect(await make(phone)).toMatch(/^a red kite over green hills\. Realistic video footage, /);
  expect(phone.engine.generations.at(-1)).toMatchObject({ width: 480, height: 272 });
  // The line is for the video model: the clip I keep is named by my own words.
  expect(phone.app().generatedVideos[0].prompt).toBe(IDEA);
  expect(notices()).toEqual([]);
  phone.app().updateSettings({ describeVideoPrompts: false });
  expect(await make(phone)).toBe(IDEA);
});

it('a drawn style is not also told to look real; a filmed one is, and neither shows the line on my clip', async () => {
  const phone = await phoneWith(WAN);
  const { mediaStyle } = require('@offgrid/models');
  const styled = async (id: string) => {
    const styleWords = mediaStyle('video', id).words;
    const clip = await phone.service.generate({ prompt: IDEA, conversationId: phone.newChat(), styleWords });
    expect(clip?.prompt).toBe(`${IDEA}, ${styleWords}`);
    return phone.engine.generations.at(-1)!.prompt;
  };
  expect(await styled('animation')).not.toContain('Realistic');
  expect(await styled('cinematic')).toMatch(/^a red kite over green hills\. Realistic video footage, .*, cinematic wide shot/);
});

it('Wan 2.1 at full size gets the line too, and my chat model is left alone', async () => {
  const phone = await phoneWith(WAN);
  expect(await make(phone)).toMatch(/^a red kite over green hills\. Realistic video footage, /);
  expect(phone.boundary.llama!.calls.completion).toHaveLength(0);
});

/** An install whose saved state still has the switch under its first name, as releases before this one wrote it. */
async function updatedFrom(oldSwitch: boolean): Promise<PhoneVideo> {
  await phoneWith(TURBO);
  await closePhoneVideo();
  const storage = require('@react-native-async-storage/async-storage');
  const saved = JSON.parse((await storage.getItem('local-llm-app-storage'))!);
  saved.state.settings.enhanceVideoPrompts = oldSwitch;
  await storage.setItem('local-llm-app-storage', JSON.stringify(saved));
  return bootPhoneVideo({ relaunch: true, keptPack: TURBO });
}

it('an install that still has the old default saved as off gets the description too', async () => {
  expect((await updatedFrom(false)).app().settings.describeVideoPrompts).toBeUndefined();
});

it('an install where I had turned the switch on keeps it on', async () => {
  expect((await updatedFrom(true)).app().settings.describeVideoPrompts).toBe(true);
});

it('the old default that an older paired device sends does not switch it off; my own choice there does', async () => {
  const phone = await phoneWith(TURBO);
  // Releases before this one sent every setting to Sync, chosen or not.
  phone.app().applySyncedModelSetting('enhanceVideoPrompts', { value_json: 'false' });
  expect(await make(phone)).toBe(`${IDEA}. ${SCENE}`);
  phone.app().applySyncedModelSetting('describeVideoPrompts', { value_json: 'false' });
  expect(await make(phone)).toBe(IDEA);
});
