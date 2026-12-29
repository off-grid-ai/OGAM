import {
  validateKey,
  activateMachine,
  listMachines,
  deactivateMachine,
  KeygenNetworkError,
} from '../../../pro/licensing/keygenClient';
import { KEYGEN_PRODUCT_ID } from '../../../src/config/keygen';

const res = (body: any, status = 200) => ({
  status,
  ok: status >= 200 && status < 300,
  json: () => Promise.resolve(body),
  text: () => Promise.resolve(JSON.stringify(body)),
});

describe('keygenClient', () => {
  beforeEach(() => {
    (global as any).fetch = jest.fn();
  });

  describe('validateKey', () => {
    it('posts key + product/fingerprint scope and parses a VALID response', async () => {
      (global.fetch as jest.Mock).mockResolvedValueOnce(
        res({
          meta: { valid: true, code: 'VALID' },
          data: { id: 'lic-1', attributes: { expiry: null, metadata: { email: 'a@b.co' }, name: 'n' } },
        }),
      );
      const out = await validateKey('key/abc', 'fp-1');

      const [url, init] = (global.fetch as jest.Mock).mock.calls[0];
      expect(url).toContain('/licenses/actions/validate-key');
      const body = JSON.parse(init.body);
      expect(body.meta.key).toBe('key/abc');
      expect(body.meta.scope.product).toBe(KEYGEN_PRODUCT_ID);
      expect(body.meta.scope.fingerprint).toBe('fp-1');

      expect(out).toEqual({
        valid: true,
        code: 'VALID',
        license: { id: 'lic-1', expiry: null, maxMachines: null, metadata: { email: 'a@b.co' }, name: 'n' },
      });
    });

    it('returns the code and null license when the key is not found', async () => {
      (global.fetch as jest.Mock).mockResolvedValueOnce(res({ meta: { valid: false, code: 'NOT_FOUND' }, data: null }));
      const out = await validateKey('key/nope', 'fp-1');
      expect(out.valid).toBe(false);
      expect(out.code).toBe('NOT_FOUND');
      expect(out.license).toBeNull();
    });

    it('throws KeygenNetworkError when fetch rejects', async () => {
      (global.fetch as jest.Mock).mockRejectedValueOnce(new Error('offline'));
      await expect(validateKey('key/abc', 'fp-1')).rejects.toBeInstanceOf(KeygenNetworkError);
    });
  });

  describe('activateMachine', () => {
    it('authenticates with the license key and succeeds on 201', async () => {
      (global.fetch as jest.Mock).mockResolvedValueOnce(res({}, 201));
      const out = await activateMachine('key/abc', 'lic-1', { fingerprint: 'fp-1', platform: 'ios' });

      const [url, init] = (global.fetch as jest.Mock).mock.calls[0];
      expect(url).toContain('/machines');
      expect(init.headers.Authorization).toBe('License key/abc');
      const body = JSON.parse(init.body);
      expect(body.data.attributes.fingerprint).toBe('fp-1');
      expect(body.data.attributes.platform).toBe('ios');
      expect(body.data.relationships.license.data.id).toBe('lic-1');

      expect(out).toEqual({ ok: true, limitReached: false });
    });

    it('flags limitReached on a 422 machine-limit error', async () => {
      (global.fetch as jest.Mock).mockResolvedValueOnce(
        res({ errors: [{ code: 'MACHINE_LIMIT_EXCEEDED', detail: 'machine limit has been reached' }] }, 422),
      );
      expect(await activateMachine('key/abc', 'lic-1', { fingerprint: 'fp-1', platform: 'ios' })).toEqual({ ok: false, limitReached: true });
    });

    it('returns a plain failure on other errors', async () => {
      (global.fetch as jest.Mock).mockResolvedValueOnce(res({ errors: [{ code: 'UNPROCESSABLE' }] }, 400));
      expect(await activateMachine('key/abc', 'lic-1', { fingerprint: 'fp-1', platform: 'ios' })).toEqual({ ok: false, limitReached: false });
    });
  });

  describe('listMachines / deactivateMachine', () => {
    it('reads every page, so a device past the first page is still found', async () => {
      // Keygen pages machines; reading one page made this phone look new on a licence with more devices,
      // and re-adding it failed with FINGERPRINT_TAKEN ("could not be registered").
      const machine = (n: number) => ({ id: `m${n}`, attributes: { fingerprint: `fp-${n}`, platform: 'android', created: 't' } });
      (global.fetch as jest.Mock)
        .mockResolvedValueOnce(res({ data: Array.from({ length: 100 }, (_, i) => machine(i)), links: { next: 'page-2' } }))
        .mockResolvedValueOnce(res({ data: [...Array.from({ length: 9 }, (_, i) => machine(100 + i)), { id: 'phone', attributes: { fingerprint: 'this-phone', platform: 'ios', created: 't' } }], links: {} }));
      const machines = await listMachines('key/abc', 'lic-1');
      expect(machines).toHaveLength(110);
      expect(machines.some(m => m.fingerprint === 'this-phone')).toBe(true);
      const urls = (global.fetch as jest.Mock).mock.calls.map(([url]) => String(url));
      expect(urls).toHaveLength(2);
      expect(urls[1]).toContain('page[number]=2');
    });

    it('maps machine records, keeping the times the eviction rule needs', async () => {
      (global.fetch as jest.Mock).mockResolvedValueOnce(
        res({ data: [{ id: 'm1', attributes: { fingerprint: 'fp-1', platform: 'ios', name: 'Phone', created: 't' } }] }),
      );
      const machines = await listMachines('key/abc', 'lic-1');
      // lastActiveAt and updatedAt are the fields the mesh reads to decide WHICH device gives up its
      // seat when a sixth one pairs. A mapping that dropped them - as this assertion did, by listing
      // only five keys - would leave that choice to be made from a created date, and the device evicted
      // would be the oldest one the user owns rather than the one they have not touched in months. Null
      // where Keygen said nothing, rather than absent, so a missing time is a fact and not a gap.
      expect(machines).toEqual([
        {
          id: 'm1',
          fingerprint: 'fp-1',
          platform: 'ios',
          name: 'Phone',
          hostname: null,
          lastSeen: 't',
          createdAt: 't',
          updatedAt: null,
          lastActiveAt: null,
        },
      ]);
    });

    it('deactivates on 204', async () => {
      (global.fetch as jest.Mock).mockResolvedValueOnce(res(null, 204));
      expect(await deactivateMachine('key/abc', 'm1')).toBe(true);
    });
  });
});
