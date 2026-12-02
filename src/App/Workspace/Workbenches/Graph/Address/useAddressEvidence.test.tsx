// @vitest-environment jsdom
import { useLayoutEffect, useRef } from 'react';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { RECEIVE_ADDRESS } from '../../../../../../tests/fixtures/bitcoin';
import { createWorkspace } from '../../../../../Core/Workspace/createWorkspace';
import { createChainDataAcquisition } from '../../../../../Core/Workspace/Session/chainDataAcquisition';
import { WorkspaceStore } from '../../../../../Core/Workspace/Session/WorkspaceStore';
import { useWorkspaceSelection } from '../../../Selection/useWorkspaceSelection';
import { useWorkspaceOperation } from '../../../useWorkspaceOperation';
import { useWorkspaces } from '../../../useWorkspaces';
import { useAddressEvidence } from './useAddressEvidence';
import { useAddressNavigation } from './useAddressNavigation';
import type { HistoryEntry } from '../../../../../Core/ChainData/api';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const addressNode = {
  id: `addr:${RECEIVE_ADDRESS}`,
  kind: 'address' as const,
  label: RECEIVE_ADDRESS,
  address: RECEIVE_ADDRESS,
};

function fixture({
  transportRespectsAbort = true,
  history,
}: {
  transportRespectsAbort?: boolean;
  history?: HistoryEntry[];
} = {}) {
  const requests = new Map<string, (payload: unknown, status?: number) => void>();
  vi.stubGlobal(
    'fetch',
    vi.fn((_url: RequestInfo | URL, options?: RequestInit) => {
      const { method, params } = JSON.parse(String(options?.body)) as {
        method: string;
        params: string[];
      };
      return new Promise<Response>((resolve, reject) => {
        const signal = options?.signal;
        const abort = () => reject(signal?.reason);
        if (signal?.aborted) {
          abort();
          return;
        }
        if (transportRespectsAbort) signal?.addEventListener('abort', abort, { once: true });
        requests.set(method === 'getrawtransaction' ? params[0] : method, (payload, status) => {
          signal?.removeEventListener('abort', abort);
          resolve(new Response(JSON.stringify(payload), { status }));
        });
      });
    }),
  );
  const workspace = createWorkspace('Public address history fixture', 'mainnet');
  if (history)
    workspace.chainData.addressHistories = {
      [RECEIVE_ADDRESS]: { history, truncated: false, scannedAt: workspace.createdAt },
    };
  const store = new WorkspaceStore({
    initialError: '',
    list: () => [],
    assertCurrent: () => {},
    save: vi.fn(async () => []),
    load: vi.fn(),
    remove: vi.fn(),
    readFile: vi.fn(),
    exportFile: vi.fn(),
  });
  store.open(workspace, 'public fixture password');
  const session = store.getUnlocked(workspace.id)!;
  const transactions = createChainDataAcquisition({
    activeWorkspace: workspace,
    getUnlocked: store.getUnlocked,
    fetchScope: session.fetchScope,
  });
  const setNotice = vi.fn();
  const setError = vi.fn();
  const setOperation = vi.fn();
  const setFocusRequest = vi.fn();
  const selectionCallbacks = { setGraphFilters: vi.fn(), revealSelected: vi.fn() };
  const view = renderHook(() => {
    const workspaces = useWorkspaces(store);
    const activeWorkspace = workspaces.active?.data;
    const activeWorkspaceRef = useRef(activeWorkspace);
    useLayoutEffect(() => {
      activeWorkspaceRef.current = activeWorkspace;
    });
    const core = {
      activeWorkspace,
      activeWorkspaceRef,
      workspaceId: activeWorkspace?.id,
      workspaces,
      edit: session.edit,
      setNotice,
      setError,
      setOperation,
    };
    const selection = useWorkspaceSelection({
      workspaceId: core.workspaceId,
      currentRef: activeWorkspaceRef,
      sessions: workspaces,
      ...selectionCallbacks,
    });
    const operation = useWorkspaceOperation(core);
    const selected = activeWorkspace ? addressNode : undefined;
    const evidence = useAddressEvidence({
      core,
      selection,
      transactions,
      operation,
      selected,
      canLoadChainData: true,
    });
    const navigation = useAddressNavigation({
      core,
      selection,
      transactions,
      operation,
      evidence,
      selected,
      setGraphFilters: selectionCallbacks.setGraphFilters,
      setFocusRequest,
      canLoadChainData: true,
      revealLookup: selectionCallbacks.revealSelected,
    });
    return { ...evidence, navigation };
  });
  const current = () => store.getUnlocked(workspace.id)!.data.chainData;
  return { ...view, requests, current, store, setNotice };
}

function transactionReply(txid: string) {
  return {
    result: {
      txid,
      vin: [{ coinbase: '00' }],
      vout: [{ n: 0, value: 1, scriptPubKey: { hex: '51' } }],
      confirmations: 0,
    },
  };
}

