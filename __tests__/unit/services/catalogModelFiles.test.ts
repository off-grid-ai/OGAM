/** The model page's offline fallback: a catalog model's sizes, read from the catalog. */
import { catalogModelFiles } from '../../../src/services/modelCatalogFiles';

const url = (name: string) => `https://huggingface.co/x/y/resolve/main/${name}`;

describe('catalogModelFiles', () => {
  it('offers a split model as one size with every part, never a part alone', () => {
    const catalog = [{
      id: 'x/y', files: [
        { name: 'big-Q4_K_M-00001-of-00002.gguf', sizeBytes: 3, url: url('big-Q4_K_M-00001-of-00002.gguf') },
        { name: 'big-Q4_K_M-00002-of-00002.gguf', sizeBytes: 2, url: url('big-Q4_K_M-00002-of-00002.gguf'), sha256: 'abc' },
        { name: 'small-Q8_0.gguf', sizeBytes: 1, url: url('small-Q8_0.gguf') },
        { name: 'mmproj.gguf', role: 'mmproj', sizeBytes: 1, url: url('mmproj.gguf') },
      ],
    }] as any;
    const files = catalogModelFiles('x/y', catalog);
    expect(files.map(f => f.name)).toEqual(['big-Q4_K_M-00001-of-00002.gguf', 'small-Q8_0.gguf']);
    const split = files[0];
    expect(split.size).toBe(5);
    expect(split.parts).toEqual([
      { name: 'big-Q4_K_M-00001-of-00002.gguf', size: 3, downloadUrl: url('big-Q4_K_M-00001-of-00002.gguf') },
      { name: 'big-Q4_K_M-00002-of-00002.gguf', size: 2, downloadUrl: url('big-Q4_K_M-00002-of-00002.gguf'), sha256: 'abc' },
    ]);
    expect(files[1].parts).toBeUndefined();
    expect(files[1].mmProjFile?.name).toBe('mmproj.gguf');
  });

  it('has nothing for a model the catalog does not hold', () => {
    expect(catalogModelFiles('nope', [])).toEqual([]);
  });
});
