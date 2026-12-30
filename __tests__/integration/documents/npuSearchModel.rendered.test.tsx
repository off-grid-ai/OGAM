/**
 * The search model on Qualcomm's AI chip.
 *
 * SPEC: a phone whose chip takes the prepared file is offered it; no other phone is. Choosing it moves
 * search to the chip only once the chip's answer matches the CPU's on this phone; a chip that fails or gives
 * something else keeps the model in use and says why. If the chip later will not start, or stops partway,
 * search goes on, on the CPU.
 *
 * Everything we own runs. Device leaves only: ONNX Runtime (harness/npuSearch), llama.rn, memfs, SQLite.
 */
import { createHash } from 'crypto';
import { installNativeBoundary, requireRTL, GB } from '../../harness/nativeBoundary';
import { installDocumentEngine } from '../../harness/documentEngine';
import { installNpuSearch } from '../../harness/npuSearch';

const BODY = 'prepared for hexagon';
const MODEL = {
  id: 'org/minilm@aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/minilm-hexagon.onnx',
  name: 'MiniLM L6 for the AI chip',
  size: 36_000_000,
  downloadUrl: 'https://huggingface.co/org/minilm/resolve/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/minilm-hexagon.onnx',
  sha256: createHash('sha256').update(BODY).digest('hex'),
};

function setup(socModel = 'SM8635') {
  const boundary = installNativeBoundary({
    llama: true, fs: true, deviceHardware: 'qcom', socModel, ram: { platform: 'android', totalBytes: 12 * GB, availBytes: 8 * GB },
  });
  installDocumentEngine(boundary.fs!, { llama: boundary.llama!.module });
  const npu = installNpuSearch(boundary);
  boundary.fs!.seedFile(`${boundary.fs!.module.DocumentDirectoryPath}/all-MiniLM-L6-v2-Q8_0.gguf`, 25_000_000); // copied out of the app at first use
  boundary.fs!.serveRemoteFile(MODEL.downloadUrl, { body: BODY, reportedSize: MODEL.size });
  const { embeddingModelChanger } = require('../../../src/services/documents/embeddingModel');
  const { embeddingService } = require('../../../src/services/rag/embedding');
  const store = require('../../../src/services/documents/store');
  const residents = () => require('../../../src/services/modelResidency').modelResidencyManager.getResidents();
  return { npu, embeddingModelChanger, embeddingService, store, residents };
}

describe('choosing it', () => {
  it('moves search to the chip once its answer matches, and closes it with the model', async () => {
    const h = setup();
    await h.embeddingModelChanger.install(MODEL);

    expect(h.store.activeEmbeddingModel()).toMatchObject({ id: MODEL.id });
    const before = h.npu.runs;
    expect(await h.embeddingService.embedBatch(['a fox', 'x'.repeat(900)])).toHaveLength(2);
    expect([h.npu.runs - before, h.embeddingService.usesNpu()]).toEqual([2, true]);

    await h.embeddingService.unload();
    expect(h.npu.open).toBe(0);
  });

  it.each([
    ['gives something else', { wrong: true }, 'gave wrong results'],
    ['leaves the work to the CPU', { device: 'cpu' }, 'it ran on cpu'],
    ['will not start', { openError: 'QNN error 4000' }, 'QNN error 4000'],
  ])('a chip that %s keeps the model in use and says why', async (_name, fault, reason) => {
    const h = setup();
    Object.assign(h.npu, fault);

    await expect(h.embeddingModelChanger.install(MODEL)).rejects.toThrow(reason);

    expect(h.embeddingModelChanger.getChange().error).toContain('The previous model is still active.');
    expect(h.store.activeEmbeddingModel()).toBeNull();
    expect([h.npu.open, h.residents()]).toEqual([0, []]);
  });
});

describe('when the chip fails later', () => {
  it('search goes on, on the CPU: it will not start, or it stops partway', async () => {
    const h = setup();
    await h.embeddingModelChanger.install(MODEL);

    h.npu.runError = 'The DSP restarted';
    expect(await h.embeddingService.embed('a fox')).toHaveLength(384);
    expect([h.npu.open, h.embeddingService.usesNpu()]).toEqual([0, false]);

    await h.embeddingService.unload();
    Object.assign(h.npu, { runError: '', openError: 'QNN error 4000' });
    await h.embeddingService.load();
    expect(await h.embeddingService.embed('a fox')).toHaveLength(384);
    expect(h.embeddingService.usesNpu()).toBe(false);
  });

  // Hexagon v73, v75, v79 and v81: the chips the model is offered on.
  it.each(['SM8550', 'SM8650', 'SM8750', 'SM8850'])('search answers on the CPU when the NPU of a %s will not start', async soc => {
    const h = setup(soc);
    await h.embeddingModelChanger.install(MODEL);
    await h.embeddingService.unload();
    h.npu.openError = 'QnnHtpPrepare: cannot load the library';
    await h.embeddingService.load();
    expect(await h.embeddingService.embed('a fox')).toHaveLength(384);
    expect(h.embeddingService.usesNpu()).toBe(false);
  });

  it('"Use fastest settings" keeps it on the NPU, and says when it did not start', async () => {
    const h = setup();
    await h.embeddingModelChanger.install(MODEL);
    const { placeOtherModalities } = require('../../../src/services/modalityPlacement');
    const search = async () => (await placeOtherModalities()).find((p: { modality: string }) => p.modality === 'embeddings');
    expect(await search()).toEqual({ modality: 'embeddings', place: 'npu', engine: 'ONNX Runtime' });

    await h.embeddingService.unload();
    h.npu.openError = 'QNN error 4000';
    expect(await search()).toMatchObject({ place: 'cpu', reason: 'The NPU did not start.' });
  });
});

describe('the guide', () => {
  it('still matches a question by meaning: it is the same model', async () => {
    const h = setup();
    const { NPU_SEARCH_MODEL } = require('../../../src/services/huggingFaceModelBrowser');
    const { guideQuestionVector } = require('../../../src/services/guideVector');
    h.store.commitEmbeddingModel({ id: NPU_SEARCH_MODEL.id, name: NPU_SEARCH_MODEL.name, filePath: '', size: NPU_SEARCH_MODEL.size });
    expect(await guideQuestionVector('use my graphics card')).toHaveLength(384);
  });
});

describe('who is offered it', () => {
  async function tab() {
    const React = require('react');
    const { EmbeddingModelsTab } = require('../../../src/screens/ModelsScreen/EmbeddingModelsTab');
    const rtl = requireRTL();
    const view = rtl.render(React.createElement(EmbeddingModelsTab));
    await view.findByLabelText('MiniLM L12');
    await rtl.act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    return view;
  }

  it('a Snapdragon with a new enough AI chip', async () => {
    setup('SM8650');
    expect((await tab()).queryByLabelText(MODEL.name)).not.toBeNull();
  });

  it.each(['SM8450', 'Tensor G5', ''])('not %s', async soc => {
    setup(soc);
    expect((await tab()).queryByLabelText(MODEL.name)).toBeNull();
  });
});
