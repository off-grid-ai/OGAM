/**
 * A sign-in return address on this phone: `http://127.0.0.1:<port>/callback`.
 *
 * Some services refuse an app's own scheme (`offgrid://`) as the place to come back to and take only
 * HTTPS or this device itself (RFC 8252, section 7.3). For those we listen here while the sign-in is
 * open, and hand whatever arrives straight on to the app's scheme, where the sign-in browser is
 * already waiting. Nothing leaves the phone, and nothing is kept: whether the answer is the one we
 * asked for is still decided by the sign-in's own state and PKCE checks.
 */
import TcpSocket from 'react-native-tcp-socket';
import { Buffer } from 'buffer';

const LOOPBACK = '127.0.0.1';
const CALLBACK_PATH = '/callback';
/** A callback is one short GET; anything longer is not a browser coming back from a sign-in. */
const MAX_REQUEST_BYTES = 16 * 1024;

export interface OAuthLoopback {
  redirectUri: string;
  close: () => void;
}

type Socket = Parameters<NonNullable<Parameters<typeof TcpSocket.createServer>[1]>>[0];

const escapeHtml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Where a request line should be sent on to, or null when it is not the callback. */
export function callbackTarget(requestLine: string, appRedirectUri: string): string | null {
  const match = /^GET (\/[^\s#]*) HTTP\/1\.[01]$/.exec(requestLine);
  if (!match) return null;
  const query = match[1].indexOf('?');
  const path = query === -1 ? match[1] : match[1].slice(0, query);
  return path === CALLBACK_PATH && query !== -1 ? `${appRedirectUri}${match[1].slice(query)}` : null;
}

function response(target: string | null): string {
  // The page is there for a browser that asks before opening an app: the link takes the person back.
  const body = target
    ? `<!doctype html><meta name="viewport" content="width=device-width"><p><a href="${escapeHtml(target)}">Return to Off Grid AI</a></p>`
    : '';
  return [
    target ? 'HTTP/1.1 302 Found' : 'HTTP/1.1 404 Not Found',
    ...(target ? [`Location: ${target}`] : []),
    'Content-Type: text/html; charset=utf-8',
    `Content-Length: ${Buffer.byteLength(body)}`,
    'Cache-Control: no-store',
    'Referrer-Policy: no-referrer',
    'Connection: close',
    '',
    body,
  ].join('\r\n');
}

/** Start listening on this phone only. The caller closes it when the sign-in ends, however it ends. */
export function openOAuthLoopback(appRedirectUri: string): Promise<OAuthLoopback> {
  return new Promise((resolve, reject) => {
    const open = new Set<Socket>();
    const server = TcpSocket.createServer({}, socket => {
      open.add(socket);
      let received = '';
      let answered = false;
      socket.on('data', chunk => {
        if (answered) return;
        received += chunk.toString();
        const end = received.indexOf('\r\n');
        if (end === -1 && received.length <= MAX_REQUEST_BYTES) return;
        answered = true;
        socket.end(response(callbackTarget(received.slice(0, Math.max(end, 0)), appRedirectUri)));
      });
      socket.on('error', () => socket.destroy());
      socket.on('close', () => open.delete(socket));
    });
    let closed = false;
    const close = (): void => {
      if (closed) return;
      closed = true;
      server.close();
      open.forEach(socket => socket.destroy());
    };
    server.on('error', error => {
      close();
      reject(new Error(`Could not prepare the sign-in: ${error.message}`));
    });
    server.listen({ port: 0, host: LOOPBACK }, () => {
      const address = server.address();
      const port = address && typeof address === 'object' ? address.port : undefined;
      if (!port) {
        close();
        reject(new Error('Could not prepare the sign-in.'));
        return;
      }
      resolve({ redirectUri: `http://${LOOPBACK}:${port}${CALLBACK_PATH}`, close });
    });
  });
}
