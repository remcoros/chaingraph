import type { WorkspaceCore } from '../../../workspaceCore';
import type { WorkspaceSelection } from '../../../Selection/useWorkspaceSelection';
import type { ChainDataAcquisition } from '../../../../../Core/Workspace/Session/chainDataAcquisition';
import type { WorkspaceOperation } from '../../../useWorkspaceOperation';
import {
  addressReference,
  outpointReference,
  transactionReference,
} from '../../../../../Core/Workspace/entityReferences';
import { ancestryNotice } from './ancestryNotice';
import { loadAncestors } from './ancestry';
import { traceSourceExists } from '../../../GraphState/traceSource';
import type { useAddressEvidence } from '../Address/useAddressEvidence';
import type { GraphLookupState } from './useGraphLookupState';
import { MAX_SCAN_TRANSACTIONS } from '../../../../../Core/ChainData/api';

interface Inputs {
  core: WorkspaceCore;
  selection: WorkspaceSelection;
  state: GraphLookupState;
  transactions: ChainDataAcquisition;
  operation: WorkspaceOperation;
  addressEvidence: ReturnType<typeof useAddressEvidence>;
  canLoadChainData: boolean;
  prefetchDepth: 0 | 1 | 2;
  reveal: (id: string) => void;
}

/** Resolves toolbar text into Graph entities, then optionally loads ancestor context. */
export function useGraphLookup({
  core,
  selection,
  state,
  transactions,
  operation,
  addressEvidence,
  canLoadChainData,
  prefetchDepth,
  reveal,
}: Inputs) {
  const { activeWorkspace, activeWorkspaceRef, workspaces, setOperation, setNotice } = core;
  const { getUnlocked } = workspaces;
  const { generation: selectionGeneration } = selection;
  const { transaction: getTransaction } = transactions.read;
  const { transactions: recordTransactions } = transactions.observe;
  const { run } = operation;

  /** True only after an admitted lookup completes; failures use the operation's feedback. */
  async function submit(text: string): Promise<boolean> {
    if (!activeWorkspace || !text.trim()) return false;
    text = text.trim();
    if (/^(bc1|tb1)/i.test(text)) text = text.toLowerCase();
    const submittedGeneration = selectionGeneration.current;
    let completed = false;
    await run(async (signal) => {
      if (
        activeWorkspaceRef.current?.id !== activeWorkspace.id ||
        selectionGeneration.current !== submittedGeneration
      )
        return;
      const existing = state.resolveLoaded(text);
      if (!canLoadChainData && !existing)
        throw new Error(
          'Cannot add this reference: it is not loaded in this workspace and live lookup is unavailable.',
        );
      if (existing && !existing.startsWith('addr:')) {
        const [kind, id, index] = existing.split(':');
        const hasOutput = activeWorkspace.chainData.transactions[id]?.vout.some(
          (output) => output.n === Number(index),
        );
        if (!canLoadChainData || kind !== 'out' || hasOutput) {
          recordTransactions(activeWorkspace.id, [], { promotionIds: [id] });
          reveal(existing);
          if (!canLoadChainData || !prefetchDepth) {
            completed = true;
            return;
          }
        }
      }
      if (!/^[0-9a-f]{64}(:\d+)?$/i.test(text)) {
        reveal(addressReference(text));
        if (canLoadChainData) addressEvidence.startAddressHistoryLoad(text);
        completed = true;
        return;
      }
      const generation = selectionGeneration.current;
      const [id, index] = text.split(':');
      setOperation('Loading transaction…');
      const cached = activeWorkspace.chainData.transactions[id.toLowerCase()];
      const transaction = cached ?? (await getTransaction(id, signal));
      if (index !== undefined && !transaction.vout.some((output) => output.n === Number(index)))
        throw new Error('This output index does not exist in the transaction.');
      signal.throwIfAborted();
      if (
        selectionGeneration.current !== generation ||
        activeWorkspaceRef.current?.id !== activeWorkspace.id
      )
        return;
      recordTransactions(activeWorkspace.id, cached ? [] : [transaction], {
        promotionIds: [transaction.txid],
      });
      const requestedId =
        index === undefined
          ? transactionReference(transaction.txid)
          : outpointReference(transaction.txid, Number(index));
      reveal(requestedId);
      if (prefetchDepth) {
        const before = getUnlocked(activeWorkspace.id)!.data;
        const result = await loadAncestors(
          [transaction],
          before.chainData.transactions,
          prefetchDepth,
          {
            fetch: (transactionId, lookupSignal) =>
              getTransaction(transactionId, lookupSignal, 'background'),
            signal,
            onProgress: setOperation,
            maxDownloads: MAX_SCAN_TRANSACTIONS - (cached ? 0 : 1),
          },
        );
        signal.throwIfAborted();
        if (
          recordTransactions(activeWorkspace.id, result.transactions, {
            promotionIds: result.resolvedTransactionIds,
            contextIds: result.transactions.map((item) => item.txid),
            accept: (current) =>
              traceSourceExists(current.chainData, transactionReference(transaction.txid)),
          })
        )
          setNotice(ancestryNotice(result));
      }
      completed = true;
    });
    return completed;
  }

  return { submit };
}
