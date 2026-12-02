import { createCipheriv, pbkdf2Sync } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildGraph } from '../../../../App/Workspace/GraphState/graphEvidence';
import { createWorkspace } from '../../createWorkspace';
import { CURRENT_WORKSPACE_VERSION, type Workspace } from '../../workspace';
import {
  decryptWorkspace,
  encryptWorkspace,
  MAX_ENCRYPTED_FILE_BYTES,
  type EncryptedEnvelope,
} from '../Codec/encryptedEnvelope';
import { decryptAndValidateWorkspace, validateAndEncryptWorkspace } from '../Codec/workspaceCodec';
import { createBrowserWorkspaceStore } from './workspaceStoreFixture';
import { transactionScheduler } from '../../../ChainData/transactionScheduler';
import { legacyWorkspace } from '../../../../../tests/fixtures/legacyWorkspace';
import {
  inspectLabels,
  planLabelImport,
  defaultLabelImportOptions,
} from '../../Annotations/labels';

const password = 'public format integration fixture';
// Independent pre-compression writer, including the exact legacy AAD order.
function legacyEnvelope(payload: unknown): EncryptedEnvelope {
  const salt = Buffer.alloc(16, 3),
    iv = Buffer.alloc(12, 4);
  const header = {
    format: 'chaingraph-workspace' as const,
    version: 1 as const,
    cipher: 'AES-256-GCM' as const,
    kdf: 'PBKDF2-SHA256' as const,
    iterations: 600000 as const,
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
  };
  const cipher = createCipheriv(
    'aes-256-gcm',
    pbkdf2Sync(password, salt, 600000, 32, 'sha256'),
    iv,
  );
  cipher.setAAD(Buffer.from(JSON.stringify(header)));
  const body = Buffer.concat([
    cipher.update(JSON.stringify(payload)),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  return { ...header, ciphertext: body.toString('base64') };
}
function storageFixture(initial: string | null = null) {
  let raw = initial,
    fail = false;
  return {
    getItem: () => raw,
    setItem: (_key: string, value: string) => {
      if (fail) throw new Error('Synthetic storage failure');
      raw = value;
    },
    fail: (value: boolean) => {
      fail = value;
    },
  };
}
function savedIndex(workspace: { id: string; name: string }, envelope: unknown) {
  return JSON.stringify([
    { id: workspace.id, publicName: workspace.name, savedAt: '2026-09-10T00:00:00.000Z', envelope },
  ]);
}
afterEach(() => vi.unstubAllGlobals());

describe('workspace format at persistence and import boundaries', () => {
  it('preserves an imported 255-character label through encrypted save and reopen', async () => {
    const workspace = createWorkspace('Long label fixture', 'mainnet');
    const txid = 'a'.repeat(64);
    const label = 'é'.repeat(255);
    workspace.annotations.entities = planLabelImport(
      workspace,
      inspectLabels(JSON.stringify({ type: 'tx', ref: txid, label }), workspace.network),
      defaultLabelImportOptions(workspace.network),
    ).next.annotations.entities;
    const envelope = await validateAndEncryptWorkspace(workspace, password);
    const reopened = await decryptAndValidateWorkspace(envelope, password);
    expect(reopened.annotations.entities[`tx:${txid}`].label).toBe(label);
  });

  it('validates legacy observations before persisting migrated membership without dropping other fields', async () => {
    const current = createWorkspace('Legacy save fixture', 'mainnet');
    const txid = 'a'.repeat(64);
    current.chainData.transactions[txid] = {
      txid,
      vin: [{ coinbase: '00' }],
      vout: [{ n: 0, value: 1, scriptPubKey: {} }],
    };
    const { graphNodeIds: _membership, ...view } = current.view;
    const legacy = {
      ...legacyWorkspace(current, 1),
      view,
      retainedField: 'public fixture metadata',
    };
    const original = structuredClone(legacy);
    const saved = await validateAndEncryptWorkspace(legacy as unknown as Workspace, password);
    expect(await decryptWorkspace(saved, password)).toMatchObject({
      version: CURRENT_WORKSPACE_VERSION,
      view: { graphNodeIds: buildGraph(current).nodes.map((node) => node.id) },
      retainedField: 'public fixture metadata',
    });
    const restored = await decryptAndValidateWorkspace(saved, password);
    expect(restored.view.graphNodeIds).toEqual(buildGraph(current).nodes.map((node) => node.id));
    expect(legacy).toEqual(original);
  });

  it('opens a legacy backup with contradictory placement without losing its transactions', async () => {
    const workspace = createWorkspace('Legacy placement fixture', 'mainnet');
    const transactions = Object.fromEntries(
      ['a', 'b', 'c'].map((digit) => {
        const txid = digit.repeat(64);
        return [
          txid,
          {
            txid,
            vin: [{ coinbase: '00' }],
            vout: [{ n: 0, value: 1, scriptPubKey: { hex: '51' } }],
          },
        ];
      }),
    );
    const placement = [
      ['a'.repeat(64), 0],
      ['b'.repeat(64), -1],
      ['c'.repeat(64), 1],
    ] as const;
    const legacy = {
      ...legacyWorkspace(workspace, 4),
      transactions: Object.fromEntries(
        placement.map(([txid, confirmations]) => [
          txid,
          { ...transactions[txid], blockHeight: 100, confirmations },
        ]),
      ),
    };
    const backup = legacyEnvelope(legacy);
    const restored = await decryptAndValidateWorkspace(backup, password);
    expect(restored.chainData.transactions).toEqual({
      ...transactions,
      ['c'.repeat(64)]: {
        ...transactions['c'.repeat(64)],
        status: { kind: 'confirmed', blockHeight: 100, confirmations: 1 },
      },
    });
  });

  it('reopens a saved output whose legacy witness report is resolved by a raw prevout', async () => {
    const workspace = createWorkspace('Anchor backup fixture', 'mainnet');
    const creator = 'a'.repeat(64),
      spender = 'b'.repeat(64);
    workspace.chainData.transactions = {
      [creator]: {
        txid: creator,
        vin: [{ coinbase: '00' }],
        vout: [{ n: 0, value: 1, scriptPubKey: { type: 'witness_unknown' } }],
      },
      [spender]: {
        txid: spender,
        vin: [{ txid: creator, vout: 0, prevout: { value: 1, scriptPubKey: { hex: '51024e73' } } }],
        vout: [{ n: 0, value: 0.9, scriptPubKey: { hex: '51' } }],
      },
    };
    const backup = await encryptWorkspace(workspace, password);
    const restored = await decryptAndValidateWorkspace(backup, password);
    expect(restored.chainData.transactions).toEqual(workspace.chainData.transactions);
  });

  it('unlocks a versionless v1 save without rewriting it, then checkpoints edits and exports v2', async () => {
    const current = createWorkspace('Legacy fixture', 'testnet4');
    const legacy = legacyWorkspace(current);
    const original = savedIndex(current, legacyEnvelope(legacy));
    const storage = storageFixture(original);
    const store = createBrowserWorkspaceStore({ storage });
    await store.unlock(store.getSnapshot().saved[0], password);
    expect(store.getUnlocked(current.id)!.data).toEqual(current);
    expect(storage.getItem()).toBe(original);
    store.pauseAutosave(current.id, true);
    store.update(current.id, (w) => ({
      ...w,
      description: 'Latest edit. '.repeat(500),
      view: { ...w.view, glow: false },
    }));
    const backup = await store.exportEncrypted(current.id);
    expect(JSON.parse(backup.contents)).toMatchObject({ version: 2, compression: 'gzip' });
    const imported = await decryptAndValidateWorkspace(new Blob([backup.contents]), password);
    expect(imported).toEqual(store.getUnlocked(current.id)!.data);
    expect(storage.getItem()).toBe(original);
    await store.lock(current.id);
    expect(JSON.parse(storage.getItem()!)[0].envelope).toMatchObject({
      version: 2,
      compression: 'gzip',
    });
    await store.unlock(store.getSnapshot().saved[0], password);
    expect(store.getUnlocked(current.id)!.data).toEqual(imported);
  });

  it('preserves originals when future envelope or schema versions are encountered', async () => {
    const workspace = createWorkspace('Future fixture', 'mainnet');
    const envelope = await encryptWorkspace({ ...workspace, version: 9 }, password);
    const raw = savedIndex(workspace, envelope);
    const storage = storageFixture(raw);
    const store = createBrowserWorkspaceStore({ storage });
    await expect(store.unlock(store.getSnapshot().saved[0], password)).rejects.toThrow(
      'Unsupported workspace schema',
    );
    await expect(
      decryptAndValidateWorkspace(new Blob([JSON.stringify(envelope)]), password),
    ).rejects.toThrow('Unsupported workspace schema');
    expect(store.getSnapshot().unlocked).toHaveLength(0);
    expect(storage.getItem()).toBe(raw);
    const futureRaw = savedIndex(workspace, { ...envelope, version: 9 });
    const futureStorage = storageFixture(futureRaw);
    const future = createBrowserWorkspaceStore({ storage: futureStorage });
    expect(future.getSnapshot().storageError).toContain('Unsupported encrypted workspace');
    future.open(createWorkspace('Other fixture', 'mainnet'), password);
    await expect(future.persist(future.getSnapshot().unlocked[0].data.id)).rejects.toThrow(
      'will not be overwritten',
    );
    expect(futureStorage.getItem()).toBe(futureRaw);
  });

  it('retains edits and the prior encrypted save through missing-codec and storage failures', async () => {
    const workspace = createWorkspace('Recovery fixture', 'mainnet');
    const storage = storageFixture();
    const store = createBrowserWorkspaceStore({ storage });
    store.open(workspace, password);
    await store.persist(workspace.id);
    const original = storage.getItem();
    store.update(workspace.id, (w) => ({ ...w, description: 'Unsaved note. '.repeat(500) }));
    const scope = store.getUnlocked(workspace.id)!.fetchScope;
    let fetchSignal: AbortSignal | undefined;
    const fetching = transactionScheduler.request(
      'mainnet',
      'public-pending-transaction',
      (signal) => {
        fetchSignal = signal;
        return new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
      },
      undefined,
      { scope },
    );
    const cancelledFetch = expect(fetching).rejects.toMatchObject({ name: 'AbortError' });

    vi.stubGlobal('CompressionStream', undefined);
    await expect(store.lock(workspace.id)).rejects.toThrow('gzip support');
    expect(storage.getItem()).toBe(original);
    expect(store.getUnlocked(workspace.id)!.data.description).toContain('Unsaved note');
    expect(store.getUnlocked(workspace.id)!.fetchScope).toBe(scope);
    expect(scope.closed).toBe(false);
    expect(fetchSignal?.aborted).toBe(false);
    vi.unstubAllGlobals();
    storage.fail(true);
    await expect(store.lock(workspace.id)).rejects.toThrow('storage failure');
    expect(storage.getItem()).toBe(original);
    expect(store.getUnlocked(workspace.id)!.savedRevision).not.toBe(
      store.getUnlocked(workspace.id)!.revision,
    );
    expect(store.getUnlocked(workspace.id)!.fetchScope).toBe(scope);
    expect(scope.closed).toBe(false);
    expect(fetchSignal?.aborted).toBe(false);
    storage.fail(false);
    await store.lock(workspace.id);
    await cancelledFetch;
    expect(scope.closed).toBe(true);
    expect(fetchSignal?.aborted).toBe(true);
    expect(store.getUnlocked(workspace.id)).toBeUndefined();
    await store.unlock(store.getSnapshot().saved[0], password);
    expect(store.getUnlocked(workspace.id)!.data.description).toContain('Unsaved note');
    expect(store.getUnlocked(workspace.id)!.fetchScope).not.toBe(scope);
    expect(store.getUnlocked(workspace.id)!.fetchScope.closed).toBe(false);
    const backup = await store.exportEncrypted(workspace.id);
    const decoded = await decryptAndValidateWorkspace(JSON.parse(backup.contents), password);
    expect(decoded).not.toHaveProperty('fetchScope');
  });

  it('does not open a cancelled unlock even if a decrypt dependency returns late', async () => {
    const workspace = createWorkspace('Cancelled fixture', 'mainnet');
    const raw = savedIndex(workspace, legacyEnvelope(workspace));
    let release!: () => void;
    let started!: () => void;
    const waiting = new Promise<void>((resolve) => {
      started = resolve;
    });
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const storage = storageFixture(raw);
    const store = createBrowserWorkspaceStore({
      storage,
      decrypt: async () => {
        started();
        await blocked;
        return workspace;
      },
    });
    const controller = new AbortController();
    const unlocking = store.unlock(store.getSnapshot().saved[0], password, controller.signal);
    const rejected = expect(unlocking).rejects.toMatchObject({ name: 'AbortError' });
    await waiting;
    controller.abort();
    release();
    await rejected;
    expect(store.getSnapshot().unlocked).toHaveLength(0);
    expect(storage.getItem()).toBe(raw);
  });

  it('runs the real worker handler for encrypted-file import and sanitized schema errors', async () => {
    const postMessage = vi.fn();
    const workerScope: {
      onmessage: null | ((event: MessageEvent) => Promise<void>);
      postMessage: typeof postMessage;
    } = { onmessage: null, postMessage };
    vi.stubGlobal('self', workerScope);
    await import('../Codec/workspaceCodec.worker');
    const handle = workerScope.onmessage!;
    const workspace = createWorkspace('Worker import fixture', 'mainnet');
    const envelope = legacyEnvelope(workspace);
    await handle({
      data: {
        type: 'decrypt-workspace',
        id: 'import',
        input: new Blob([JSON.stringify(envelope)]),
        password,
      },
    } as MessageEvent);
    expect(postMessage).toHaveBeenLastCalledWith({
      type: 'workspace-decrypted',
      id: 'import',
      workspace,
    });
    const bad = legacyEnvelope({ ...workspace, version: 'private invalid version' });
    await handle({
      data: { type: 'decrypt-workspace', id: 'future', input: bad, password },
    } as MessageEvent);
    expect(postMessage).toHaveBeenLastCalledWith({
      type: 'workspace-operation-failed',
      id: 'future',
      code: 'schema-version',
    });
    expect(JSON.stringify(postMessage.mock.calls)).not.toContain(password);
    expect(JSON.stringify(postMessage.mock.calls)).not.toContain('private invalid version');
    const invalidRecord = legacyEnvelope({
      ...workspace,
      chainData: {
        ...workspace.chainData,
        transactions: { 'private-fixture-key': true },
      },
    });
    for (const [id, input, code] of [
      ['invalid-record', invalidRecord, 'validation'],
      ['truncated', new Blob(['{"private-fixture-key":']), 'invalid-envelope'],
      [
        'oversized',
        new (class extends Blob {
          override get size() {
            return MAX_ENCRYPTED_FILE_BYTES + 1;
          }
        })(),
        'encrypted-file-limit',
      ],
    ]) {
      await handle({ data: { type: 'decrypt-workspace', id, input, password } } as MessageEvent);
      expect(postMessage).toHaveBeenLastCalledWith({
        type: 'workspace-operation-failed',
        id,
        code,
      });
    }
    expect(JSON.stringify(postMessage.mock.calls)).not.toContain('private-fixture-key');
  });
});
