import net from 'node:net';
import tls from 'node:tls';
import type { NetworkConfig } from './config';
import { SafeError } from './errors';
import { Limiter } from './limit';
import { logFailure } from './logging';

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  cleanup: () => void;
}

/** One multiplexed Electrum connection. Retains transport state, never wallet data. */
export class ElectrumClient {
  private socket?: net.Socket;
  private connecting?: Promise<void>;
  private pending = new Map<number, Pending>();
  private id = 0;
  private buffer?: Buffer;
  private bufferedBytes = 0;
  private closed = false;
  private genesis?: string;
  private version: unknown;
  private limiter: Limiter;
  constructor(private readonly config: NetworkConfig) {
    this.limiter = new Limiter(
      config.electrumConcurrency,
      config.electrumPending,
      config.queueTimeoutMs,
    );
  }

  private fail(socket: net.Socket, error: SafeError) {
    if (this.socket !== socket) return;
    this.socket = undefined;
    this.genesis = undefined;
    this.version = undefined;
    this.buffer = undefined;
    this.bufferedBytes = 0;
    for (const pending of this.pending.values()) {
      pending.cleanup();
      pending.reject(error);
    }
    this.pending.clear();
    socket.destroy();
  }
  private receive(socket: net.Socket, chunk: Buffer) {
    if (this.socket !== socket) return;
    let offset = 0;
    while (offset < chunk.length) {
      const newline = chunk.indexOf(0x0a, offset);
      const end = newline < 0 ? chunk.length : newline;
      const size = this.bufferedBytes + end - offset;
      if (size > this.config.maxResponseBytes) {
        this.fail(socket, new SafeError('Upstream response exceeds configured size limit', 413));
        return;
      }
      let line = chunk.subarray(offset, end);
      if (this.buffer || newline < 0) {
        // Grow geometrically for fragmented frames. Complete frames in a single
        // chunk need no copy, and processed bytes are released after each line.
        if (!this.buffer || this.buffer.length < size) {
          const capacity = Math.min(
            this.config.maxResponseBytes,
            Math.max(size, 1024, (this.buffer?.length ?? 0) * 2),
          );
          const expanded = Buffer.alloc(capacity);
          this.buffer?.copy(expanded, 0, 0, this.bufferedBytes);
          this.buffer = expanded;
        }
        line.copy(this.buffer, this.bufferedBytes);
        this.bufferedBytes = size;
        if (newline < 0) return;
        line = this.buffer.subarray(0, size);
        this.buffer = undefined;
        this.bufferedBytes = 0;
      }
      offset = end + 1;
      try {
        this.receiveReply(line);
      } catch {
        this.fail(socket, new SafeError('Invalid Electrum response'));
        return;
      }
    }
  }
  private receiveReply(line: Buffer) {
    const message = JSON.parse(line.toString('utf8'));
    if (!message || typeof message !== 'object' || Array.isArray(message)) throw new Error();
    const hasResult = Object.hasOwn(message, 'result');
    const hasError = Object.hasOwn(message, 'error');
    if (
      (message.id === undefined || message.id === null) &&
      typeof message.method === 'string' &&
      !hasResult &&
      !hasError
    )
      return;
    if (!Number.isSafeInteger(message.id)) throw new Error();
    const error = message.error;
    const failed = error !== undefined && error !== null;
    const valid = failed
      ? typeof error === 'object' &&
        !Array.isArray(error) &&
        Number.isSafeInteger(error.code) &&
        typeof error.message === 'string' &&
        (!hasResult || message.result === null)
      : hasResult;
    const pending = this.pending.get(message.id);
    if (!pending) {
      if (!valid) throw new Error();
      return; // Well-formed replies to completed requests may arrive late.
    }
    this.pending.delete(message.id);
    pending.cleanup();
    if (!valid) pending.reject(new SafeError('Invalid Electrum response'));
    else if (failed) pending.reject(new SafeError('Electrum rejected the request'));
    else pending.resolve(message.result);
  }
  private raw(method: string, params: unknown[], signal?: AbortSignal): Promise<unknown> {
    const socket = this.socket;
    if (!socket || socket.destroyed)
      return Promise.reject(new SafeError('Electrum is disconnected'));
    if (signal?.aborted) return Promise.reject(new SafeError('Request cancelled', 408));
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
      };
      const timer = setTimeout(
        () => this.fail(socket, new SafeError('Electrum request timed out', 504)),
        this.config.requestTimeoutMs,
      );
      // Electrum has no per-request cancellation. Keep its concurrency slot until
      // the reply/deadline, so repeated HTTP aborts cannot create unbounded work
      // on the shared socket. Discard the result once its caller has gone away.
      this.pending.set(id, {
        resolve: (value) =>
          signal?.aborted ? reject(new SafeError('Request cancelled', 408)) : resolve(value),
        reject,
        cleanup,
      });
      socket.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`, (error) => {
        if (error) this.fail(socket, new SafeError('Electrum connection failed'));
      });
    });
  }
  private async connect(): Promise<void> {
    if (this.closed) throw new SafeError('Server is shutting down', 503);
    if (this.connecting) return this.connecting;
    if (this.socket && this.genesis) return;
    this.connecting = (async () => {
      const { electrumHost: host, electrumPort: port, electrumTls: encrypted } = this.config;
      const socket = encrypted
        ? tls.connect({
            host,
            port,
            servername: net.isIP(host) ? undefined : host,
            rejectUnauthorized: true,
          })
        : net.connect({ host, port });
      this.socket = socket;
      socket.setNoDelay(true);
      socket.setKeepAlive(true, 30000);
      socket.on('data', (chunk) =>
        this.receive(socket, typeof chunk === 'string' ? Buffer.from(chunk) : chunk),
      );
      socket.on('error', (error) => {
        logFailure({
          component: 'electrum',
          operation: 'socket',
          network: this.config.network,
          error,
        });
        this.fail(socket, new SafeError('Electrum connection failed'));
      });
      socket.on('close', () => this.fail(socket, new SafeError('Electrum disconnected')));
      try {
        await new Promise<void>((resolve, reject) => {
          const cleanup = () => {
            clearTimeout(timer);
            socket.off(event, connected);
            socket.off('error', failed);
            socket.off('close', failed);
          };
          const connected = () => {
            cleanup();
            resolve();
          };
          const failed = () => {
            cleanup();
            reject(new SafeError('Electrum connection failed'));
          };
          const event = encrypted ? 'secureConnect' : 'connect';
          const timer = setTimeout(() => {
            cleanup();
            socket.destroy();
            reject(new SafeError('Electrum connection timed out', 504));
          }, this.config.connectTimeoutMs);
          socket.once(event, connected);
          socket.once('error', failed);
          socket.once('close', failed);
        });
        const version = await this.raw('server.version', ['ChainGraph', '1.4']);
        if (
          !Array.isArray(version) ||
          version.length !== 2 ||
          typeof version[0] !== 'string' ||
          !version[0].length ||
          typeof version[1] !== 'string' ||
          !/^1\.4(?:\.\d+)?$/.test(version[1])
        )
          throw new SafeError('Unsupported Electrum protocol negotiation', 503);
        this.version = version;
        const features = (await this.raw('server.features', [])) as {
          genesis_hash?: unknown;
          hash_function?: unknown;
        } | null;
        if (
          !features ||
          typeof features.genesis_hash !== 'string' ||
          !/^[0-9a-f]{64}$/i.test(features.genesis_hash)
        )
          throw new SafeError('Invalid Electrum network identity');
        if (features.hash_function !== undefined && features.hash_function !== 'sha256')
          throw new SafeError('Unsupported Electrum script hash function', 503);
        this.genesis = features.genesis_hash.toLowerCase();
      } catch (error) {
        this.fail(socket, new SafeError('Electrum connection failed'));
        throw error instanceof SafeError ? error : new SafeError('Electrum connection failed');
      }
    })();
    try {
      await this.connecting;
    } finally {
      this.connecting = undefined;
    }
  }
  async call(
    method: string,
    params: unknown[],
    expectedGenesis: string,
    signal?: AbortSignal,
  ): Promise<unknown> {
    return this.limiter.run(async () => {
      await this.connect();
      if (signal?.aborted) throw new SafeError('Request cancelled', 408);
      if (this.genesis !== expectedGenesis.toLowerCase())
        throw new SafeError('Electrum network does not match Bitcoin RPC', 503);
      if (method === 'server.version') return this.version;
      const result = await this.raw(method, params, signal);
      if (method === 'server.ping' && result !== null)
        throw new SafeError('Invalid Electrum ping response');
      if (method === 'blockchain.scripthash.get_history') {
        if (!Array.isArray(result)) throw new SafeError('Invalid Electrum response');
        if (result.length > this.config.maxHistory)
          throw new SafeError(
            'Address history exceeds configured transaction limit',
            413,
            'address_history_limit',
          );
      }
      return result;
    }, signal);
  }
  close() {
    this.closed = true;
    if (this.socket) this.fail(this.socket, new SafeError('Server is shutting down', 503));
  }
}
