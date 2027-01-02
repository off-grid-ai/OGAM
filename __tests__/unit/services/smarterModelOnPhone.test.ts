/**
 * A model already on the phone is only worth switching to when its answers hold together. Another small one is not
 * a step up while the phone can run a good one, so the offer is the good one's download.
 */
import { smarterChatModel } from '../../../src/services/devicePicks';
import type { DownloadedModel } from '../../../src/types';

const model = (id: string, fileName: string, gb: number) => ({
  id: `${id}/${fileName}`, name: id, author: 'unsloth', filePath: `/models/${fileName}`, fileName,
  fileSize: gb * 1e9, quantization: 'Q4_K_M', downloadedAt: '2026-12-30T00:00:00Z', mmProjPath: '/models/mmproj.gguf',
}) as DownloadedModel;

const starter = model('unsloth/Qwen3.5-0.8B-GGUF', 'Qwen3.5-0.8B-Q4_K_M.gguf', 0.6);
const small = model('unsloth/Qwen3.5-2B-GGUF', 'Qwen3.5-2B-Q4_K_M.gguf', 1.3);
const good = model('unsloth/Qwen3.5-4B-GGUF', 'Qwen3.5-4B-Q4_K_M.gguf', 2.8);

describe('the step up from the small starter', () => {
  it('offers a good model to download, not another small one that is already here', () => {
    const offer = smarterChatModel(starter, [starter, small], 12);
    expect(offer).toMatchObject({ kind: 'download', pick: { model: { id: expect.stringMatching(/Qwen3\.5-4B/) } } });
  });

  it('offers the good one already on the phone', () => {
    expect(smarterChatModel(starter, [starter, small, good], 12)).toMatchObject({ kind: 'use', model: { id: good.id } });
  });

  it('on a phone with room for small models only, uses the better small one already here', () => {
    expect(smarterChatModel(starter, [starter, small], 4)).toMatchObject({ kind: 'use', model: { id: small.id } });
  });

  it('a half download is not here: the good one is offered whole', () => {
    const half = { ...good, fileSize: 65e6 };
    expect(smarterChatModel(starter, [starter, half], 12)).toMatchObject({ kind: 'download' });
    expect(smarterChatModel(starter, [starter, small, { ...small, fileSize: 65e6, id: 'recovered_x' }], 4)).toMatchObject({ kind: 'use', model: { id: small.id } });
  });

  it('without its vision file the good one reads no photos: the download that brings it is offered', () => {
    const noEyes = { ...good, mmProjPath: undefined, mmProjFileName: 'mmproj.gguf', isVisionModel: true } as DownloadedModel;
    expect(smarterChatModel(starter, [starter, noEyes], 12)).toMatchObject({ kind: 'download', pick: { model: { id: expect.stringMatching(/Qwen3\.5-4B/) } } });
  });
});
