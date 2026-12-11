/**
 * Pro's connectors for the assistant's self setup. The store is real; the network connect is the
 * boundary: a server either answers, answers only after the browser sign-in, or never answers.
 */
import { createSelfSetupConnectors } from '../../../pro/mcp/selfSetupConnectors';
import { useMcpStore } from '../../../pro/mcp/mcpStore';
import { connectServer, getServerToolCount, signOutServer } from '../../../pro/mcp/mcpService';

jest.mock('../../../pro/mcp/mcpService', () => ({
  connectServer: jest.fn(),
  getServerToolCount: jest.fn(() => 4),
  signOutServer: jest.fn(async () => undefined),
}));

const connect = connectServer as jest.Mock;
let n = 0;
const port = () => createSelfSetupConnectors(() => `mcp-${++n}`);

beforeEach(() => {
  useMcpStore.setState({ servers: [] } as never);
  connect.mockReset();
});

it('adds a server that answers without a sign-in', async () => {
  connect.mockResolvedValue(undefined);
  await expect(port().add({ name: 'Docs', url: 'https://docs.dev/mcp' })).resolves.toEqual({ ok: true, tools: 4 });
  expect(useMcpStore.getState().servers[0]).toMatchObject({ name: 'Docs', authMode: 'none' });
  expect(connect).toHaveBeenCalledTimes(1);
  expect(getServerToolCount).toHaveBeenCalled();
});

it('opens the browser sign-in when the server needs one', async () => {
  connect.mockRejectedValueOnce(new Error('401')).mockResolvedValueOnce(undefined);
  await expect(port().add({ name: 'GitHub', url: 'https://g.dev/mcp' })).resolves.toEqual({ ok: true, tools: 4 });
  expect(useMcpStore.getState().servers[0]).toMatchObject({ authMode: 'oauth' });
});

it('keeps the server and says why when it never connects', async () => {
  connect.mockRejectedValueOnce(new Error('401')).mockRejectedValueOnce(new Error('sign-in cancelled'));
  await expect(port().add({ name: 'A', url: 'https://a.dev' })).resolves.toEqual({ ok: false, tools: 0, error: 'sign-in cancelled' });
  connect.mockRejectedValueOnce('x').mockRejectedValueOnce('plain');
  await expect(port().add({ name: 'B', url: 'https://b.dev' })).resolves.toMatchObject({ error: 'plain' });
  expect(port().list().map(s => s.name)).toEqual(['A', 'B']);
});

it('removes by name with its sign-in, and reports a missing one', async () => {
  connect.mockResolvedValue(undefined);
  const p = createSelfSetupConnectors();
  await p.add({ name: 'GitHub', url: 'https://g.dev' });
  expect(p.remove('nope')).toBe(false);
  (signOutServer as jest.Mock).mockRejectedValueOnce(new Error('offline'));
  expect(p.remove('github')).toBe(true);
  expect(signOutServer).toHaveBeenCalled();
  expect(p.list()).toEqual([]);
});
