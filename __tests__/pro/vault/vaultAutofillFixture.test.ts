/**
 * The sealed vault the iOS AutoFill extension opens is the one @offgrid/sync seals.
 *
 * SPEC: a vault sealed by `sealVaultSnapshot` (tweetnacl secretbox) opens with `openVaultSnapshot`
 * to the same records, tombstones and device-only marks included. The same file is committed for
 * the Swift side (ios/VaultAutofillCore/Tests/.../Fixtures/sealed-vault.json), whose tests open it
 * with libsodium and must read the same logins. Regenerate both with VAULT_FIXTURE_WRITE=1.
 *
 * No fakes: the real seal and open from @offgrid/sync, and the file on disk.
 */
import fs from 'fs';
import path from 'path';
import {
  createVaultSnapshotKey,
  openVaultSnapshot,
  sealVaultSnapshot,
  type VaultSyncRecord,
} from '@offgrid/sync';

const FIXTURE = path.join(
  __dirname,
  '../../../ios/VaultAutofillCore/Tests/VaultAutofillCoreTests/Fixtures/sealed-vault.json',
);

const RECORDS: VaultSyncRecord[] = [
  {
    id: 'aW5zdGFncmFtLWxvZ2luIQ==',
    modifiedAt: 1_764_000_000_000,
    deleted: false,
    item: {
      kind: 'login',
      title: 'Instagram',
      urls: ['https://www.instagram.com/accounts/login/'],
      username: 'test.user',
      password: 'pässwörd-🔐-1',
    },
  },
  {
    id: 'cm91dGVyLWRldi1vbmx5IQ==',
    modifiedAt: 1_764_000_001_000,
    deleted: false,
    deviceOnly: true,
    item: {
      kind: 'login',
      title: 'Router',
      urls: ['192.168.1.1'],
      username: '',
      password: 'router-secret',
      folder: 'Home',
    },
  },
  { id: 'ZGVsZXRlZC1sb2dpbi14IQ==', modifiedAt: 1_764_000_002_000, deleted: true },
  {
    id: 'd2lmaS1ub3RlLWl0ZW0tMQ==',
    modifiedAt: 1_764_000_003_000,
    deleted: false,
    item: { kind: 'note', title: 'Wi-Fi', body: 'not a login' },
  },
];

interface Fixture {
  key: string;
  sealed: string;
  records: VaultSyncRecord[];
}

describe('the sealed vault the AutoFill extension opens', () => {
  if (process.env.VAULT_FIXTURE_WRITE === '1') {
    it('writes a fresh fixture', () => {
      const key = createVaultSnapshotKey();
      const fixture: Fixture = { key, sealed: sealVaultSnapshot(RECORDS, key), records: RECORDS };
      fs.writeFileSync(FIXTURE, `${JSON.stringify(fixture, null, 2)}\n`);
    });
  }

  it('opens with @offgrid/sync to the records it was sealed from', () => {
    const fixture = JSON.parse(fs.readFileSync(FIXTURE, 'utf8')) as Fixture;
    expect(fixture.records).toEqual(RECORDS);
    expect(openVaultSnapshot(fixture.sealed, fixture.key)).toEqual(RECORDS);
  });

  it('does not open with another key', () => {
    const fixture = JSON.parse(fs.readFileSync(FIXTURE, 'utf8')) as Fixture;
    expect(() => openVaultSnapshot(fixture.sealed, createVaultSnapshotKey())).toThrow();
  });
});
