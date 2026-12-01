import { ScanBudgetExceeded, type ScanBudget } from './connectionScan';
import type { ScanResult, ScanObservation, ScanRun } from './connectionScans';
import { scanFindingOutcome } from './connectionScanClassification';
import { scanResultGroupKey } from './results';
import { scanResultEvidenceIds } from './records';

import { createConnectionScanFetch, type ConnectionScanFetchOptions } from './connectionScanFetch';

type Options = Omit<ConnectionScanFetchOptions, 'signal'> & {
  run: ScanRun;
  result: ScanResult;
  signal: AbortSignal;
  isCurrent: () => boolean;
};

/** Recheck one endpoint; never resumes a frontier or silently replaces other findings. */
export async function retryConnectionScanResult(
  options: Options,
  factory = createConnectionScanFetch,
) {
  const deadline = Date.now() + options.run.settings.maxMilliseconds;
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), options.run.settings.maxMilliseconds);
  const signal = AbortSignal.any([options.signal, timeout.signal, options.scope.signal]);
  const examined = new Set<string>();
  let onAbort: (() => void) | undefined;
  const checkpoint = () => {
    if (Date.now() >= deadline || timeout.signal.aborted) throw new ScanBudgetExceeded('time');
    signal.throwIfAborted();
    if (!options.isCurrent()) throw new DOMException('Scan session closed.', 'AbortError');
  };
  const budget: ScanBudget = {
    get examined() {
      return examined.size;
    },
    get examinedTxids() {
      return [...examined];
    },
    checkpoint,
    examine(id) {
      checkpoint();
      if (examined.has(id)) return;
      if (examined.size >= options.run.settings.maxTransactions)
        throw new ScanBudgetExceeded('transactions');
      examined.add(id);
    },
  };
  try {
    if (options.result.kind === 'connection')
      throw new Error('Recheck individual evidence problems or endpoints.');
    checkpoint();
    const adapter = factory({
      ...options,
      signal,
      fanOut: options.run.settings.fanOut,
      refresh: true,
    });
    const direction = options.result.scanDirection ?? options.result.directions[0];
    if (!direction) throw new Error('Scan again to reload this older result.');
    checkpoint();
    // Let the recheck finish even if a transport ignores its signal.
    const interrupted = new Promise<never>((_resolve, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
    });
    const resolve = Promise.resolve().then(() => {
      checkpoint();
      return adapter.resolveNeighbors(options.result.endpoint, direction, budget);
    });
    const neighbors = await Promise.race([resolve, interrupted]);
    checkpoint();
    if (
      neighbors.stopReason &&
      [
        'backend-unavailable',
        'rate-limited',
        'offline',
        'time',
        'transactions',
        'cancelled',
      ].includes(neighbors.stopReason)
    ) {
      return { globalReason: neighbors.stopReason, observation: undefined, evidence: {} };
    }
    const observation = neighbors.observation;
    // Only existing path proof can survive this single-step retry. Neighbors are transient.
    const ids = scanResultEvidenceIds({ ...options.result, ...observation });
    const evidence = Object.fromEntries(
      [...ids].flatMap((id) => (adapter.evidence[id] ? [[id, adapter.evidence[id]]] : [])),
    );
    return { globalReason: undefined, observation, evidence };
  } catch (error) {
    if (timeout.signal.aborted) throw new ScanBudgetExceeded('time');
    throw error;
  } finally {
    clearTimeout(timer);
    if (onAbort) signal.removeEventListener('abort', onAbort);
  }
}

/** A successful recheck updates only alternative paths for that same finding. */
export function applyScanRecheck(
  run: ScanRun,
  result: ScanResult,
  observation?: ScanObservation,
): ScanRun {
  const key = scanResultGroupKey(result);
  return {
    ...run,
    results: run.results.flatMap((item) => {
      if (scanResultGroupKey(item) !== key) return [item];
      if (!observation) return [];
      const {
        finding: _finding,
        branchCount: _branchCount,
        checkedAt: _checkedAt,
        bestBlock: _bestBlock,
        includesMempool: _includesMempool,
        issueCode: _issueCode,
        reason: _reason,
        ...path
      } = item;
      const { kind, reason } = scanFindingOutcome(observation.finding);
      return [
        {
          ...path,
          ...observation,
          kind,
          reason,
          ...(observation.finding === 'lookup-failed'
            ? { issueCode: observation.issueCode ?? ('lookup-failed' as const) }
            : {}),
          scanDirection: item.scanDirection ?? item.directions[0],
        },
      ];
    }),
  };
}
