import { spendingNotice } from './spendingNotice';
import { addGraphNodes } from '../../../GraphState/graphMembership';
import { useEffect, useRef, type Dispatch, type SetStateAction } from 'react';
import type { GraphData } from '../../../GraphState/types';
import type { GraphFilters } from '../../../../../Core/Workspace/view';
import {
  outpointReference,
  transactionReference,
} from '../../../../../Core/Workspace/entityReferences';
import type { WorkspaceCore } from '../../../workspaceCore';
import type { WorkspaceSelection } from '../../../Selection/useWorkspaceSelection';
import { setNodesHidden } from '../../../GraphState/visibility';
import { buildGraph } from '../../../GraphState/graphEvidence';
import { setFlowPanelTransaction } from '../../../GraphState/panelState';

import { ancestryNotice } from './ancestryNotice';
import { loadAncestors } from './ancestry';
import { traceSourceExists } from '../../../GraphState/traceSource';

import type { ChainDataAcquisition } from '../../../../../Core/Workspace/Session/chainDataAcquisition';
import type { WorkspaceOperation } from '../../../useWorkspaceOperation';

interface Inputs {
  core: WorkspaceCore;
  selection: WorkspaceSelection;
  transactions: ChainDataAcquisition;
  operation: WorkspaceOperation;
  setGraphFilters: Dispatch<SetStateAction<GraphFilters>>;
  setFocusRequest: Dispatch<
    SetStateAction<{ id: string; token: number; preserveZoom?: boolean } | undefined>
  >;
  recoveryGraph: GraphData;
  canTraceAncestry: boolean;
}

