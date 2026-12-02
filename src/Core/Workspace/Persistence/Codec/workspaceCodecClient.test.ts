import { afterEach, describe, expect, it, vi } from 'vitest';
import { createWorkspace } from '../../createWorkspace';
import { decryptWorkspaceOffThread, encryptWorkspaceOffThread } from './workspaceCodecClient';
import type { EncryptedEnvelope } from './encryptedEnvelope';

const envelope: EncryptedEnvelope = {
  format: 'chaingraph-workspace',
  version: 2,
  compression: 'none',
  cipher: 'AES-256-GCM',
  kdf: 'PBKDF2-SHA256',
  iterations: 600000,
  salt: 'AAAAAAAAAAAAAAAAAAAAAA==',
  iv: 'AAAAAAAAAAAAAAAA',
  ciphertext: 'AAAAAAAAAAAAAAAAAAAAAAAA',
};
const workspace = createWorkspace('Worker fixture', 'mainnet');
class FakeWorker {
  static instances: FakeWorker[] = [];
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  onmessageerror: (() => void) | null = null;
  terminate = vi.fn();
  request?: { type: string; id: string };
  constructor() {
    FakeWorker.instances.push(this);
  }
  postMessage(request: { type: string; id: string }) {
    this.request = request;
  }
  decrypted() {
    this.onmessage?.({
      data: { type: 'workspace-decrypted', id: this.request!.id, workspace },
    } as MessageEvent);
  }
  success() {
    this.onmessage?.({
      data: { type: 'workspace-encrypted', id: this.request!.id, envelope },
    } as MessageEvent);
  }
}
function setup() {
  FakeWorker.instances = [];
  vi.stubGlobal('window', {});
  vi.stubGlobal('Worker', FakeWorker);
}
async function latest() {
  await vi.waitFor(() => expect(FakeWorker.instances.length).toBeGreaterThan(0));
  return FakeWorker.instances.at(-1)!;
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('browser encrypted-save worker lifecycle', () => {
  it('returns only an envelope and terminates the job worker', async () => {
    setup();
    const result = encryptWorkspaceOffThread(workspace, 'public fixture password');
    const worker = await latest();
    expect(worker.request?.type).toBe('encrypt-workspace');
    worker.success();
    expect(await result).toEqual(envelope);
    expect(worker.terminate).toHaveBeenCalledTimes(1);
  });
  it('sanitizes worker failures, terminates and allows a fresh retry', async () => {
    setup();
    const result = encryptWorkspaceOffThread(workspace, 'public fixture password');
    const rejected = Promise.all([
      expect(result).rejects.toThrow('worker stopped'),
      expect(result).rejects.not.toThrow('secret upstream detail'),
    ]);
    const worker = await latest();
    worker.onerror?.({ preventDefault() {}, message: 'secret upstream detail' } as ErrorEvent);
    await rejected;
    expect(worker.terminate).toHaveBeenCalledTimes(1);
    const retry = encryptWorkspaceOffThread(workspace, 'public fixture password');
    await vi.waitFor(() => expect(FakeWorker.instances).toHaveLength(2));
    FakeWorker.instances[1].success();
    await expect(retry).resolves.toEqual(envelope);
  });
  it('checks activity again when a queued job reaches the front', async () => {
    setup();
    let resume!: () => void;
    const idle = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const checkActivity = vi.fn(() => idle);
    const first = encryptWorkspaceOffThread(workspace, 'public fixture password');
    const second = encryptWorkspaceOffThread(workspace, 'public fixture password', checkActivity);
    const worker = await latest();
    expect(checkActivity).not.toHaveBeenCalled();
    worker.success();
    await first;
    await vi.waitFor(() => expect(checkActivity).toHaveBeenCalled());
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(FakeWorker.instances).toHaveLength(1);
    resume();
    await vi.waitFor(() => expect(FakeWorker.instances).toHaveLength(2));
    FakeWorker.instances[1].success();
    await second;
  });
  it('fails closed when the browser cannot start a worker', async () => {
    setup();
    vi.stubGlobal(
      'Worker',
      class {
        constructor() {
          throw new Error('private failure detail');
        }
      },
    );
    await expect(encryptWorkspaceOffThread(workspace, 'public fixture password')).rejects.toThrow(
      'could not start',
    );
  });
  it('reports unavailable Web Crypto before starting a workspace worker', async () => {
    setup();
    vi.stubGlobal('crypto', {});
    await expect(
      encryptWorkspaceOffThread(workspace, 'public fixture password'),
    ).rejects.toMatchObject({ code: 'crypto-unavailable' });
    expect(FakeWorker.instances).toHaveLength(0);
  });
  it('rejects a mismatched response and terminates it', async () => {
    setup();
    const pending = encryptWorkspaceOffThread(workspace, 'public fixture password');
    const rejected = expect(pending).rejects.toThrow('unexpected result');
    const worker = await latest();
    worker.onmessage?.({
      data: { type: 'workspace-encrypted', id: 'wrong', envelope },
    } as MessageEvent);
    await rejected;
    expect(worker.terminate).toHaveBeenCalledTimes(1);
  });
});

describe('browser workspace read worker lifecycle', () => {
  it('rejects a worker response that has not migrated the workspace schema', async () => {
    setup();
    const result = decryptWorkspaceOffThread(envelope, 'public fixture password');
    const rejected = expect(result).rejects.toThrow('unexpected result');
    const worker = await latest();
    worker.onmessage?.({
      data: {
        type: 'workspace-decrypted',
        id: worker.request!.id,
        workspace: { ...workspace, version: 1 },
      },
    } as MessageEvent);
    await rejected;
    expect(worker.terminate).toHaveBeenCalledTimes(1);
  });

  it('sends encrypted files to the worker and returns the validated workspace', async () => {
    setup();
    const file = new Blob(['encrypted file fixture']);
    const result = decryptWorkspaceOffThread(file, 'public fixture password');
    const worker = await latest();
    expect(worker.request).toMatchObject({ type: 'decrypt-workspace', input: file });
    worker.decrypted();
    expect(await result).toEqual(workspace);
    expect(worker.terminate).toHaveBeenCalledTimes(1);
  });

  it('terminates active reads on cancellation and ignores a late result', async () => {
    setup();
    const controller = new AbortController();
    const result = decryptWorkspaceOffThread(
      envelope,
      'public fixture password',
      controller.signal,
    );
    const rejected = expect(result).rejects.toMatchObject({ name: 'AbortError' });
    const worker = await latest();
    const late = worker.onmessage;
    controller.abort();
    late?.({
      data: { type: 'workspace-decrypted', id: worker.request!.id, workspace },
    } as MessageEvent);
    await rejected;
    expect(worker.terminate).toHaveBeenCalledTimes(1);
    const retry = decryptWorkspaceOffThread(envelope, 'public fixture password');
    await vi.waitFor(() => expect(FakeWorker.instances).toHaveLength(2));
    FakeWorker.instances[1].decrypted();
    await expect(retry).resolves.toEqual(workspace);
  });

  it('cancels a queued read promptly without cancelling an earlier save', async () => {
    setup();
    const save = encryptWorkspaceOffThread(workspace, 'public fixture password');
    const worker = await latest();
    const controller = new AbortController();
    const read = decryptWorkspaceOffThread(envelope, 'public fixture password', controller.signal);
    const rejected = expect(read).rejects.toMatchObject({ name: 'AbortError' });
    controller.abort();
    await rejected;
    expect(worker.terminate).not.toHaveBeenCalled();
    worker.success();
    await save;
    await Promise.resolve();
    expect(FakeWorker.instances).toHaveLength(1);
  });

  it('surfaces only allowlisted failure codes, including future schema and missing codecs', async () => {
    setup();
    for (const [code, message] of [
      ['schema-version', 'Unsupported workspace schema'],
      ['compression-unavailable', 'gzip support'],
      ['size-limit', '32 MiB'],
      ['secret payload', 'validation failed'],
    ]) {
      const count = FakeWorker.instances.length;
      const result = decryptWorkspaceOffThread(envelope, 'public fixture password');
      const rejected = Promise.all([
        expect(result).rejects.toThrow(message),
        expect(result).rejects.not.toThrow('secret payload'),
      ]);
      await vi.waitFor(() => expect(FakeWorker.instances).toHaveLength(count + 1));
      const worker = FakeWorker.instances.at(-1)!;
      worker.onmessage?.({
        data: {
          type: 'workspace-operation-failed',
          id: worker.request!.id,
          code,
          message: 'secret payload',
        },
      } as MessageEvent);
      await rejected;
      expect(worker.terminate).toHaveBeenCalledTimes(1);
    }
  });

  it('keeps private record keys and worker error text out of validation failures', async () => {
    setup();
    const result = decryptWorkspaceOffThread(envelope, 'public fixture password');
    const rejected = result.catch((error: Error) => error);
    const worker = await latest();
    worker.onmessage?.({
      data: {
        type: 'workspace-operation-failed',
        id: worker.request!.id,
        code: 'validation',
        detail: 'chainData.addressHistories.private-fixture-key',
        message: 'private parser text',
      },
    } as MessageEvent);
    const error = await rejected;
    expect(error).toMatchObject({ code: 'validation' });
    expect(String(error)).not.toContain('private-fixture-key');
    expect(String(error)).not.toContain('private parser text');
  });

  it('times out a stalled read and terminates the worker', async () => {
    setup();
    vi.useFakeTimers();
    const result = decryptWorkspaceOffThread(envelope, 'public fixture password');
    const rejected = expect(result).rejects.toThrow('took too long');
    await vi.advanceTimersByTimeAsync(0);
    expect(FakeWorker.instances).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(120_000);
    await rejected;
    expect(FakeWorker.instances[0].terminate).toHaveBeenCalledTimes(1);
  });

  it('rejects missing workers instead of validating on the browser UI thread', async () => {
    setup();
    vi.stubGlobal('Worker', undefined);
    await expect(decryptWorkspaceOffThread(envelope, 'public fixture password')).rejects.toThrow(
      'Web Worker support',
    );
  });
});
