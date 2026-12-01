import type { FetchPriority, TransactionFetchScope } from '../../ChainData/transactionScheduler';
import {
  clearContextProvenance,
  markContextTransactions,
  promoteInputContext,
} from '../transactionContext';
import { mergeTransactionObservations, type Transaction } from '../../ChainData';

import {
  fetchTransaction,
  fetchAddressBalance,
  fetchAddressUtxos,
  fetchHistory,
  loadAddress,
  loadSpending,
  type ScanProgress,
} from '../../ChainData/api';
import { addressToScriptHash } from '../../Bitcoin/scripts';
import {
  addressHistorySchema,
  addressBalanceSchema,
  addressUtxoObservationSchema,
  type AddressHistoryObservation,
} from '../../ChainData/observations';
import type { Workspace } from '../workspace';
import type { Network } from '../../Bitcoin/network';
import { scanWallet } from '../Wallets/scanning';
import { applyWalletScan } from '../Wallets/walletActivity';
import type { Wallet } from '../Wallets/wallets';
import { fetchWalletUtxos, type WalletUtxoBatch } from '../Wallets/WalletUtxos/fetchWalletUtxos';
import {
  analysisInputFingerprint,
  analysisScanScope,
  analysisScanMatches,
  scanAnalysis,
  scanDefaults,
  mergeScanFindings,
  type AnalysisScan,
} from '../Analysis/analysisScan';

export interface RecordTransactionOptions {
  promotionIds?: string[];
  contextIds?: string[];
  /** Reject a late result when the action's source no longer exists. */
  accept?: (workspace: Workspace) => boolean;
}

/** Session-bound reads and accepted observations. Reads alone never change the document. */
export interface ChainDataAcquisition {
  readonly network?: Network;
  read: {
    spending: (
      transaction: Transaction,
      vout: number | undefined,
      signal?: AbortSignal,
      offset?: number,
      unavailableTxids?: readonly string[],
    ) => ReturnType<typeof loadSpending>;
    transaction: (
      id: string,
      signal?: AbortSignal,
      priority?: FetchPriority,
      height?: number,
    ) => Promise<Transaction>;
    addressBalance: (
      address: string,
      signal?: AbortSignal,
    ) => ReturnType<typeof fetchAddressBalance>;
    addressUtxos: (address: string, signal?: AbortSignal) => ReturnType<typeof fetchAddressUtxos>;
    addressHistory: (address: string, signal?: AbortSignal) => Promise<AddressHistoryObservation>;
  };
  observe: {
    /** One refresh intention: accepted discovery, bounded coin batches, then changed-evidence analysis. */
    walletRefresh: (
      wallet: Wallet,
      options: Pick<Parameters<typeof scanWallet>[3], 'gap' | 'maxIndex' | 'signal' | 'onProgress'>,
    ) => Promise<
      Awaited<ReturnType<typeof scanWallet>> & {
        snapshot: Workspace;
        coins: WalletUtxoBatch;
        analysis?: AnalysisScan;
      }
    >;
    /** Retain completed watched-address checks if a later address fails or is cancelled. */
    watchedAddresses: (
      addresses: readonly string[],
      options?: { signal?: AbortSignal; accept?: (workspace: Workspace) => boolean },
    ) => Promise<{ added: number; refreshed: number; partial: boolean }>;
    /** A real refresh, accepted without changing Graph scope or resurrecting removed data. */
    refreshTransaction: (id: string, signal?: AbortSignal) => Promise<boolean>;
    transactions: (
      id: string,
      transactions: Transaction[],
      options?: RecordTransactionOptions,
    ) => boolean;
    /** Completed address batches can publish together at the workflow's existing checkpoint. */
    addresses: (
      observations: AddressObservations,
      accept?: (workspace: Workspace) => boolean,
    ) => boolean;
    /** Raw history and small detail batches are accepted progressively, including completed work on cancellation. */
    addressHistory: (
      address: string,
      options?: {
        signal?: AbortSignal;
        accept?: (workspace: Workspace) => boolean;
        onProgress?: (progress: ScanProgress) => void;
        onHistory?: (detailTotal: number) => void;
      },
    ) => ReturnType<typeof loadAddress>;
  };
}

