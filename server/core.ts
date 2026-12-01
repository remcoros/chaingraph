import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import type { NetworkConfig } from './config';
import { SafeError } from './errors';
import { Limiter } from './limit';
import { logFailure } from './logging';

/** A pooled keep-alive socket reset by the peer before any response arrived.
 * Node documents that servers may close idle pooled connections; a request
 * written to such a stale socket fails with ECONNRESET and `reusedSocket`
 * set. Only that exact transport condition is eligible for one retry. */
class StaleSocketReset extends Error {}

const MAX_COOKIE_BYTES = 4096;

async function readAuthenticationCookie(path: string, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    signal.throwIfAborted();
    if (!(await file.stat()).isFile())
      throw new SafeError('Bitcoin RPC authentication cookie is malformed');
    const bytes = Buffer.alloc(MAX_COOKIE_BYTES + 1);
    let length = 0;
    while (length < bytes.length) {
      signal.throwIfAborted();
      const { bytesRead } = await file.read(bytes, length, bytes.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    signal.throwIfAborted();
    if (length > MAX_COOKIE_BYTES)
      throw new SafeError('Bitcoin RPC authentication cookie is malformed');
    return bytes.toString('utf8', 0, length).trim();
  } finally {
    await file.close();
  }
}

export class CoreClient {
  private limiter: Limiter;
  private id = 0;
  private agent: http.Agent | https.Agent;
  /** Aborted by close() so every in-flight attempt is cancelled promptly,
   * including fresh non-pooled retry sockets that the agent does not own. */
  private lifetime = new AbortController();
  private closed = false;
  constructor(private readonly config: NetworkConfig) {
    this.limiter = new Limiter(config.coreConcurrency, config.corePending, config.queueTimeoutMs);
    const options = {
      keepAlive: true,
      maxSockets: config.coreConcurrency,
      maxFreeSockets: config.coreConcurrency,
    };
    this.agent = config.coreUrl.startsWith('https:')
      ? new https.Agent(options)
      : new http.Agent(options);
  }
  async call(method: string, params: unknown[], signal?: AbortSignal): Promise<unknown> {
    return this.limiter.run(async () => {
      if (this.closed) throw new SafeError('Server is shutting down', 503);
      if (!this.config.coreCookieFile && (!this.config.coreUser || !this.config.corePassword))
        throw new SafeError('Bitcoin RPC is not configured; demo workspaces remain available', 503);
      const timeout = AbortSignal.timeout(this.config.requestTimeoutMs);
      const combined = AbortSignal.any(
        signal ? [signal, timeout, this.lifetime.signal] : [timeout, this.lifetime.signal],
      );
      let auth: string;
      try {
        auth = this.config.coreCookieFile
          ? await readAuthenticationCookie(this.config.coreCookieFile, combined)
          : `${this.config.coreUser}:${this.config.corePassword}`;
        combined.throwIfAborted();
      } catch (error) {
        if (combined.aborted)
          throw new SafeError('Bitcoin RPC request timed out or was cancelled', 504);
        if (error instanceof SafeError) throw error;
        logFailure({
          component: 'bitcoin-rpc',
          operation: 'read-authentication-cookie',
          network: this.config.network,
          error: Object.assign(new Error('Could not read Bitcoin RPC authentication cookie'), {
            code: (error as NodeJS.ErrnoException).code,
          }),
        });
        throw new SafeError('Bitcoin RPC authentication unavailable');
      }
      if (this.config.coreCookieFile && !/^[^:\s]+:[^\s]+$/.test(auth))
        throw new SafeError('Bitcoin RPC authentication cookie is malformed');
      const id = ++this.id;
      const body = JSON.stringify({ jsonrpc: '2.0', id, method, params });
      try {
        let text: string;
        try {
          text = await this.post(auth, body, combined, this.agent);
        } catch (error) {
          // One bounded retry, on a fresh non-pooled socket, only when a stale
          // keep-alive connection was reset before any response. The retry
          // keeps the same overall deadline and limiter slot, and its own
          // failure is final: no recursion, no further attempts.
          if (!(error instanceof StaleSocketReset) || combined.aborted || this.closed) throw error;
          text = await this.post(auth, body, combined, false);
        }
        let value;
        try {
          value = JSON.parse(text);
        } catch {
          // JSON parser diagnostics can contain excerpts of the upstream response.
          throw new SafeError('Invalid Bitcoin RPC response');
        }
        if (!value || typeof value !== 'object' || Array.isArray(value) || value.id !== id)
          throw new SafeError('Invalid Bitcoin RPC response');
        const hasResult = Object.hasOwn(value, 'result');
        if (value.error !== undefined && value.error !== null) {
          if (
            typeof value.error !== 'object' ||
            Array.isArray(value.error) ||
            !Number.isSafeInteger(value.error.code) ||
            typeof value.error.message !== 'string' ||
            (hasResult && value.result !== null)
          )
            throw new SafeError('Invalid Bitcoin RPC response');
          if (method === 'getrawtransaction' && params[1] === 2 && value.error.code === -32603)
            throw new SafeError(
              'Bitcoin RPC previous-output data is unavailable',
              502,
              'core_prevout_unavailable',
            );
          throw new SafeError('Bitcoin RPC rejected the request');
        }
        if (!hasResult) throw new SafeError('Invalid Bitcoin RPC response');
        return value.result;
      } catch (error) {
        if (error instanceof SafeError) throw error;
        logFailure({
          component: 'bitcoin-rpc',
          operation: method,
          network: this.config.network,
          error,
        });
        if (combined.aborted)
          throw new SafeError('Bitcoin RPC request timed out or was cancelled', 504);
        throw new SafeError('Bitcoin RPC connection failed');
      }
    }, signal);
  }
  /** One HTTP attempt. `agent: false` forces a fresh non-pooled socket. */
  private post(
    auth: string,
    body: string,
    combined: AbortSignal,
    agent: http.Agent | https.Agent | false,
  ): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      const url = new URL(this.config.coreUrl);
      const transport = url.protocol === 'https:' ? https : http;
      let responded = false;
      const request = transport.request(
        url,
        {
          method: 'POST',
          signal: combined,
          agent,
          headers: {
            'content-type': 'application/json',
            'content-length': Buffer.byteLength(body),
            authorization: `Basic ${Buffer.from(auth).toString('base64')}`,
          },
        },
        (response) => {
          responded = true;
          clearTimeout(connectTimer);
          if (response.statusCode === 401 || response.statusCode === 403) {
            reject(new SafeError('Bitcoin RPC authentication failed'));
            response.destroy();
            return;
          }
          const chunks: Buffer[] = [];
          let size = 0;
          response.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > this.config.maxResponseBytes) {
              reject(new SafeError('Upstream response exceeds configured size limit', 413));
              request.destroy();
              response.destroy();
              return;
            }
            chunks.push(chunk);
          });
          response.on('error', reject);
          response.on('end', () => {
            if (!response.statusCode || response.statusCode < 200 || response.statusCode >= 300) {
              reject(new SafeError('Bitcoin RPC request failed'));
              return;
            }
            resolve(Buffer.concat(chunks).toString('utf8'));
          });
        },
      );
      const connectTimer = setTimeout(() => {
        reject(new SafeError('Bitcoin RPC connection timed out', 504));
        request.destroy();
      }, this.config.connectTimeoutMs);
      request.once('socket', (socket) => {
        if (!socket.connecting) clearTimeout(connectTimer);
        else
          socket.once(url.protocol === 'https:' ? 'secureConnect' : 'connect', () =>
            clearTimeout(connectTimer),
          );
      });
      request.on('error', (error) => {
        clearTimeout(connectTimer);
        reject(
          !responded &&
            (error as NodeJS.ErrnoException).code === 'ECONNRESET' &&
            request.reusedSocket
            ? new StaleSocketReset()
            : error,
        );
      });
      request.end(body);
    });
  }
  async chainInfo(signal?: AbortSignal): Promise<{ chain: string; blocks: number }> {
    const info = (await this.call('getblockchaininfo', [], signal)) as {
      chain?: unknown;
      blocks?: unknown;
    } | null;
    if (!info || info.chain !== (this.config.network === 'mainnet' ? 'main' : 'testnet4'))
      throw new SafeError('Bitcoin RPC network does not match the configured network', 503);
    if (
      typeof info.blocks !== 'number' ||
      !Number.isInteger(info.blocks) ||
      info.blocks < 0 ||
      info.blocks > 0x7fffffff
    )
      throw new SafeError('Invalid Bitcoin chain status');
    return info as { chain: string; blocks: number };
  }
  close() {
    this.closed = true;
    this.lifetime.abort();
    this.agent.destroy();
  }
}