it('retains the completed Graph history detail and balance when a sibling detail fails', async () => {
  const { requests, current, result } = fixture();
  const completed = 'c'.repeat(64);
  const failed = 'd'.repeat(64);
  const pending = 'e'.repeat(64);
  const history = [completed, failed, pending].map((tx_hash) => ({ tx_hash, height: 0 }));
  await act(async () => {
    requests.get('blockchain.scripthash.get_history')!({ result: history });
  });
  await waitFor(() => expect(requests.has(pending)).toBe(true));
  await act(async () => requests.get(completed)!(transactionReply(completed)));
  await waitFor(() => expect(result.current.addressHistoryLoad?.done).toBe(1));
  await act(async () => {
    requests.get(failed)!({ error: 'Synthetic rate limit' }, 429);
    requests.get('blockchain.scripthash.get_balance')!({
      result: { confirmed: 10, unconfirmed: 0 },
    });
  });
  await waitFor(() => expect(result.current.addressHistoryLoad?.error).toBeDefined());
  await act(async () => requests.get(pending)!(transactionReply(pending)));
  await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 20)));
  expect(current().addressHistories?.[RECEIVE_ADDRESS].history).toEqual(history);
  expect(current().addressBalances?.[RECEIVE_ADDRESS].confirmedSats).toBe(10);
  expect(Object.keys(current().transactions)).toEqual([completed]);
  expect(result.current.addressHistoryLoad?.phase).toBe('history');
});

it('keeps observed history when leaving a Graph workspace with pending detail and balance', async () => {
  const { requests, current, result, store, setNotice } = fixture();
  const txid = 'f'.repeat(64);
  await act(async () => {
    requests.get('blockchain.scripthash.get_history')!({ result: [{ tx_hash: txid, height: 0 }] });
  });
  await waitFor(() => expect(requests.has(txid)).toBe(true));
  await act(async () => store.setActiveId(undefined));
  expect(current().addressHistories?.[RECEIVE_ADDRESS].history).toEqual([
    { tx_hash: txid, height: 0 },
  ]);
  expect(current().transactions).toEqual({});
  expect(current().addressBalances).toBeUndefined();
  expect(result.current.backgroundAddressHistoryLoad).toBeUndefined();
  expect(setNotice).not.toHaveBeenCalled();
});

it('keeps a replacement address load active when the cancelled request settles late', async () => {
  const { requests, result, store } = fixture({ transportRespectsAbort: false });
  const historyRequest = 'blockchain.scripthash.get_history';
  const balanceRequest = 'blockchain.scripthash.get_balance';
  const originalHistory = requests.get(historyRequest)!;
  const originalBalance = requests.get(balanceRequest)!;
  const workspaceId = store.getSnapshot().activeId!;
  await act(async () => store.setActiveId(undefined));
  await act(async () => store.setActiveId(workspaceId));
  const replacementHistory = requests.get(historyRequest)!;
  expect(replacementHistory).not.toBe(originalHistory);
  await act(async () => {
    originalHistory({ result: [] });
    originalBalance({ result: { confirmed: 5, unconfirmed: 0 } });
  });
  expect(result.current.backgroundAddressHistoryLoad?.address).toBe(RECEIVE_ADDRESS);
  await act(async () => result.current.startAddressHistoryLoad(RECEIVE_ADDRESS, true));
  expect(requests.get(historyRequest)).toBe(replacementHistory);
  await act(async () => {
    replacementHistory({ result: [] });
    requests.get(balanceRequest)!({ result: { confirmed: 10, unconfirmed: 0 } });
  });
  expect(
    store.getUnlocked(workspaceId)?.data.chainData.addressBalances?.[RECEIVE_ADDRESS],
  ).toMatchObject({
    confirmedSats: 10,
  });
});

it.each([true, false])(
  'reveals only transactions with loaded details from the recent address entries (success: %s)',
  async (oneSucceeds) => {
    const first = 'c'.repeat(64);
    const second = 'd'.repeat(64);
    const history = [
      { tx_hash: first, height: 100 },
      { tx_hash: second, height: 99 },
    ];
    const { requests, result, store, setNotice } = fixture({ history });
    await act(async () => result.current.navigation.showLastAddressTransactions());
    await waitFor(() => expect(requests.has(second)).toBe(true));
    await act(async () => {
      if (oneSucceeds) requests.get(first)!(transactionReply(first));
      else requests.get(first)!({ error: 'Synthetic rate limit' }, 429);
      requests.get(second)!({ error: 'Synthetic rate limit' }, 429);
    });
    const data = store.getUnlocked(store.getSnapshot().activeId!)?.data;
    expect(data?.view.graphNodeIds).toEqual(oneSucceeds ? [`tx:${first}`] : []);
    expect(
      result.current.addressHistory?.entries.find((entry) => entry.txid === second)?.onGraph,
    ).toBe(false);
    expect(setNotice).toHaveBeenCalledWith(
      expect.stringContaining(oneSucceeds ? '1 of 2' : '2 of 2'),
    );
  },
);
