// Opens Home in the web preview at foldable, tablet and phone sizes and fails when anything sticks out
// of the card or column that holds it, or a sentence is squeezed into a sliver.
//
//   npm run build:preview && npm run check:layout -- [preview folder] [folder for pictures]
//
// Needs Chrome or Chromium (CHROME=/path/to/it). Reads a real layout, which jest cannot: it has none.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';

const root = process.argv[2] ?? 'preview/dist';
const pictures = process.argv[3];
const chrome = process.env.CHROME ?? 'google-chrome';

const SIZES = [
  { name: 'fold-open', width: 791, height: 820 },
  { name: 'fold-open-small', width: 768, height: 700 },
  { name: 'fold-closed', width: 411, height: 923 },
  { name: 'tablet-portrait', width: 800, height: 1280 },
  { name: 'tablet-landscape', width: 1280, height: 800 },
  { name: 'phone', width: 360, height: 780 },
];
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.ttf': 'font/ttf', '.png': 'image/png', '.jpg': 'image/jpeg' };

const server = createServer(async (request, response) => {
  const path = normalize(new URL(request.url, 'http://x').pathname);
  try {
    const body = await readFile(join(root, path === '/' ? 'index.html' : path));
    response.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'text/html' }).end(body);
  } catch {
    response.writeHead(404).end();
  }
});
await new Promise(resolve => { server.listen(0, '127.0.0.1', resolve); });

const profile = await mkdtemp(join(tmpdir(), 'check-layout-'));
const browser = spawn(chrome, ['--headless=new', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
const browserUrl = await new Promise((resolve, reject) => {
  browser.once('error', reject);
  browser.stderr.on('data', data => {
    const found = /ws:\/\/\S+/.exec(String(data));
    if (found) resolve(new URL(found[0]));
  });
});
const targets = await (await fetch(`http://${browserUrl.host}/json`)).json();
const socket = new WebSocket(targets.find(target => target.type === 'page').webSocketDebuggerUrl);
await new Promise(resolve => { socket.onopen = resolve; });
let lastId = 0;
const waiting = new Map();
socket.onmessage = event => {
  const message = JSON.parse(event.data);
  const resolve = waiting.get(message.id);
  waiting.delete(message.id);
  if (typeof resolve === 'function') resolve(message.result);
};
const send = (method, params = {}) => new Promise(resolve => {
  waiting.set(++lastId, resolve);
  socket.send(JSON.stringify({ id: lastId, method, params }));
});
const run = async fn => (await send('Runtime.evaluate', { expression: `(${fn})()`, returnByValue: true })).result.value;

/** The preview page is a phone-wide column for translators; here the app gets the whole window. */
const fullWidth = () => {
  document.addEventListener('DOMContentLoaded', () => { document.querySelector('#root').style.maxWidth = 'none'; });
};

/** The preview starts with a model; the card that broke is the one a person with no model sees. */
const withoutModel = () => {
  const set = Storage.prototype.setItem;
  Storage.prototype.setItem = function setItem(key, value) {
    if (key === '@local_llm/downloaded_models') return set.call(this, key, '[]');
    return set.call(this, key, key === 'local-llm-app-storage' ? value.replace(/"activeModelId":"[^"]*"/, '"activeModelId":null') : value);
  };
};

/** With no model the app opens its setup first: "Skip for Now" leads to Home. */
const skipSetup = () => {
  const skip = [...document.querySelectorAll('[role="button"], button')].find(node => node.textContent.trim() === 'Skip for Now');
  skip?.click();
};

const problems = () => {
  const home = document.querySelector('[data-testid="home-screen"]');
  const found = [];
  const label = node => node.closest('[data-testid]')?.dataset.testid + ' "' + node.textContent.slice(0, 40) + '"';
  for (const node of home.querySelectorAll('*')) {
    const box = node.getBoundingClientRect();
    const parent = node.parentElement;
    if (box.width === 0 || getComputedStyle(node).position === 'absolute' || node.closest('svg')) continue;
    const outer = parent.getBoundingClientRect();
    const style = getComputedStyle(parent);
    const margin = getComputedStyle(node);
    const left = outer.left + parseFloat(style.paddingLeft) + Math.min(0, parseFloat(margin.marginLeft));
    const right = outer.right - parseFloat(style.paddingRight) - Math.min(0, parseFloat(margin.marginRight));
    if (box.left < left - 1 || box.right > right + 1) found.push(`sticks out ${Math.round(Math.max(left - box.left, box.right - right))} px: ${label(node)}`);
    const words = node.childElementCount === 0 ? node.textContent.trim() : '';
    if (words && node.scrollHeight > node.clientHeight + 2 && getComputedStyle(node).webkitLineClamp !== 'none') found.push(`cut short: ${label(node)}`);
    // A sentence needs room for about 30 characters on a line (bodySmall is about 6.4 px a letter).
    if (words.length > 30 && box.width < 185 && !node.closest('[data-testid="showcase-grid"]')) found.push(`only ${Math.round(box.width)} px for: ${label(node)}`);
  }
  const cards = [...home.querySelectorAll('[data-testid="showcase-grid"] > *')].slice(0, 2).map(card => card.getBoundingClientRect().top);
  if (cards[0] !== cards[1]) found.push('the feature cards fell to one column');
  return found;
};

let failed = false;
await send('Page.enable');
await send('Page.addScriptToEvaluateOnNewDocument', { source: `(${withoutModel})();(${fullWidth})()` });
for (const { name, width, height } of SIZES) {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: true });
  await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/?size=${name}` });
  for (let tries = 0; tries < 60; tries++) {
    if (await run(() => Boolean(document.querySelector('[data-testid="setup-card"]')))) break;
    await run(skipSetup);
    await new Promise(resolve => { setTimeout(resolve, 500); });
  }
  await new Promise(resolve => { setTimeout(resolve, 1500); });
  const ready = await run(() => Boolean(document.querySelector('[data-testid="setup-card"]')));
  const found = ready ? await run(problems) : ['Home did not open with its setup card'];
  console.log(`${found.length ? 'FAIL' : 'ok  '} ${name} ${width}x${height}`);
  for (const line of found) console.log(`       ${line}`);
  failed ||= found.length > 0;
  if (pictures) {
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    await writeFile(join(pictures, `${name}.png`), Buffer.from(shot.data, 'base64'));
  }
}
socket.close();
browser.kill();
server.close();
process.exit(failed ? 1 : 0);