export type AddressObservations = Pick<
  Workspace['chainData'],
  'addressHistories' | 'addressBalances' | 'addressUtxos'
>;

const addressObservationSchemas = {
  addressHistories: addressHistorySchema,
  addressBalances: addressBalanceSchema,
  addressUtxos: addressUtxoObservationSchema,
};

interface Inputs {
  /** Transient admission from App connection policy, never a document restriction. */
  allowNetwork?: boolean;
  activeWorkspace?: Pick<Workspace, 'id' | 'network' | 'demo'>;
  getUnlocked: (id: string) =>
    | {
        fetchScope: TransactionFetchScope;
        data: Workspace;
        locking: boolean;
        edit: (update: (current: Workspace) => Workspace, undo?: boolean) => void;
      }
    | undefined;
  fetchScope?: TransactionFetchScope;
}

export function createChainDataAcquisition({
  allowNetwork = true,
  activeWorkspace,
  getUnlocked,
  fetchScope,
}: Inputs): ChainDataAcquisition {
  const analyzedInputs = new Map<string, string>();
  // Capture the original session token, not only its persistent workspace ID.
  const currentSession = (id: string) => {
    const session = getUnlocked(id);
    return id === activeWorkspace?.id &&
      session &&
      session.data.network === activeWorkspace.network &&
      session.fetchScope === fetchScope &&
      !fetchScope?.closed &&
      !session.locking
      ? session
      : undefined;
  };
  const requireSession = (signal?: AbortSignal) => {
    signal?.throwIfAborted();
    if (!activeWorkspace) throw new Error('Open a workspace first.');
    const session = currentSession(activeWorkspace.id);
    if (!session) throw new DOMException('Workspace session ended.', 'AbortError');
    return session;
  };
  const requestSignal = (signal?: AbortSignal) => {
    requireSession(signal);
    if (!allowNetwork || activeWorkspace?.demo)
      throw new Error(
        'Live Bitcoin data is unavailable. Connect to a matching backend to load or refresh records.',
      );
    return signal ? AbortSignal.any([signal, fetchScope!.signal]) : fetchScope!.signal;
  };
  const getTransaction = async (
    id: string,
    signal?: AbortSignal,
    priority: FetchPriority = 'navigation',
    height?: number,
  ) => {
    const session = requireSession(signal);
    const txid = id.toLowerCase();
    return (
      session.data.chainData.transactions[txid] ??
      fetchTransaction(session.data.network, txid, requestSignal(signal), height, {
        scope: fetchScope,
        priority,
      })
    );
  };
  const getAddressBalance = async (address: string, signal?: AbortSignal) => {
    const session = requireSession(signal),
      identity = {};
    fetchScope!.beginObservation(identity);
    const result = await fetchAddressBalance(session.data.network, address, requestSignal(signal));
    requireSession(signal);
    return fetchScope!.markDataObservation(result, identity);
  };
  const getAddressUtxos = async (address: string, signal?: AbortSignal) => {
    const session = requireSession(signal),
      identity = {};
    fetchScope!.beginObservation(identity);
    const result = await fetchAddressUtxos(session.data.network, address, requestSignal(signal));
    requireSession(signal);
    return fetchScope!.markDataObservation(result, identity);
  };
  const getAddressHistory = async (address: string, signal?: AbortSignal) => {
    const session = requireSession(signal),
      identity = {};
    fetchScope!.beginObservation(identity);
    const history = await fetchHistory(
      session.data.network,
      addressToScriptHash(address, session.data.network),
      requestSignal(signal),
    );
    requireSession(signal);
    return fetchScope!.markDataObservation(
      { history, truncated: false, scannedAt: new Date().toISOString() },
      identity,
    );
  };
  const recordAddressObservations = (
    observations: AddressObservations,
    accept?: (workspace: Workspace) => boolean,
  ) => {
    let accepted = false;
    if (!activeWorkspace) return false;
    currentSession(activeWorkspace.id)?.edit((current) => {
      if (accept && !accept(current)) return current;
      let data = current.chainData;
      for (const kind of ['addressHistories', 'addressBalances', 'addressUtxos'] as const) {
        const previousMap = current.chainData[kind];
        let nextMap = previousMap;
        for (const [address, observation] of Object.entries(observations[kind] ?? {})) {
          addressToScriptHash(address, current.network);
          addressObservationSchemas[kind].parse(observation);
          if ('network' in observation && observation.network !== current.network)
            throw new Error('Address observation belongs to a different network.');
          const previous = previousMap?.[address];
          if (previous && fetchScope!.isOlderDataObservation(observation, previous)) continue;
          if (nextMap === previousMap) nextMap = { ...previousMap };
          // Each map retains its own observation shape; validation above checks that shape.
          Object.assign(nextMap!, { [address]: observation });
        }
        if (nextMap !== previousMap) {
          if (data === current.chainData) data = { ...data };
          Object.assign(data, { [kind]: nextMap });
        }
      }
      accepted = true;
      return data === current.chainData ? current : { ...current, chainData: data };
    }, false);
    return accepted;
  };
  const observeAddressHistory: ChainDataAcquisition['observe']['addressHistory'] = async (
    address,
    options = {},
  ) => {
    const session = requireSession(options.signal);
    const identity = {};
    fetchScope!.beginObservation(identity);
    let pending: Transaction[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    const publicationController = new AbortController();
    let publicationError: unknown;
    let publicationFailed = false;
    const flush = () => {
      if (timer) clearTimeout(timer);
      timer = undefined;
      const batch = pending;
      pending = [];
      if (batch.length) recordTransactions(session.data.id, batch, { accept: options.accept });
    };
    try {
      const result = await loadAddress(
        address,
        session.data.network,
        session.data.chainData.transactions,
        AbortSignal.any([requestSignal(options.signal), publicationController.signal]),
        options.onProgress,
        { scope: fetchScope },
        {
          onHistory: (history, detailTotal, truncated) => {
            const observation = fetchScope!.markDataObservation(
              { history, truncated, scannedAt: new Date().toISOString() },
              identity,
            );
            recordAddressObservations(
              { addressHistories: { [address]: observation } },
              options.accept,
            );
            options.onHistory?.(detailTotal);
          },
          onTransaction: (transaction) => {
            pending.push(transaction);
            if (!timer)
              timer = setTimeout(() => {
                try {
                  flush();
                } catch (error) {
                  publicationError = error;
                  publicationFailed = true;
                  publicationController.abort();
                }
              }, 16);
          },
        },
      );
      if (publicationFailed) throw publicationError;
      flush();
      recordTransactions(session.data.id, [], {
        promotionIds: result.observedTransactionIds,
        accept: options.accept,
      });
      return result;
    } catch (error) {
      throw publicationFailed ? publicationError : error;
    } finally {
      publicationController.abort();
      if (timer) clearTimeout(timer);
      if (!publicationFailed) flush();
    }
  };
  const recordTransactions = (
    id: string,
    transactions: Transaction[],
    options: RecordTransactionOptions = {},
  ) => {
    const promotionIds =
      options.promotionIds ?? transactions.map((transaction) => transaction.txid);
    let accepted = false;
    currentSession(id)?.edit((current) => {
      if (options.accept && !options.accept(current)) return current;
      accepted = true;
      if (!transactions.length && !promotionIds.length) return current;
      const promoted = options.contextIds
        ? promoteInputContext(current, promotionIds)
        : clearContextProvenance(current, promotionIds);
      let merged = promoted;
      if (transactions.length) {
        const records = { ...promoted.chainData.transactions };
        for (const transaction of transactions) {
          records[transaction.txid] = mergeTransactionObservations(
            records[transaction.txid],
            transaction,
            current.network,
          );
        }
        merged = { ...promoted, chainData: { ...promoted.chainData, transactions: records } };
      }
      return options.contextIds ? markContextTransactions(merged, options.contextIds) : merged;
    }, false);
    return accepted;
  };
  const refreshTransaction = async (id: string, signal?: AbortSignal) => {
    signal?.throwIfAborted();
    if (!activeWorkspace) throw new Error('Open a workspace first.');
    const session = currentSession(activeWorkspace.id);
    if (!session || session.locking)
      throw new DOMException('Workspace session ended.', 'AbortError');
    requestSignal(signal);
    const txid = id.toLowerCase();
    if (!session.data.chainData.transactions[txid]) return false;
    const transaction = await fetchTransaction(activeWorkspace.network, txid, signal, undefined, {
      scope: fetchScope,
      priority: 'navigation',
      observation: {},
    });
    signal?.throwIfAborted();
    return recordTransactions(activeWorkspace.id, [transaction], {
      promotionIds: [],
      accept: (workspace) => !!workspace.chainData.transactions[txid],
    });
  };
  return {
    network: activeWorkspace?.network,
    read: {
      spending: async (transaction, vout, signal, offset, unavailableTxids) => {
        const session = requireSession(signal);
        if (!allowNetwork || activeWorkspace?.demo) {
          const wanted = new Set(
            transaction.vout
              .filter((output) => vout === undefined || output.n === vout)
              .map((output) => output.n),
          );
          return {
            transactions: Object.values(session.data.chainData.transactions).filter((candidate) =>
              candidate.vin.some(
                (input) =>
                  input.txid === transaction.txid &&
                  input.vout !== undefined &&
                  wanted.has(input.vout),
              ),
            ),
            truncated: true,
            provenance: { exact: 'not-attempted' },
          };
        }
        const result = await loadSpending(
          transaction,
          {
            network: session.data.network,
            transactions: session.data.chainData.transactions,
          },
          vout,
          requestSignal(signal),
          offset,
          { scope: fetchScope, priority: 'background' },
          unavailableTxids,
        );
        requireSession(signal);
        return result;
      },
      transaction: getTransaction,
      addressBalance: getAddressBalance,
      addressUtxos: getAddressUtxos,
      addressHistory: getAddressHistory,
    },
    observe: {
      walletRefresh: async (wallet, options) => {
        const session = requireSession(options.signal);
        const isBound = (current: Workspace) =>
          current.wallets.definitions.some(
            (entry) =>
              entry.id === wallet.id &&
              entry.key === wallet.key &&
              entry.scriptType === wallet.scriptType,
          );
        if (!isBound(session.data))
          throw new DOMException('Wallet was removed or replaced.', 'AbortError');
        const result = await scanWallet(
          wallet,
          session.data.network,
          session.data.chainData.transactions,
          {
            ...options,
            signal: requestSignal(options.signal),
            fetchHints: { scope: fetchScope },
          },
        );
        const latest = requireSession(options.signal);
        if (!isBound(latest.data))
          throw new DOMException('Wallet was removed or replaced.', 'AbortError');
        latest.edit(
          (current) => applyWalletScan(current, result.wallet, result.transactions),
          false,
        );
        // Discovery is an accepted checkpoint even if checking coins later fails or is cancelled.
        const discovered = requireSession(options.signal).data.wallets.definitions.find(
          (entry) => entry.id === wallet.id,
        )!;
        const acceptsCoins = (current: Workspace) =>
          isBound(current) &&
          current.wallets.definitions.some(
            (entry) => entry.id === wallet.id && entry.addresses === discovered.addresses,
          );
        let coins: WalletUtxoBatch | undefined;
        let cursor = 0;
        do {
          if (!acceptsCoins(requireSession(options.signal).data))
            throw new DOMException('Wallet changed during refresh.', 'AbortError');
          const batch = await fetchWalletUtxos(session.data.network, discovered, {
            cursor,
            signal: requestSignal(options.signal),
            readAddressUtxos: getAddressUtxos,
            onProgress: (loaded, total) =>
              options.onProgress?.({
                done: loaded,
                total,
                message: `Checking coins ${loaded}/${total}`,
              }),
          });
          if (!acceptsCoins(requireSession(options.signal).data))
            throw new DOMException('Wallet changed during refresh.', 'AbortError');
          recordAddressObservations({ addressUtxos: batch.observations }, acceptsCoins);
          coins = coins
            ? {
                ...batch,
                records: [...coins.records, ...batch.records],
                observations: { ...coins.observations, ...batch.observations },
                successfulAddresses: coins.successfulAddresses + batch.successfulAddresses,
                errors: [...coins.errors, ...batch.errors],
              }
            : batch;
          cursor = batch.nextCursor ?? batch.totalAddresses;
        } while (coins.nextCursor !== undefined);
        const snapshot = requireSession(options.signal).data;
        const scope = analysisScanScope(snapshot, undefined, discovered);
        const fingerprint = analysisInputFingerprint(snapshot, scope.txids);
        let analysis: AnalysisScan | undefined;
        if (scope.txids.length && analyzedInputs.get(wallet.id) !== fingerprint) {
          options.onProgress?.({ done: 0, message: 'Updating wallet analysis' });
          analysis = await scanAnalysis(
            snapshot,
            scope,
            scanDefaults(),
            requestSignal(options.signal),
          );
          const latest = requireSession(options.signal);
          if (!acceptsCoins(latest.data) || !analysisScanMatches(analysis, latest.data))
            throw new DOMException('Wallet evidence changed during analysis.', 'AbortError');
          const completed = analysis;
          latest.edit(
            (current) =>
              analysisScanMatches(completed, current)
                ? {
                    ...current,
                    analysis: {
                      ...current.analysis,
                      findings: mergeScanFindings(current.analysis.findings, completed),
                    },
                  }
                : current,
            false,
          );
          // Retry failed tools on the next refresh rather than marking their input complete.
          if (!analysis.reports.some((report) => report.status === 'error'))
            analyzedInputs.set(wallet.id, fingerprint);
        }
        const completedSession = requireSession(options.signal);
        if (!acceptsCoins(completedSession.data))
          throw new DOMException('Wallet changed during refresh.', 'AbortError');
        if (
          result.wallet.scanComplete &&
          !coins.errors.length &&
          !analysis?.reports.some((report) => report.status === 'error')
        ) {
          const refreshedAt = new Date().toISOString();
          completedSession.edit(
            (current) => ({
              ...current,
              wallets: {
                ...current.wallets,
                definitions: current.wallets.definitions.map((entry) =>
                  entry.id === wallet.id ? { ...entry, refreshedAt } : entry,
                ),
              },
            }),
            false,
          );
        }
        const completedSnapshot = requireSession(options.signal).data;
        return {
          ...result,
          wallet: completedSnapshot.wallets.definitions.find((entry) => entry.id === wallet.id)!,
          coins,
          analysis,
          snapshot: completedSnapshot,
        };
      },
      watchedAddresses: async (addresses, options = {}) => {
        const session = requireSession(options.signal);
        const known = { ...session.data.chainData.transactions };
        const completed: {
          address: string;
          result: Awaited<ReturnType<typeof loadAddress>>;
          observation: AddressHistoryObservation;
        }[] = [];
        let added = 0,
          refreshed = 0,
          partial = false;
        try {
          for (const address of addresses) {
            const latest = requireSession(options.signal);
            if (!latest.data.chainData.watchedAddresses.includes(address)) continue;
            const identity = {};
            fetchScope!.beginObservation(identity);
            const result = await loadAddress(
              address,
              session.data.network,
              known,
              requestSignal(options.signal),
              undefined,
              { scope: fetchScope },
            );
            requireSession(options.signal);
            completed.push({
              address,
              result,
              observation: fetchScope!.markDataObservation(
                {
                  history: result.history,
                  truncated: result.truncated,
                  scannedAt: new Date().toISOString(),
                },
                identity,
              ),
            });
            for (const tx of result.transactions) {
              if (known[tx.txid]) refreshed++;
              else added++;
              known[tx.txid] = mergeTransactionObservations(
                known[tx.txid],
                tx,
                session.data.network,
              );
            }
            partial ||= result.truncated;
          }
        } finally {
          const latest = currentSession(session.data.id);
          if (latest && (!options.accept || options.accept(latest.data))) {
            const retained = completed.filter(({ address }) =>
              latest.data.chainData.watchedAddresses.includes(address),
            );
            recordTransactions(
              session.data.id,
              retained.flatMap(({ result }) => result.transactions),
              {
                promotionIds: retained.flatMap(({ result }) => result.observedTransactionIds),
                accept: options.accept,
              },
            );
            recordAddressObservations(
              {
                addressHistories: Object.fromEntries(
                  retained.map(({ address, observation }) => [address, observation]),
                ),
              },
              options.accept,
            );
          }
        }
        return { added, refreshed, partial };
      },
      transactions: recordTransactions,
      refreshTransaction,
      addresses: recordAddressObservations,
      addressHistory: observeAddressHistory,
    },
  };
}
