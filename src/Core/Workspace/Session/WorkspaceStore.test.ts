import { describe, expect, it, vi } from 'vitest';
import { WorkspaceStore } from './WorkspaceStore';
import { createWorkspace } from '../createWorkspace';
import {
  applyLabelImport,
  defaultLabelImportOptions,
  inspectLabels,
  planLabelImport,
  type LabelProfile,
} from '../Annotations/labels';
import { PUBLIC_ZPUB } from '../../../../tests/fixtures/bitcoin';

describe('captured workspace operations', () => {
  it.each<LabelProfile>(['generic', 'btcpay'])(
    'applies a reviewed %s exchange as one reversible session edit',
    async (profile) => {
      const persistence = {
        initialError: '',
        list: () => [],
        assertCurrent: () => {},
        save: vi.fn(async () => []),
        load: vi.fn(),
        remove: vi.fn(),
        readFile: vi.fn(),
        exportFile: vi.fn(),
      };
      const workspace = createWorkspace('Public exchange fixture', 'mainnet');
      workspace.wallets.definitions.push({
        id: crypto.randomUUID(),
        name: 'Original wallet name',
        key: PUBLIC_ZPUB,
        scriptType: 'p2wpkh',
        color: '#aabbcc',
        addresses: [],
      });
      const content = [
        { type: 'tx', ref: 'a'.repeat(64), label: 'First imported value' },
        { type: 'tx', ref: 'b'.repeat(64), label: 'Second imported value' },
        { type: 'xpub', ref: PUBLIC_ZPUB, label: 'Imported wallet name' },
      ]
        .map((row) => JSON.stringify(row))
        .join('\n');
      const store = new WorkspaceStore(persistence);
      store.open(workspace, 'public test password');
      const plan = planLabelImport(workspace, inspectLabels(content, 'mainnet'), {
        ...defaultLabelImportOptions('mainnet'),
        profile,
        renameWallets: true,
      });
      expect(plan.changes.length).toBeGreaterThan(1);
      store.getUnlocked(workspace.id)!.edit((current) => applyLabelImport(current, plan));
      const imported = store.getUnlocked(workspace.id)!;
      expect(imported.undoRevision).toBe(1);
      expect(imported.data.annotations).toEqual(plan.next.annotations);
      expect(imported.data.wallets.definitions).toEqual(plan.next.wallets.definitions);
      imported.undo();
      expect(store.getUnlocked(workspace.id)!.data).toEqual(workspace);
      store.getUnlocked(workspace.id)!.redo();
      expect(store.getUnlocked(workspace.id)!.data).toEqual(plan.next);
      await store.getUnlocked(workspace.id)!.lock();
    },
  );
  it('cannot edit, undo, save, pause or close a later reopening of the same workspace', async () => {
    const persistence = {
      initialError: '',
      list: () => [],
      assertCurrent: () => {},
      save: vi.fn(async () => []),
      load: vi.fn(),
      remove: vi.fn(),
      readFile: vi.fn(),
      exportFile: vi.fn(),
    };
    const store = new WorkspaceStore(persistence);
    const workspace = createWorkspace('Public lifetime fixture', 'mainnet');
    store.open(workspace, 'public test password');
    const previous = store.getUnlocked(workspace.id)!;
    await previous.lock();
    store.open(workspace, 'public test password');
    const current = store.getUnlocked(workspace.id)!;
    current.edit((data) => ({ ...data, name: 'Current user edit' }));
    const update = vi.fn((data) => ({ ...data, name: 'Stale edit' }));
    previous.edit(update);
    previous.undo();
    expect(store.getUnlocked(workspace.id)!.data.name).toBe('Current user edit');
    current.undo();
    previous.redo();
    expect(store.getUnlocked(workspace.id)!.data.name).toBe(workspace.name);
    current.redo();
    previous.pauseAutosave(true);
    await previous.persist();
    await previous.lock();
    expect(update).not.toHaveBeenCalled();
    expect(store.getUnlocked(workspace.id)).toMatchObject({
      data: { name: 'Current user edit' },
      autosavePaused: false,
      locking: false,
    });
    expect(current.fetchScope.closed).toBe(false);
    expect(persistence.save).toHaveBeenCalledOnce();
    current.undo();
    expect(store.getUnlocked(workspace.id)!.data.name).toBe(workspace.name);
  });

  it('discards an unlock result if its signal aborts before the session is installed', async () => {
    const workspace = createWorkspace('Public unlock fixture', 'mainnet');
    const entry = { id: workspace.id, publicName: workspace.name, savedAt: workspace.createdAt };
    let finish!: (data: typeof workspace) => void;
    const load = vi.fn(
      () =>
        new Promise<typeof workspace>((resolve) => {
          finish = resolve;
        }),
    );
    const store = new WorkspaceStore({
      initialError: '',
      list: () => [entry],
      assertCurrent: () => {},
      save: vi.fn(),
      load,
      remove: vi.fn(),
      readFile: vi.fn(),
      exportFile: vi.fn(),
    });
    const controller = new AbortController();
    const unlocking = store.unlock(entry, 'public test password', controller.signal);
    await vi.waitFor(() => expect(load).toHaveBeenCalledOnce());
    finish(workspace);
    controller.abort();
    await expect(unlocking).rejects.toMatchObject({ name: 'AbortError' });
    expect(store.getSnapshot().activeId).toBeUndefined();
    expect(store.getUnlocked(workspace.id)).toBeUndefined();
  });

  it('shares the active lock with a subscriber and ignores a new gesture pause during lock', async () => {
    const save = vi.fn(async () => []);
    const store = new WorkspaceStore({
      initialError: '',
      list: () => [],
      assertCurrent: () => {},
      save,
      load: vi.fn(),
      remove: vi.fn(),
      readFile: vi.fn(),
      exportFile: vi.fn(),
    });
    const workspace = createWorkspace('Public lock ownership fixture', 'mainnet');
    store.open(workspace, 'public test password');
    let joined: Promise<void> | undefined;
    let notified = false;
    store.subscribe(() => {
      const session = store.getUnlocked(workspace.id);
      if (!session?.locking || notified) return;
      notified = true;
      joined = session.lock();
      session.pauseAutosave(true);
    });
    const locking = store.getUnlocked(workspace.id)!.lock();
    expect(joined).toBe(locking);
    expect(store.getUnlocked(workspace.id)!.autosavePaused).toBe(false);
    await locking;
    expect(save).toHaveBeenCalledOnce();
    expect(store.getUnlocked(workspace.id)).toBeUndefined();
  });
});
