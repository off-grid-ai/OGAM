/**
 * Why a model would not load, as the person is told.
 *
 * A llama model neither GPU nor CPU could open used to read as "Not enough memory" every time, because the
 * combined error said "may indicate insufficient memory" and the classifier matched the word. Now the cause
 * decides: only a real allocation failure is out of memory; a damaged or unsupported file says so, with the
 * next step.
 *
 * The phone is the boundary: llama.rn refuses the load with what llama.cpp says (harness/nativeBoundary). The
 * load runs through activeModelService, and the failure goes to the same card the chat shows.
 */
import { launchGeneration, type GenerationDevice } from '../../harness/generationDevice';

let d: GenerationDevice;

/** Load the downloaded model while llama.cpp refuses it with `message`; return the card the person sees. */
async function failedLoad(message?: string) {
  d = await launchGeneration({ load: false });
  d.boundary.llama!.scriptInitFailure(true, message);
  const error = await d.activeModelService.loadTextModel(d.modelId).then(() => null, (e: unknown) => e);
  expect(error).not.toBeNull();
  const { reportModelFailure } = require('../../../src/services/modelFailureHandler');
  return reportModelFailure('text', error) as { title: string; message: string; memoryPressure?: boolean };
}

it('a damaged model file says so, with the next step, not "Not enough memory"', async () => {
  const card = await failedLoad("gguf_init_from_file: invalid magic characters: '<htm', expected 'GGUF'");
  expect(card.title).toMatch(/damaged/);
  expect(card.message).toMatch(/download it again/);
  expect(card.memoryPressure).toBe(false);
});

it('a model only too new for the app asks for an update, never for gigabytes again', async () => {
  const card = await failedLoad("llama_model_load: error loading model: unknown model architecture: 'newkind'");
  expect(`${card.title} ${card.message}`).toMatch(/update the app/i);
  expect(`${card.title} ${card.message}`).not.toMatch(/download|delete|damaged/i);
  const { brokenModelAlert } = require('../../../src/services/brokenModel');
  const error = await d.activeModelService.loadTextModel(d.modelId).then(() => null, (e: unknown) => e);
  const sheet = brokenModelAlert(error, { id: d.modelId, name: 'New one', engine: 'llama', fileName: 'new.gguf' }, { setAlertState: () => {}, onChooseModel: () => {} });
  expect(sheet.message).toMatch(/update the app/i);
  expect(sheet.buttons.map((button: { text: string }) => button.text)).toEqual(['Choose another model', 'Cancel']);
});

it('a model of a kind this app cannot run asks for another one, not a fresh copy', async () => {
  const card = await failedLoad('Failed to load model: unsupported architecture');
  expect(card.message).toMatch(/another model/);
  expect(card.message).not.toMatch(/download|delete/i);
});

it("the engine's own words stay out of what the person reads, and are kept for the report", async () => {
  const card = await failedLoad('ggml_vulkan: something odd at 0x7f in blk.3');
  expect(`${card.title} ${card.message}`).not.toMatch(/ggml|blk|context|0x/);
  const error = await d.activeModelService.loadTextModel(d.modelId).then(() => null, (e: unknown) => e) as { detail: string };
  expect(error.detail).toContain('ggml_vulkan: something odd');
});

it('a real allocation failure reads as out of memory', async () => {
  const card = await failedLoad('ggml_backend_cpu_buffer_type_alloc_buffer: failed to allocate buffer of size 4294967296');
  expect(card.title).toMatch(/Not enough memory/);
  expect(card.memoryPressure).toBe(true);
});

it.each([
  ["llama_model_load: error loading model: tensor 'blk.0' data is not within the file bounds, model is corrupted or incomplete", 'model_file_damaged'],
  ["gguf_init_from_file: invalid magic characters: '<htm', expected 'GGUF'", 'model_file_damaged'],
  ["llama_model_load: error loading model: unknown model architecture: 'newkind'", 'engine_outdated'],
  ["llama_model_load: error loading model: missing tensor 'blk.0.attn_q.weight'", 'model_unsupported'],
  ['llama_init_from_model: failed to initialize the context: backend', 'engine_start_failed'],
  ['alloc_tensor_range: failed to allocate CPU buffer of size 4294967296', 'out_of_memory'],
  ['Failed to load model', 'model_load_unexplained'],
])('the numbers say which cause it was, as a fixed code: %s', async (message, code) => {
  d = await launchGeneration({ load: false });
  d.boundary.llama!.scriptInitFailure(true, message);
  const error = await d.activeModelService.loadTextModel(d.modelId).then(() => null, (e: unknown) => e);
  const { errorCode } = require('../../../src/services/analytics/values');
  expect(errorCode(error)).toBe(code);
});
