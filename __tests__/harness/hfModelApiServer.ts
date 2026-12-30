/**
 * The Hugging Face model API, faked at the network edge (global fetch), for the text-model paths:
 * the model search, a repo's file listing with sizes (`?blobs=true`), and a repo's file tree at a
 * revision. It answers in Hugging Face's own JSON shapes and records each URL asked for. It never
 * decides: the real huggingFaceService turns the answers into candidates, files and projectors.
 *
 * A repo that is not served answers 401, as Hugging Face answers an unknown repo. A search answers
 * the served repos whose id contains the query (case-insensitive).
 */
import { isUnder } from './urlMatch';

export interface HfRepoFile {
  path: string;
  size: number;
}

export interface HfModelApi {
  /** Repos by id, each with its files at every revision. */
  repos?: Record<string, HfRepoFile[]>;
  /** What Hugging Face knows of a repo besides its files. Copies in another format are found by their tags. */
  about?: Record<string, { tags: string[]; modelType?: string }>;
  /** Every request answers this HTTP status instead. */
  status?: number;
}

export interface HfModelApiServer {
  serve(api: HfModelApi): void;
  requests: string[];
  restore(): void;
}

const API = 'https://huggingface.co/api/models';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

export function serveHfModelApi(initial: HfModelApi = {}): HfModelApiServer {
  const previous = globalThis.fetch;
  let api = initial;
  const requests: string[] = [];

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    requests.push(url);
    if (!isUnder(url, API)) return json({ error: 'not found' }, 404);
    if (api.status) return json({ error: 'unavailable' }, api.status);
    const repos = api.repos ?? {};
    const parsed = new URL(url);
    const rest = decodeURIComponent(parsed.pathname.replace(/^\/api\/models\/?/, ''));

    const details = (id: string) => ({
      id,
      author: id.split('/')[0],
      siblings: repos[id].map(f => ({ rfilename: f.path, size: f.size, lfs: { size: f.size } })),
      ...(api.about?.[id] ? { tags: api.about[id].tags, config: { model_type: api.about[id].modelType } } : {}),
    });

    if (rest === '') {
      const query = (parsed.searchParams.get('search') ?? '').toLowerCase();
      const filters = parsed.searchParams.getAll('filter');
      if (filters.length > 0 && query === '') {
        return json(Object.keys(repos).filter(id => filters.every(tag => api.about?.[id]?.tags.includes(tag))).map(details));
      }
      const ids = Object.keys(repos).filter(id => id.toLowerCase().includes(query));
      return json(ids.map(id => ({ id, modelId: id, author: id.split('/')[0], downloads: 1, likes: 0, tags: ['gguf'] })));
    }

    const tree = /^([^/]+\/[^/]+)\/tree\/[^/]+$/.exec(rest);
    const repoId = tree ? tree[1] : /^([^/]+\/[^/]+)/.exec(rest)?.[1];
    const files = repoId ? repos[repoId] : undefined;
    if (!files) return json({ error: 'Repository not found' }, 401);
    if (tree) {
      return json(files.map(f => ({ type: 'file', path: f.path, size: 134, lfs: { oid: 'sha', size: f.size, pointerSize: 134 } })));
    }
    return json(details(repoId!));
  }) as typeof fetch;

  return {
    serve: next => { api = next; },
    requests,
    restore: () => { globalThis.fetch = previous; },
  };
}
