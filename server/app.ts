import express, { type ErrorRequestHandler } from 'express';
import { isIPv6 } from 'node:net';
import path from 'node:path';
import type { Network, ServerConfig } from './config';
import { NetworkRegistry } from './networks';
import { errorMessage, SafeError } from './errors';
import { logFailure } from './logging';
import { parseRpc } from './rpc-schema';

function responseOpen(res: express.Response) {
  return !res.headersSent && !res.destroyed;
}

export function createApp(
  config: ServerConfig,
  options: { staticDirectory?: string | false } = {},
) {
  const app = express();
  const networks = new NetworkRegistry(config);
  const bindHost = isIPv6(config.host) ? `[${config.host.split('%')[0]}]` : config.host;
  const allowedHosts = new Set([
    'localhost',
    '127.0.0.1',
    '[::1]',
    new URL(`http://${bindHost}`).hostname,
    ...config.allowedOrigins.map((origin) => new URL(origin).hostname),
  ]);
  app.disable('x-powered-by');
  app.set('trust proxy', false);
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob:; connect-src 'self'; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
    );
    next();
  });
  // Check Host as well as Origin to prevent DNS rebinding to a loopback service.
  app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    let hostname: string;
    try {
      hostname = new URL(`http://${req.headers.host ?? ''}`).hostname;
    } catch {
      res.status(403).json({ error: 'Host not allowed' });
      return;
    }
    if (!allowedHosts.has(hostname)) {
      res.status(403).json({ error: 'Host not allowed' });
      return;
    }
    const origin = req.headers.origin;
    const sameOrigin = `${req.protocol}://${req.headers.host}`;
    if (origin && origin !== sameOrigin && !config.allowedOrigins.includes(origin)) {
      res.status(403).json({ error: 'Origin not allowed' });
      return;
    }
    if (!origin && req.headers['sec-fetch-site'] === 'cross-site') {
      res.status(403).json({ error: 'Origin not allowed' });
      return;
    }
    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    }
    if (req.method === 'OPTIONS') {
      res.sendStatus(204);
      return;
    }
    next();
  });
  // One global window bounds work without retaining per-wallet or per-address data.
  let windowStart = Date.now(),
    requests = 0;
  app.use('/api', (_req, res, next) => {
    if (Date.now() - windowStart >= config.rateLimitWindowMs) {
      windowStart = Date.now();
      requests = 0;
    }
    if (config.rateLimitMax && ++requests > config.rateLimitMax) {
      res.status(429).json({ error: 'Rate limit reached; retry later' });
      return;
    }
    next();
  });
  // A 500-outpoint request fits within 64 KiB. RPC schemas still bound every method.
  app.use(
    '/api',
    express.json({ limit: networks.spenderIndexNetworks().length ? '64kb' : '16kb', strict: true }),
  );
  const requestSignal = (res: express.Response, statusNetwork?: string) => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
      if (responseOpen(res))
        res
          .status(statusNetwork ? 200 : 504)
          .json(
            statusNetwork
              ? { network: statusNetwork, connected: false, error: 'Request timed out' }
              : { error: 'Request timed out' },
          );
    }, config.handlerTimeoutMs);
    res.once('close', () => {
      clearTimeout(timer);
      controller.abort();
    });
    return controller.signal;
  };
  // Discovery is independent of health: an unavailable pair cannot hide another.
  app.get('/api/networks', (_req, res) => {
    const spenderIndexNetworks = networks.spenderIndexNetworks();
    res.json({
      networks: networks.configured(),
      ...(spenderIndexNetworks.length ? { spenderIndexNetworks } : {}),
    });
  });
  app.get('/api/status', async (req, res) => {
    let failure: { component: 'bitcoin-rpc' | 'electrum' | 'http-api'; operation: string } = {
      component: 'http-api',
      operation: 'status',
    };
    let pair: ReturnType<NetworkRegistry['get']>;
    try {
      pair = networks.get(req.query.network);
    } catch (error) {
      logFailure({ ...failure, error });
      if (responseOpen(res))
        res.status(error instanceof SafeError ? error.status : 400).json({
          error: errorMessage(error),
          ...(error instanceof SafeError && error.code ? { code: error.code } : {}),
        });
      return;
    }
    const signal = requestSignal(res, pair.config.network);
    try {
      failure = { component: 'bitcoin-rpc', operation: 'getblockchaininfo' };
      const info = await pair.core.chainInfo(signal);
      // Negotiated version is connection metadata; a fresh ping checks that the
      // server still answers after handshake, rather than reporting a stale socket.
      failure = { component: 'bitcoin-rpc', operation: 'getblockhash' };
      const genesis = await pair.genesis(signal);
      failure = { component: 'electrum', operation: 'server.ping' };
      await pair.electrum.call('server.ping', [], genesis, signal);
      if (responseOpen(res))
        res.json({ network: pair.config.network, connected: true, height: info.blocks });
    } catch (error) {
      logFailure({ ...failure, network: pair.config.network, error });
      if (responseOpen(res))
        res.json({ network: pair.config.network, connected: false, error: errorMessage(error) });
    }
  });
  app.post('/api/rpc', async (req, res) => {
    const signal = requestSignal(res);
    let failure: { component: 'bitcoin-rpc' | 'electrum' | 'http-api'; operation: string } = {
      component: 'http-api',
      operation: 'rpc',
    };
    let selectedNetwork: Network | undefined;
    try {
      if (!req.is('application/json'))
        throw new SafeError('Content-Type must be application/json', 415);
      const { network, target, method, params } = parseRpc(req.body);
      selectedNetwork = network;
      failure = { component: 'bitcoin-rpc', operation: method };
      const pair = networks.get(network);
      let result: unknown;
      if (target === 'core' && method === 'gettxspendingprevout') {
        result = await pair.spendingPrevouts(params, signal);
      } else {
        failure = { component: 'bitcoin-rpc', operation: 'getblockchaininfo' };
        const info = await pair.core.chainInfo(signal);
        if (target === 'core') {
          failure = { component: 'bitcoin-rpc', operation: method };
          result =
            method === 'getblockchaininfo' ? info : await pair.core.call(method, params, signal);
        } else {
          failure = { component: 'bitcoin-rpc', operation: 'getblockhash' };
          const genesis = await pair.genesis(signal);
          failure = { component: 'electrum', operation: method };
          result = await pair.electrum.call(method, params, genesis, signal);
        }
      }
      if (responseOpen(res)) {
        const body = JSON.stringify({ result });
        if (
          Buffer.byteLength(body) > Math.min(config.maxResponseBytes, pair.config.maxResponseBytes)
        ) {
          failure = { component: 'http-api', operation: 'serialize-response' };
          throw new SafeError('Response exceeds configured size limit', 413);
        }
        res.type('json').send(body);
      }
    } catch (error) {
      logFailure({ ...failure, ...(selectedNetwork ? { network: selectedNetwork } : {}), error });
      if (responseOpen(res))
        res.status(error instanceof SafeError ? error.status : 502).json({
          error: errorMessage(error),
          ...(error instanceof SafeError && error.code ? { code: error.code } : {}),
        });
    }
  });
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API route not found' });
  });
  const directory =
    options.staticDirectory === false
      ? undefined
      : (options.staticDirectory ?? path.resolve('dist'));
  if (directory) {
    app.use(
      express.static(directory, {
        setHeaders(res, filePath) {
          // Vite emits eight-character content hashes under assets/. Match the
          // served file, so a missing asset's HTML fallback cannot be immutable.
          const relativePath = path.relative(directory, filePath);
          const hashedAsset =
            /^assets[\\/].+-[A-Za-z0-9_-]{8}\.[^\\/]+$/.test(relativePath) &&
            !/\.html?$/i.test(filePath);
          res.setHeader(
            'Cache-Control',
            hashedAsset ? 'public, max-age=31536000, immutable' : 'no-cache',
          );
        },
      }),
    );
    app.get('/{*path}', (_req, res, next) => {
      res.sendFile(
        'index.html',
        { root: directory, headers: { 'Cache-Control': 'no-cache' } },
        (error) => {
          if (error) next(error);
        },
      );
    });
  }
  const errors: ErrorRequestHandler = (error, _req, res, _next) => {
    if (!responseOpen(res)) return;
    switch (error?.type) {
      case 'entity.too.large':
        res.status(413).json({ error: 'Request too large' });
        return;
      case 'entity.parse.failed':
        res.status(400).json({ error: 'Invalid JSON request' });
        return;
      case 'charset.unsupported':
      case 'encoding.unsupported':
        res.status(415).json({ error: 'Unsupported request encoding' });
        return;
    }
    if (error?.status === 404) res.status(404).json({ error: 'Application file not found' });
    else res.status(500).json({ error: 'Request failed' });
  };
  app.use(errors);
  return {
    app,
    close: () => networks.close(),
  };
}
