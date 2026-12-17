/**
 * Signing in to a connector whose service refuses an app's own return address, as InVideo's does.
 *
 * The app's sign-in, the MCP SDK's discovery and the listener on this device are real; the listener
 * runs over a real socket. Faked: the service (answers over fetch), the Keychain, and the system
 * browser, which follows the service's redirect the way a real one does.
 */
jest.mock('react-native-get-random-values', () => ({}), { virtual: true });
jest.mock('react-native-keychain', () => require('../../harness/mcpOAuthFake').createKeychainBoundary());
jest.mock('react-native-tcp-socket', () => {
  const net = require('net');
  return { __esModule: true, default: { createServer: net.createServer } };
});
const mockBrowser = { openAuth: jest.fn() };
jest.mock('react-native-inappbrowser-reborn', () => ({
  __esModule: true,
  default: {
    isAvailable: () => Promise.resolve(true),
    openAuth: (...args: unknown[]) => mockBrowser.openAuth(...args),
  },
}));
// The same SDK source the app ships, in the build jest can load.
jest.mock(
  '@modelcontextprotocol/sdk/dist/esm/client/auth.js',
  () => jest.requireActual('@modelcontextprotocol/sdk/client/auth.js'),
  { virtual: true },
);

import http from 'http';
import { configureOAuthAdapters, authorizeServer, loadTokens, _resetOAuthAdaptersForTesting } from '@offgrid/pro/mcp/oauth';
import { mcpOAuthNativeAdapters } from '../../../src/services/mcpOAuthNativeAdapters';

const MCP = 'https://mcp.video.test/mcp';
const AUTH = 'https://auth.video.test';
const REFUSAL = 'redirect_uris: contains invalid URIs (must be HTTPS or localhost)';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

interface Service {
  registered: string[];
  exchanged: string[];
  accepts: (redirectUri: string) => boolean;
  refusal: { status: number; body: unknown };
}

function installService(over: Partial<Service> = {}): Service {
  const service: Service = {
    registered: [],
    exchanged: [],
    accepts: uri => uri.startsWith('https://') || uri.startsWith('http://127.0.0.1:'),
    refusal: { status: 400, body: { error: 'invalid_client_metadata', error_description: REFUSAL } },
    ...over,
  };
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === `${AUTH}/register`) {
      const [uri] = JSON.parse(String(init?.body)).redirect_uris;
      if (!service.accepts(uri)) return json(service.refusal.status, service.refusal.body);
      service.registered.push(uri);
      return json(201, { client_id: 'phone' });
    }
    if (url === `${AUTH}/token`) {
      const form = new URLSearchParams(String(init?.body));
      service.exchanged.push(form.get('redirect_uri')!);
      // A code is good only for the address it was sent to.
      return form.get('redirect_uri') === service.registered[0] && form.get('code') === 'code-1'
        ? json(200, { access_token: 'signed-in', token_type: 'Bearer' })
        : json(400, { error: 'invalid_grant' });
    }
    if (url.startsWith(`${AUTH}/.well-known/`))
      return json(200, {
        issuer: AUTH,
        authorization_endpoint: `${AUTH}/authorize`,
        token_endpoint: `${AUTH}/token`,
        registration_endpoint: `${AUTH}/register`,
        response_types_supported: ['code'],
      });
    if (url.includes('/.well-known/oauth-protected-resource'))
      return json(200, { resource: MCP, authorization_servers: [AUTH] });
    return new Response('', { status: 401 });
  }) as typeof fetch;
  return service;
}

/** A browser's GET: where it is sent on to. */
const visit = (url: string) =>
  new Promise<{ status?: number; location?: string }>((resolve, reject) => {
    http
      .get(url, res => {
        res.resume();
        resolve({ status: res.statusCode, location: res.headers.location });
      })
      .on('error', reject);
  });

let returnedTo = '';
/** The person signs in; the service sends the browser back, and it follows until the app's scheme. */
async function signIn(authUrl: string, appAddress: string) {
  const params = new URL(authUrl).searchParams;
  returnedTo = params.get('redirect_uri')!;
  let at = `${returnedTo}?code=code-1&state=${params.get('state')}`;
  if (at.startsWith('http:')) {
    expect((await visit(new URL('/favicon.ico', at).href)).status).toBe(404);
    at = (await visit(at)).location!;
  }
  expect(at.startsWith(appAddress)).toBe(true);
  return { type: 'success', url: at };
}

const realFetch = global.fetch;
beforeEach(() => {
  returnedTo = '';
  configureOAuthAdapters(mcpOAuthNativeAdapters);
  mockBrowser.openAuth.mockReset().mockImplementation(signIn);
});
afterEach(() => {
  global.fetch = realFetch;
  _resetOAuthAdaptersForTesting();
});

describe('the address a connector sign-in returns to', () => {
  it('stays the app’s own for a service that takes it', async () => {
    const service = installService({ accepts: () => true });
    await authorizeServer('works-today', MCP);
    expect(service.registered).toEqual(['offgrid://oauth/callback']);
    expect((await loadTokens('works-today'))?.accessToken).toBe('signed-in');
  });

  it('is this device for a service that refuses the app’s own, the same one at every step', async () => {
    const service = installService();
    await authorizeServer('video', MCP);
    expect(returnedTo).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    expect(service.registered).toEqual([returnedTo]);
    expect(service.exchanged).toEqual([returnedTo]);
    expect((await loadTokens('video'))?.accessToken).toBe('signed-in');
    // Nothing is left listening.
    await expect(visit(returnedTo)).rejects.toThrow('ECONNREFUSED');
  });

  it('stops listening when the person closes the sign-in', async () => {
    installService();
    mockBrowser.openAuth.mockImplementation(async (authUrl: string) => {
      returnedTo = new URL(authUrl).searchParams.get('redirect_uri')!;
      return { type: 'cancel' };
    });
    await expect(authorizeServer('cancelled', MCP)).rejects.toThrow('cancelled');
    await expect(visit(returnedTo)).rejects.toThrow('ECONNREFUSED');
  });

  it('refuses an answer to a sign-in this phone did not start', async () => {
    installService();
    mockBrowser.openAuth.mockImplementation(async (authUrl: string, appAddress: string) => {
      const address = new URL(authUrl).searchParams.get('redirect_uri')!;
      const { location } = await visit(`${address}?code=code-1&state=someone-else`);
      expect(location).toBe(`${appAddress}?code=code-1&state=someone-else`);
      return { type: 'success', url: location };
    });
    await expect(authorizeServer('forged', MCP)).rejects.toThrow('State mismatch');
    expect(await loadTokens('forged')).toBeNull();
  });

  it('keeps the app’s own for a client ID the person entered', async () => {
    installService();
    mockBrowser.openAuth.mockImplementation(async (authUrl: string) => {
      returnedTo = new URL(authUrl).searchParams.get('redirect_uri')!;
      return { type: 'cancel' };
    });
    await expect(
      authorizeServer('manual', MCP, { manualClient: { clientId: 'mine' } }),
    ).rejects.toThrow('cancelled');
    expect(returnedTo).toBe('offgrid://oauth/callback');
  });

  it('says why in the service’s own words when it refuses both', async () => {
    installService({ accepts: () => false });
    await expect(authorizeServer('refused', MCP)).rejects.toThrow(`This service refused the sign-in: ${REFUSAL}`);
    expect(mockBrowser.openAuth).not.toHaveBeenCalled();
  });
});
