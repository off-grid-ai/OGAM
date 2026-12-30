/**
 * The two ends a shared meeting crosses, at the device's edge:
 *
 * - the getoffgridai.co relay and its storage, at `fetch`: it counts opens, hands out `again`, answers
 *   range requests, and keeps every request so a test can look for a key in them;
 * - the phone's SealedMediaModule, which fetches one piece from that storage, opens it with AES-GCM and
 *   writes it to the (memory) disk, as the Kotlin and Swift modules do.
 *
 * The link is made by the real sender (RecordingShareClient), so what is opened is what a desktop sends.
 */
import { createDecipheriv, scryptSync, randomBytes } from 'node:crypto';
import type { NativeFileSystemBoundary } from './nativeFileSystem';

const RELAY = 'https://getoffgridai.co';
const STORAGE = 'https://storage.test';

interface Share {
  envelope: string;
  left: number;
  again: string;
  media: { video?: string; audio?: string };
}

export interface MeetingShareRelay {
  /** Opens counted by the relay. */
  opens: number;
  /** Everything that was asked of the network: address, headers and body. */
  requests: string[];
  /** Pieces the phone took, by their first byte. */
  pieces: number[];
  /** How many more pieces the connection survives. */
  line: number;
  /** The relay cannot be reached at all. */
  offline: boolean;
  /** The next write fails, as a full disk does. */
  diskFull: boolean;
  /** Holds the next piece until released. */
  hold: Promise<void> | null;
  share(content?: Record<string, unknown>, options?: Record<string, unknown>): Promise<string>;
  /** Someone else opens the link until nothing is left. */
  useUp(link: string): void;
}

export const RECORDING = new Uint8Array(randomBytes(9_000_000)); // three pieces

export const MEETING = {
  title: '[test] Pricing',
  startedAt: new Date(2027, 0, 4, 10, 30).getTime(),
  durationSec: 3470,
  summary: 'One price for teams.',
  people: ['Priya', 'Sam'],
  actions: [{ text: 'Write to the first customers', owner: 'Sam', due: '2027-01-11' }],
  segments: [
    { start: 0, end: 4, speaker: 'You', text: 'Shall we drop the zebra plan?' },
    { start: 3605, end: 3609, speaker: 'Sam', text: 'Yes, one price.' },
  ],
};

async function bytesOf(body: unknown): Promise<Buffer> {
  if (body instanceof Uint8Array) return Buffer.from(body);
  const parts: Buffer[] = [];
  const reader = (body as ReadableStream<Uint8Array>).getReader();
  for (let next = await reader.read(); !next.done; next = await reader.read()) parts.push(Buffer.from(next.value));
  return Buffer.concat(parts);
}

export function installMeetingShareRelay(disk: NativeFileSystemBoundary): MeetingShareRelay {
  const shares = new Map<string, Share>();
  const files = new Map<string, Buffer>();
  const answer = (status: number, body?: unknown): Response =>
    ({ ok: status < 300, status, json: async () => body }) as unknown as Response;

  const fetchFake = async (url: string, init: RequestInit = {}): Promise<Response> => {
    if (new URL(url).origin === STORAGE) {
      files.set(url, await bytesOf(init.body));
      return answer(200);
    }
    net.requests.push(`${init.method ?? 'GET'} ${url} ${JSON.stringify(init.headers ?? {})} ${String(init.body ?? '')}`);
    if (net.offline) throw new TypeError('Network request failed');
    const id = url.replace(`${RELAY}/api/recording-share/`, '').replace('/', '');
    const body = init.body ? JSON.parse(String(init.body)) : {};
    if (!id) {
      const made = randomBytes(16).toString('base64url');
      const media = {
        ...(body.videoBytes ? { video: `${STORAGE}/${made}/video` } : {}),
        ...(body.audioBytes ? { audio: `${STORAGE}/${made}/audio` } : {}),
      };
      shares.set(made, { envelope: body.envelope, left: body.views, again: randomBytes(32).toString('base64url'), media });
      return answer(200, { id: made, revokeToken: 'r', videoUpload: media.video, audioUpload: media.audio });
    }
    const share = shares.get(id);
    const free = !!share && body.again === share.again;
    if (!share || (!free && share.left <= 0)) return answer(404, {});
    if (!free) {
      share.left -= 1;
      net.opens += 1;
    }
    return answer(200, {
      envelope: share.envelope,
      viewsLeft: share.left,
      again: share.again,
      videoUrl: share.media.video,
      audioUrl: share.media.audio,
    });
  };

  const net: MeetingShareRelay = {
    opens: 0,
    requests: [],
    pieces: [],
    line: Infinity,
    offline: false,
    diskFull: false,
    hold: null,
    share: async (content = {}, options = {}) => {
      const { RecordingShareClient } = require('@offgrid/sync') as typeof import('@offgrid/sync');
      const sender = new RecordingShareClient({
        store: { read: () => [], write: () => undefined },
        fetch: fetchFake as unknown as typeof fetch,
      });
      const made = await sender.create({ ...MEETING, ...content }, {
        meetingId: 1,
        days: 7,
        views: 3,
        from: 'Priya',
        video: { bytes: RECORDING.length, mime: 'video/mp4', read: async (at: number, n: number) => RECORDING.slice(at, at + n) },
        ...options,
      });
      if (!made.ok) throw new Error(made.error);
      net.requests.length = 0;
      return made.link;
    },
    useUp: link => {
      shares.get(new URL(link).pathname.split('/')[2])!.left = 0;
    },
  };

  (globalThis as { fetch: unknown }).fetch = jest.fn(fetchFake);
  require('react-native').NativeModules.SealedMediaModule = {
    takePiece: async (piece: { url: string; start: number; end: number; key: string; aad: string; path: string; offset: number }) => {
      await net.hold;
      if (net.line <= 0) return { state: 'offline', status: 0 };
      net.line -= 1;
      const file = files.get(piece.url);
      if (!file) return { state: 'refused', status: 404 };
      net.pieces.push(piece.start);
      const sealed = file.subarray(piece.start, piece.end);
      const aes = createDecipheriv('aes-256-gcm', Buffer.from(piece.key, 'base64'), sealed.subarray(0, 12));
      aes.setAAD(Buffer.from(piece.aad));
      aes.setAuthTag(sealed.subarray(-16));
      const plain = Buffer.concat([aes.update(sealed.subarray(12, -16)), aes.final()]);
      await disk.module.mkdir(piece.path.slice(0, piece.path.lastIndexOf('/')));
      // A disk fills partway: what fitted of the piece stays in the file.
      const fits = net.diskFull ? plain.subarray(0, Math.ceil(plain.length / 2)) : plain;
      await disk.module.write(piece.path, fits.toString('base64'), piece.offset, 'base64');
      if (net.diskFull) throw Object.assign(new Error('could not save the recording'), { code: 'ENOSPC' });
      return { state: 'ok', status: 206 };
    },
    stretchPassphrase: async (ask: { passphrase: string; salt: string; n: number; r: number; p: number; bytes: number }) => {
      const cost = { N: ask.n, r: ask.r, p: ask.p, maxmem: 256 * ask.n * ask.r };
      return scryptSync(Buffer.from(ask.passphrase, 'base64'), Buffer.from(ask.salt, 'base64'), ask.bytes, cost).toString('base64');
    },
  };
  return net;
}

/** The app's own link, as the shared page's "Open in Off Grid AI" makes it. */
export function appLink(link: string): string {
  const { pathname, hash } = new URL(link);
  return `offgrid://meeting/${pathname.split('/')[2]}/${hash}`;
}
