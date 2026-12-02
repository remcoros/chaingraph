// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook, act, cleanup } from '@testing-library/react';
import { useWorkspaceOperation } from './useWorkspaceOperation';
import { createWorkspace } from '../../Core/Workspace/createWorkspace';
import type { WorkspaceCore } from './workspaceCore';

afterEach(cleanup);

/** The parts of the core that running an operation touches. */
function core(workspace = createWorkspace('Fetch fixture', 'mainnet')) {
  const calls = { operation: [] as string[], error: [] as string[], notice: [] as string[] };
  const ref = { current: workspace };
  const session = { fetchScope: {} };
  const getUnlocked = vi.fn(() => session);
  return {
    calls,
    ref,
    getUnlocked,
    core: {
      activeWorkspace: workspace,
      activeWorkspaceRef: ref,
      workspaces: { getUnlocked },
      setOperation: (value: string) => calls.operation.push(value),
      setError: (value: string) => calls.error.push(value),
      setNotice: (value: string) => calls.notice.push(value),
    } as unknown as WorkspaceCore,
  };
}

function setup() {
  const fixture = core();
  const view = renderHook(() => useWorkspaceOperation(fixture.core));
  return { view, ...fixture };
}

describe('useWorkspaceOperation', () => {
  it('reports an operation while it runs and clears it after', async () => {
    const { view, calls } = setup();
    await act(() => view.result.current.run(async () => {}));
    expect(calls.operation).toEqual(['Working…', '']);
    expect(view.result.current.isActive()).toBe(false);
  });

  it('refuses a second operation while one is running', async () => {
    const { view } = setup();
    const second = vi.fn();
    let release = () => {};
    const first = view.result.current.run(async () => {
      await new Promise<void>((resolve) => (release = resolve));
    });
    await act(() => view.result.current.run(second));
    expect(second).not.toHaveBeenCalled();
    release();
    await act(() => first);
    expect(view.result.current.isActive()).toBe(false);
  });

  it.each(['cancel', 'switch', 'reopen'])(
    'drops a foreground request still waiting for a background operation after %s',
    async (change) => {
      const { view, ref, getUnlocked } = setup();
      let complete!: () => void;
      const background = view.result.current.run(
        async () => {
          await new Promise<void>((resolve) => {
            complete = resolve;
          });
        },
        { background: true },
      );
      const task = vi.fn(async () => {});
      const waiting = view.result.current.run(task);
      expect(task).not.toHaveBeenCalled();
      if (change === 'cancel') view.result.current.cancel();
      if (change === 'switch') ref.current = createWorkspace('Later workspace', 'mainnet');
      if (change === 'reopen') getUnlocked.mockReturnValue({ fetchScope: {} });
      complete();
      await act(() => Promise.all([background, waiting]));
      expect(task).not.toHaveBeenCalled();
      await act(() => view.result.current.run(task));
      expect(task).toHaveBeenCalledOnce();
    },
  );

  it('reports why an operation failed', async () => {
    const { view, calls } = setup();
    await act(() =>
      view.result.current.run(async () => {
        throw new Error('Upstream unavailable.');
      }),
    );
    expect(calls.error).toContain('Upstream unavailable.');
  });

  it('says cancelled work kept what it had already gathered', async () => {
    const { view, calls } = setup();
    await act(() =>
      view.result.current.run(async (signal) => {
        view.result.current.cancel(signal);
        signal.throwIfAborted();
      }),
    );
    expect(calls.notice.join(' ')).toMatch(/cancelled/i);
    expect(calls.error).toEqual(['']);
  });
});