/** Following funding and spending outward from what is already loaded. */
export function useGraphExpansion({
  core,
  selection,
  transactions,
  operation,
  setGraphFilters,
  setFocusRequest,
  recoveryGraph,
  canTraceAncestry,
}: Inputs) {
  const { activeWorkspace, activeWorkspaceRef, workspaces, setOperation, setNotice } = core;
  const { getUnlocked } = workspaces;
  const {
    generation: selectionGeneration,
    preserveCamera: preserveSelectionCamera,
    select,
    selectedId,
  } = selection;
  const { transaction: getTransaction } = transactions.read;
  const { transactions: recordTransactions } = transactions.observe;
  const { run } = operation;
  // A search position belongs to one workspace, so leaving it discards the
  // offsets rather than resuming a later workspace mid-search.
  const spendingOffsets = useRef(
    new Map<string, { offset: number; unavailableTxids?: string[] }>(),
  );
  useEffect(() => {
    const offsets = spendingOffsets.current;
    return () => offsets.clear();
  }, [activeWorkspace?.id]);
  async function expand(
    direction: 'funding' | 'spending',
    nodeId = selectedId,
    options?: { preserveCamera?: boolean },
  ) {
    if (!activeWorkspace) return;
    const snapshot = getUnlocked(activeWorkspace.id)?.data;
    if (!snapshot) return;
    // A flow arrow selects and traces in one event. Read newly exposed input
    // placeholders from the session instead of waiting for the next render.
    const node =
      recoveryGraph.nodes.find((n) => n.id === nodeId) ??
      buildGraph(snapshot).nodes.find((n) => n.id === nodeId);
    if (!node?.txid || node.kind === 'address') return;
    const generation = selectionGeneration.current;
    if (!canTraceAncestry && !snapshot.chainData.transactions[node.txid]) {
      setNotice('This transaction is not saved. Connect to a matching Bitcoin backend to load it.');
      return;
    }
    if (options?.preserveCamera) {
      preserveSelectionCamera(selectedId);
      setFocusRequest(undefined);
    }
    await run(async (signal) => {
      setOperation(
        direction === 'funding'
          ? 'Loading previous transactions…'
          : 'Checking outputs for spending transactions…',
      );
      const loaded = snapshot.chainData.transactions[node.txid!];
      const traceSourceId = loaded ? transactionReference(node.txid!) : node.id;
      const transaction = loaded ?? (await getTransaction(node.txid!, signal));
      signal.throwIfAborted();
      if (
        selectionGeneration.current !== generation ||
        activeWorkspaceRef.current?.id !== activeWorkspace.id
      )
        return;
      if (!traceSourceExists(getUnlocked(activeWorkspace.id)!.data.chainData, traceSourceId))
        return;
      if (direction === 'funding') {
        if (node.kind === 'output') {
          recordTransactions(activeWorkspace.id, loaded ? [] : [transaction], {
            promotionIds: [transaction.txid],
          });
          const id = transactionReference(transaction.txid);
          workspaces.active?.edit(
            (current) => ({
              ...setNodesHidden(current, [id], false),
              view: {
                ...current.view,
                hiddenNodeIds: current.view.hiddenNodeIds?.filter((hidden) => hidden !== id),
                panels: {
                  ...current.view.panels,
                  flow: setFlowPanelTransaction(current.view.panels?.flow, transaction.txid),
                },
              },
            }),
            false,
          );
          select(id, options);
          setGraphFilters({});
          if (!options?.preserveCamera) setFocusRequest({ id, token: Date.now() });
        } else if (!loaded) {
          signal.throwIfAborted();
          recordTransactions(activeWorkspace.id, [transaction]);
        } else {
          const before = getUnlocked(activeWorkspace.id)!.data;
          const result = await loadAncestors([transaction], before.chainData.transactions, 1, {
            signal,
            loadedOnly: !canTraceAncestry,
            fetch: (id, signal) => getTransaction(id, signal, 'background'),
            onProgress: setOperation,
          });
          signal.throwIfAborted();
          if (
            selectionGeneration.current !== generation ||
            activeWorkspaceRef.current?.id !== activeWorkspace.id
          )
            return;
          if (
            recordTransactions(activeWorkspace.id, result.transactions, {
              promotionIds: result.resolvedTransactionIds,
              contextIds: result.transactions.map((tx) => tx.txid),
              accept: (current) => traceSourceExists(current.chainData, traceSourceId),
            })
          ) {
            const parents = new Set(result.resolvedTransactionIds);
            workspaces.active?.edit((current) =>
              addGraphNodes(current, [
                ...result.resolvedTransactionIds.map(transactionReference),
                ...transaction.vin.flatMap((input) =>
                  input.txid && input.vout !== undefined && parents.has(input.txid)
                    ? [outpointReference(input.txid, input.vout)]
                    : [],
                ),
              ]),
            );
            setNotice(
              !canTraceAncestry && result.incomplete
                ? 'Saved funding transactions shown. Other input transactions are not saved; connect to a matching Bitcoin backend to load them.'
                : ancestryNotice(result),
            );
          }
        }
      } else {
        const outputIndex = node.kind === 'output' ? node.vout : undefined;
        const searchKey = `${transaction.txid}:${outputIndex ?? 'all'}`;
        const result = await transactions.read.spending(
          transaction,
          outputIndex,
          signal,
          spendingOffsets.current.get(searchKey)?.offset ?? 0,
          spendingOffsets.current.get(searchKey)?.unavailableTxids,
        );
        signal.throwIfAborted();
        if (
          selectionGeneration.current !== generation ||
          activeWorkspaceRef.current?.id !== activeWorkspace.id
        )
          return;
        if (
          !recordTransactions(
            activeWorkspace.id,
            [...(!loaded ? [transaction] : []), ...result.transactions],
            {
              promotionIds: result.transactions.map((tx) => tx.txid),
              accept: (current) => traceSourceExists(current.chainData, traceSourceId),
            },
          )
        )
          return;
        const spendingNodeIds = result.transactions.map((item) => transactionReference(item.txid));
        const nextOffset = 'nextOffset' in result ? result.nextOffset : undefined;
        const openSpender =
          node.kind === 'output' && result.transactions.length === 1 && nextOffset === undefined;
        const connectingOutputs = result.transactions.flatMap((item) =>
          item.vin.flatMap((input) =>
            input.txid === transaction.txid &&
            input.vout !== undefined &&
            (outputIndex === undefined || input.vout === outputIndex)
              ? [outpointReference(input.txid, input.vout)]
              : [],
          ),
        );
        workspaces.active?.edit((current) => {
          const admitted = addGraphNodes(current, [...spendingNodeIds, ...connectingOutputs]);
          return openSpender
            ? {
                ...admitted,
                view: {
                  ...admitted.view,
                  panels: {
                    ...admitted.view.panels,
                    flow: setFlowPanelTransaction(
                      admitted.view.panels?.flow,
                      result.transactions[0].txid,
                    ),
                  },
                },
              }
            : admitted;
        });
        if (nextOffset !== undefined && 'nextOffset' in result)
          spendingOffsets.current.set(searchKey, {
            offset: nextOffset,
            unavailableTxids: result.unavailableTxids,
          });
        else spendingOffsets.current.delete(searchKey);

        if (
          selectionGeneration.current !== generation ||
          activeWorkspaceRef.current?.id !== activeWorkspace.id
        )
          return;
        if (!result.transactions.length && outputIndex !== undefined)
          setOperation('Checking current UTXO status…');
        const notice = await spendingNotice(
          result,
          transaction,
          activeWorkspace.network,
          outputIndex,
          signal,
        );
        signal.throwIfAborted();
        const active = getUnlocked(activeWorkspace.id)?.data;
        if (
          !active ||
          selectionGeneration.current !== generation ||
          activeWorkspaceRef.current?.id !== activeWorkspace.id ||
          !traceSourceExists(active.chainData, traceSourceId)
        )
          return;
        if (notice) setNotice(notice);
        if (openSpender) select(transactionReference(result.transactions[0].txid), options);
      }
      // Tracing extends the investigation without taking over its camera.
      // Initial framing, explicit Fit and Lock to selection own camera changes.
    });
  }
  return { expand };
}
