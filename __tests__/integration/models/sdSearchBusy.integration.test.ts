/**
 * A picture-model search that Hugging Face did not fully answer.
 *
 * SPEC (OGAM user's view): when Hugging Face is busy, the app says it could not read the files, so the person
 * tries again. It never says that nothing matches. What did load is still offered.
 *
 * The real search runs; Hugging Face is faked at `fetch` with its own API shapes.
 */
import { installNativeBoundary, GB } from '../../harness/nativeBoundary';

const SHA = 'a'.repeat(40);
const HEADER = JSON.stringify({
  'model.diffusion_model.input_blocks.0.0.weight': { dtype: 'F16', shape: [1], data_offsets: [0, 2] },
  'first_stage_model.decoder.conv_in.weight': { dtype: 'F16', shape: [1], data_offsets: [2, 4] },
  'conditioner.embedders.0.transformer.text_model.embeddings.position_ids': { dtype: 'I64', shape: [1], data_offsets: [4, 12] },
});

type Repo = 'good' | 'no weights' | 'busy' | 'busy file' | 'private';

async function search(repos: Record<string, Repo>): Promise<string[]> {
  installNativeBoundary({ fs: true, ram: { platform: 'android', totalBytes: 12 * GB, availBytes: 8 * GB } });
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const { pathname } = new URL(String(input));
    if (pathname === '/api/models') return new Response(JSON.stringify(Object.keys(repos).map(id => ({ id }))), { status: 200 });
    const id = Object.keys(repos).find(repo => pathname.includes(repo))!;
    if (pathname.startsWith('/api/models/')) {
      if (repos[id] === 'busy') return new Response('', { status: 429 });
      if (repos[id] === 'private') return new Response('', { status: 401 });
      const siblings = repos[id] === 'no weights' ? [{ rfilename: 'README.md', size: 9 }] : [{ rfilename: 'photo.safetensors', size: 2 * GB }];
      return new Response(JSON.stringify({ sha: SHA, siblings }), { status: 200 });
    }
    if (repos[id] === 'busy file') return new Response('', { status: 429 });
    const body = new TextEncoder().encode(HEADER);
    const bytes = new Uint8Array(8 + body.length);
    new DataView(bytes.buffer).setUint32(0, body.length, true);
    bytes.set(body, 8);
    return new Response(bytes.buffer, { status: 206, headers: { 'content-range': `bytes 0-${bytes.length - 1}/9`, 'content-length': String(bytes.length) } });
  }) as typeof fetch;
  try {
    const { searchSDImageModels } = require('../../../src/services/huggingFaceModelBrowser');
    return (await searchSDImageModels('photo')).map((model: { repo: string }) => model.repo);
  } finally {
    globalThis.fetch = original;
  }
}

const COULD_NOT_READ = 'Could not read image model files from Hugging Face. Try again.';

it('says it could not read the files when nothing was found and Hugging Face was busy', async () => {
  await expect(search({ 'acme/empty': 'no weights', 'acme/busy': 'busy' })).rejects.toThrow(COULD_NOT_READ);
  await expect(search({ 'acme/empty': 'no weights', 'acme/file': 'busy file' })).rejects.toThrow(COULD_NOT_READ);
});

it('still offers what did load', async () => {
  expect(await search({ 'acme/good': 'good', 'acme/busy': 'busy' })).toEqual(['acme/good']);
});

it('says nothing matches only when every repository answered', async () => {
  expect(await search({ 'acme/empty': 'no weights', 'acme/private': 'private' })).toEqual([]);
});
