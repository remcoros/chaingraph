import { useCallback, useMemo, useRef } from 'react';
import type { WorkspaceCore } from './workspaceCore';

/** One user-visible, cancellable workspace operation at a time. */
export interface WorkspaceOperation {
  run: (
    task: (signal: AbortSignal) => Promise<void>,
    options?: { background?: boolean },
  ) => Promise<void>;
  /** Cancel current work and waiting requests, or only the active operation owning a supplied signal. */
  cancel: (expectedSignal?: AbortSignal) => void;
  isActive: () => boolean;
}

export function useWorkspaceOperation(core: WorkspaceCore): WorkspaceOperation {
  const controllerRef = useRef<AbortController | undefined>(undefined);
  const running = useRef<{ background: boolean; done: Promise<void> } | undefined>(undefined);
  const cancellation = useRef(0);
  const { activeWorkspaceRef, workspaces, setError, setNotice, setOperation } = core;
  const { getUnlocked } = workspaces;
  const cancel = useCallback((expectedSignal?: AbortSignal) => {
    if (!expectedSignal) cancellation.current += 1;
    const controller = controllerRef.current;
    if (controller && (!expectedSignal || controller.signal === expectedSignal)) controller.abort();
  }, []);
  const run = useCallback(
    async (task: (signal: AbortSignal) => Promise<void>, options?: { background?: boolean }) => {
      const workspaceId = activeWorkspaceRef.current?.id;
      const scope = workspaceId ? getUnlocked(workspaceId)?.fetchScope : undefined;
      const request = cancellation.current;
      const stillCurrent = () =>
        activeWorkspaceRef.current?.id === workspaceId &&
        (!workspaceId || getUnlocked(workspaceId)?.fetchScope === scope);
      if (controllerRef.current && running.current?.background && !options?.background) {
        controllerRef.current.abort();
        await running.current.done;
      }
      if (controllerRef.current || cancellation.current !== request || !stillCurrent()) return;
      const controller = new AbortController();
      controllerRef.current = controller;
      let resolveDone!: () => void;
      running.current = {
        background: !!options?.background,
        done: new Promise<void>((resolve) => {
          resolveDone = resolve;
        }),
      };
      if (!options?.background) {
        setOperation('Working…');
        setError('');
        setNotice('');
      }
      try {
        await task(controller.signal);
      } catch (cause) {
        if (stillCurrent() && controllerRef.current === controller && !options?.background) {
          if (!controller.signal.aborted)
            setError(cause instanceof Error ? cause.message : 'Operation failed.');
          else setNotice('Operation cancelled. Completed data from earlier actions is preserved.');
        }
      }
      if (controllerRef.current === controller) {
        controllerRef.current = undefined;
        running.current = undefined;
        if (!options?.background) setOperation('');
      }
      resolveDone();
    },
    [activeWorkspaceRef, getUnlocked, setError, setNotice, setOperation],
  );
  const isActive = useCallback(() => controllerRef.current !== undefined, []);
  return useMemo(() => ({ run, cancel, isActive }), [run, cancel, isActive]);
}
