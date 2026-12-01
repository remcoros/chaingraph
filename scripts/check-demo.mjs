import assert from 'node:assert/strict';
import { readFile, readdir, realpath } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { JSDOM } from 'jsdom';

// Inspect the emitted static artifact only. No server, browser or chain requests.
const root = await realpath(resolve(process.argv[2] ?? 'dist-demo'));
const entries = await readdir(root, { recursive: true, withFileTypes: true });
assert(!entries.some((entry) => entry.isSymbolicLink()), 'Pages assets must not contain symlinks.');
const files = entries
  .filter((entry) => entry.isFile())
  .map((entry) => resolve(entry.parentPath, entry.name));
const { document, Node } = new JSDOM(await readFile(resolve(root, 'index.html'), 'utf8')).window;
const configuredBase = process.env.CHAINGRAPH_BASE_PATH ?? '/chaingraph/';
assert(/^\/(?!\/)[^\\?#\s]*$/.test(configuredBase), 'Expected an absolute same-origin base path.');
const base = configuredBase.endsWith('/') ? configuredBase : `${configuredBase}/`;
const entry = document.querySelector('script[type="module"][src]');
assert(
  entry?.getAttribute('src')?.startsWith(`${base}assets/`),
  'Missing demo entry under the configured base.',
);
const [policy, duplicatePolicy] = document.head.querySelectorAll(
  'meta[http-equiv="content-security-policy" i]',
);
assert(policy && !duplicatePolicy, 'Expected one demo CSP in the document head.');
assert(
  [...document.querySelectorAll('script')].every(
    (script) => policy.compareDocumentPosition(script) & Node.DOCUMENT_POSITION_FOLLOWING,
  ),
  'Demo CSP must precede scripts.',
);
const directives = (policy.getAttribute('content') ?? '')
  .split(';')
  .map((part) => part.trim().replace(/\s+/g, ' '))
  .filter(Boolean)
  .sort();
assert.deepEqual(
  directives,
  [
    "base-uri 'none'",
    "connect-src 'self'",
    "default-src 'self'",
    "font-src 'self' data:",
    "img-src 'self' data: blob:",
    "object-src 'none'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "worker-src 'self' blob:",
  ],
  'Unexpected demo CSP.',
);
const [referrer, duplicateReferrer] = document.head.querySelectorAll('meta[name="referrer" i]');
assert(
  referrer?.getAttribute('content') === 'no-referrer' && !duplicateReferrer,
  'Missing demo referrer policy.',
);
const emitted = new Set(files);
const origin = 'https://static.invalid';
function checkReference(reference, from = 'index.html') {
  if (reference.startsWith('data:')) return;
  const url = new URL(reference, `${origin}${base}${from}`);
  assert(
    url.origin === origin && url.pathname.startsWith(base),
    `Asset leaves the build base: ${reference}`,
  );
  const file = resolve(root, decodeURIComponent(url.pathname.slice(base.length)));
  assert(file.startsWith(root + sep) && emitted.has(file), `Missing emitted asset: ${reference}`);
}
for (const element of document.querySelectorAll('script[src], link[href], img[src], source[src]'))
  checkReference(element.getAttribute('src') ?? element.getAttribute('href'));
const snapshots = new Map([
  ['public-wallet', 0],
  ['branching-path', 0],
  ['equal-outputs', 0],
]);
let workers = 0;
let fonts = 0;
let javascript = '';
for (const file of files) {
  const relative = file.slice(root.length + 1).replaceAll('\\', '/');
  if (extname(file) === '.js') {
    const source = await readFile(file, 'utf8');
    javascript += source;
    if (relative.includes('.worker-')) workers++;
    for (const [, reference] of source.matchAll(/["'](\/[^"'\s]+\.(?:js|json|css|woff2))["']/g))
      checkReference(reference, relative);
    for (const [, reference] of source.matchAll(
      /\b(?:from|import(?:\s*\()?)\s*["'](\.[^"']+\.js)["']/g,
    ))
      checkReference(reference, relative);
  }
  if (extname(file) === '.css') {
    const source = await readFile(file, 'utf8');
    for (const [, reference] of source.matchAll(/url\(["']?([^"')]+)["']?\)/g))
      checkReference(reference, relative);
  }
  if (file.endsWith('.woff2')) fonts++;
  const snapshot = /(?:^|\/)demo-(public-wallet|branching-path|equal-outputs)-[^/]+\.json$/.exec(
    relative,
  )?.[1];
  if (snapshot) snapshots.set(snapshot, snapshots.get(snapshot) + 1);
}
assert(
  workers >= 4 && fonts >= 2 && [...snapshots.values()].every((count) => count === 1),
  'Expected demo workers, fonts and three captured investigations.',
);
for (const endpoint of ['/api/rpc', '/api/networks', '/api/status'])
  assert(!javascript.includes(endpoint), 'Live chain transport was emitted in the demo.');
assert(
  javascript.includes(`${base}examples/bip329/`),
  'Public download links do not use the build base.',
);
for (const file of ['sparrow', 'review-cases'])
  checkReference(`${base}examples/bip329/${file}.jsonl`);
console.log(
  `Demo artifact passed: base ${base}, ${files.length} files, ${workers} workers, ${fonts} fonts, ${snapshots.size} snapshots. No browser or live requests.`,
);
