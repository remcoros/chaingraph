import assert, { AssertionError } from 'node:assert/strict';
import { JSDOM } from 'jsdom';

// No browser or upstream RPC: verify the real production HTTP surface.
let step = 'smoke URL configuration';
async function get(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(10000), redirect: 'error' });
  assert.equal(response.status, 200, `Expected HTTP 200, received ${response.status}.`);
  assert.equal(
    response.headers.get('x-content-type-options'),
    'nosniff',
    'Expected X-Content-Type-Options: nosniff.',
  );
  assert.equal(
    response.headers.get('referrer-policy'),
    'no-referrer',
    'Expected Referrer-Policy: no-referrer.',
  );
  return response;
}
function mediaType(response) {
  return response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
}
try {
  const base = new URL(process.env.CHAINGRAPH_SMOKE_URL ?? 'http://127.0.0.1:4300');
  assert(['http:', 'https:'].includes(base.protocol), 'Expected an HTTP or HTTPS smoke URL.');
  step = 'application document';
  const response = await get(base);
  assert.equal(mediaType(response), 'text/html', 'Expected the HTML media type.');
  const policy = response.headers.get('content-security-policy');
  assert(policy && !policy.includes(','), 'Expected one Content-Security-Policy header.');
  const directives = new Map();
  for (const part of policy
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean)) {
    const [directive, ...values] = part.split(/\s+/);
    const name = directive.toLowerCase();
    assert(!directives.has(name), 'Content-Security-Policy contains a duplicate directive.');
    directives.set(name, values);
  }
  for (const name of ['default-src', 'script-src', 'connect-src'])
    assert.deepEqual(directives.get(name), ["'self'"], `Expected same-origin ${name} only.`);
  for (const name of ['object-src', 'base-uri', 'frame-ancestors'])
    assert.deepEqual(directives.get(name), ["'none'"], `Expected ${name} to disallow sources.`);
  assert(
    !directives.has('script-src-elem') && !directives.has('script-src-attr'),
    'Unexpected separate script policies.',
  );
  const workers = directives.get('worker-src') ?? [];
  assert(
    workers.includes("'self'") && workers.every((source) => ["'self'", 'blob:'].includes(source)),
    'Unexpected worker-src sources.',
  );

  step = 'built JavaScript and stylesheet assets';
  const { document } = new JSDOM(await response.text()).window;
  const modules = document.querySelectorAll('script[type="module"][src]');
  const styles = document.querySelectorAll('link[rel~="stylesheet"][href]');
  const preloads = document.querySelectorAll('link[rel~="modulepreload"][href]');
  assert(modules.length > 0 && styles.length > 0, 'Expected a built module entry and stylesheet.');
  const assets = [
    ...Array.from(modules, (entry) => ({
      url: entry.src,
      types: ['text/javascript', 'application/javascript'],
    })),
    ...Array.from(preloads, (preload) => ({
      url: preload.href,
      types: ['text/javascript', 'application/javascript'],
    })),
    ...Array.from(styles, (style) => ({ url: style.href, types: ['text/css'] })),
  ];
  for (const { url, types } of assets) {
    const asset = new URL(url, base);
    assert(
      asset.origin === base.origin && asset.pathname.startsWith('/assets/'),
      'Expected a built same-origin asset.',
    );
    const assetResponse = await get(asset);
    assert(
      types.some((type) => type === mediaType(assetResponse)),
      'Unexpected built asset media type.',
    );
    assert((await assetResponse.text()).length > 0, 'Built asset is empty.');
  }

  step = 'configured network discovery';
  const discovery = await get(new URL('/api/networks', base));
  assert.equal(
    discovery.headers.get('cache-control'),
    'no-store',
    'Expected Cache-Control: no-store.',
  );
  const { networks } = await discovery.json();
  assert(Array.isArray(networks) && networks.length > 0, 'No configured networks returned.');
  assert.equal(new Set(networks).size, networks.length, 'Duplicate configured network.');
  assert(
    networks.every((network) => ['mainnet', 'testnet4'].includes(network)),
    'Unexpected configured network.',
  );
  console.log(
    'Production HTTP smoke passed: built assets, security headers, configured networks. No upstream requests.',
  );
} catch (error) {
  let reason = 'Request or response could not be checked.';
  if (step === 'smoke URL configuration')
    reason = 'Set CHAINGRAPH_SMOKE_URL to an HTTP or HTTPS URL.';
  else if (error instanceof AssertionError) reason = error.message;
  else if (error instanceof Error && error.name === 'TimeoutError') reason = 'Request timed out.';
  console.error(`Production HTTP smoke failed at ${step}. ${reason}`);
  process.exitCode = 1;
}
