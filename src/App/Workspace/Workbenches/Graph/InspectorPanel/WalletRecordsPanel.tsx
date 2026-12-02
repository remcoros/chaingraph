import { Amount } from '../../../../Controls/Display/Amount';
import {
  TransactionBlockTime,
  TransactionBlockTimeWithFee,
} from '../../../../Controls/Display/TransactionBlockTime';
import { formatLocalTimestamp } from '../../../../Controls/Display/transactionTime';
import { walletRecordBlockObservation } from '../../../../../Core/Workspace/Wallets/walletRecordBlockObservation';
import { WalletAddressesPanel } from './WalletAddressesPanel';
import { useMemo, useState } from 'react';
import { ArrowLeft, ArrowRight, RefreshCw } from 'lucide-react';
import {
  outpointReference,
  transactionReference,
} from '../../../../../Core/Workspace/entityReferences';
import type { Wallet } from '../../../../../Core/Workspace/Wallets/wallets';
import type { Workspace } from '../../../../../Core/Workspace/workspace';

import {
  listWalletTransactions,
  verifyWalletUtxo,
  type WalletUtxoRecord,
} from '../../../../../Core/Workspace/Wallets/walletRecords';
import type { WalletUtxoController } from '../../../Wallets/WalletUtxos';
import { ResponsiveIdentifier } from '../../../../Controls/Display/ResponsiveIdentifier';
import './wallet-records.css';

export type WalletRecordsTab = 'addresses' | 'transactions' | 'utxos';
const PAGE_SIZE = 40;

/** Wallet context survives entity selection; checks project the workspace's dated address observations. */
export function WalletRecordsPanel({
  workspace,
  wallet,
  walletUtxos,
  active,
  canLoadChainData,
  busy,
  selectedId,
  onSelect,
}: {
  workspace: Workspace;
  wallet: Wallet;
  walletUtxos: WalletUtxoController;
  active?: WalletRecordsTab;
  canLoadChainData: boolean;
  busy: boolean;
  selectedId?: string;
  onSelect: (nodeId: string, utxo?: WalletUtxoRecord) => void;
}) {
  const transactions = useMemo(
    () =>
      listWalletTransactions(
        {
          network: workspace.network,
          chainData: { transactions: workspace.chainData.transactions },
        },
        wallet,
      ),
    [workspace.network, workspace.chainData.transactions, wallet],
  );
  const [queries, setQueries] = useState({ addresses: '', transactions: '', utxos: '' });
  const [pages, setPages] = useState({ addresses: 0, transactions: 0, utxos: 0 });
  const { utxos, loading, error, check: checkUtxos } = walletUtxos;
  const query = active ? queries[active].trim().toLowerCase() : '';

  if (!active) return null;
  if (active === 'addresses')
    return (
      <WalletAddressesPanel
        workspace={workspace}
        wallet={wallet}
        selectedId={selectedId}
        busy={busy}
        onSelect={onSelect}
      />
    );
  const invalidUtxos = new Set(
    (utxos?.records ?? [])
      .filter(
        (record) =>
          workspace.chainData.transactions[record.txid] &&
          !verifyWalletUtxo(
            record,
            workspace.chainData.transactions[record.txid],
            workspace.network,
          ),
      )
      .map((record) => `${record.txid}:${record.vout}`),
  );
  const rows =
    active === 'transactions'
      ? transactions.map((record) => ({
          id: transactionReference(record.txid),
          txid: record.txid,
          transaction: record.transaction,
          height: record.height,
          mempool: record.mempool,
          utxo: undefined as WalletUtxoRecord | undefined,
        }))
      : [...(utxos?.records ?? [])]
          .filter((record) => !invalidUtxos.has(`${record.txid}:${record.vout}`))
          .sort(
            (a, b) => b.valueSats - a.valueSats || a.txid.localeCompare(b.txid) || a.vout - b.vout,
          )
          .map((record) => ({
            id: outpointReference(record.txid, record.vout),
            txid: record.txid,
            transaction: workspace.chainData.transactions[record.txid],
            height: record.height,
            mempool: record.height <= 0,
            utxo: record,
          }));
  const filtered = rows.filter((row) => {
    const annotation = workspace.annotations.entities[row.id];
    return (
      !query ||
      [row.id, annotation?.label, annotation?.note, row.utxo?.address].some((value) =>
        value?.toLowerCase().includes(query),
      )
    );
  });
  const page = Math.min(pages[active], Math.max(0, Math.ceil(filtered.length / PAGE_SIZE) - 1));
  return (
    <section
      className="wallet-records"
      aria-label={`Wallet ${active === 'transactions' ? 'transactions' : 'UTXOs'}`}
    >
      <div className="wallet-records-heading">
        <h2 className="panel-title" title={wallet.name}>
          {wallet.name}
        </h2>
        {active === 'utxos' && (
          <button
            className="icon-button"
            aria-label="Refresh wallet UTXOs"
            title="Check discovered addresses for current UTXOs"
            disabled={!canLoadChainData || loading || busy}
            onClick={() => void checkUtxos()}
          >
            <RefreshCw size={15} />
          </button>
        )}
      </div>
      <p className="small muted">
        {active === 'transactions'
          ? `${transactions.length} known transactions · newest first`
          : 'Unspent at each address check · largest first'}
      </p>
      {!wallet.scanComplete && (
        <p className="small muted">Partial wallet scan. Lists cover discovered addresses.</p>
      )}
      {active === 'utxos' && (
        <>
          {!canLoadChainData && (
            <p role="status" className="small muted">
              Connect to your backend to check current UTXOs.
            </p>
          )}
          {loading && (
            <p role="status" className="small">
              Checking wallet UTXOs…
            </p>
          )}
          {utxos && (
            <p className="small muted" title={formatLocalTimestamp(utxos.checkedAt)}>
              Checked {utxos.checkedAddresses} / {utxos.totalAddresses} addresses · Oldest address
              check {formatLocalTimestamp(utxos.checkedAt) ?? 'unknown'}
              {utxos.failed > 0 && ` · ${utxos.failed} failed; refresh to retry`}
            </p>
          )}
          {invalidUtxos.size > 0 && (
            <p role="alert" className="small warning">
              {invalidUtxos.size} UTXO observations disagree with their loaded transactions and are
              excluded. Refresh to retry.
            </p>
          )}
          {error && (
            <p role="alert" className="small warning">
              {error}
            </p>
          )}
          {utxos?.nextCursor !== undefined && (
            <button
              className="text-button"
              disabled={!canLoadChainData || loading || busy}
              onClick={() => void checkUtxos(utxos.nextCursor)}
            >
              Check next addresses
            </button>
          )}
        </>
      )}
      <input
        type="search"
        aria-label={`Filter wallet ${active === 'transactions' ? 'transactions' : 'UTXOs'}`}
        placeholder="Filter labels or IDs"
        value={queries[active]}
        onChange={(event) => {
          setQueries((current) => ({ ...current, [active]: event.target.value }));
          setPages((current) => ({ ...current, [active]: 0 }));
        }}
      />
      <div className="wallet-record-list">
        {filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map((row) => {
          const BlockTime = row.utxo ? TransactionBlockTime : TransactionBlockTimeWithFee;
          const annotation = workspace.annotations.entities[row.id];
          const identifier = row.utxo ? `${row.txid}:${row.utxo.vout}` : row.txid;
          const checkedAt =
            row.utxo && workspace.chainData.addressUtxos?.[row.utxo.address]?.checkedAt;
          const checkTimeId = `wallet-utxo-check-${row.id}`;
          return (
            <button
              key={row.id}
              className={`wallet-record-row ${row.id === selectedId ? 'selected' : ''}`}
              aria-label={`Select ${row.utxo ? 'wallet UTXO' : 'wallet transaction'} ${identifier}`}
              aria-describedby={row.utxo ? checkTimeId : undefined}
              aria-pressed={row.id === selectedId}
              disabled={busy || (!row.transaction && !canLoadChainData)}
              title={`${identifier}${annotation?.note ? `\n${annotation.note}` : ''}`}
              onClick={() => onSelect(row.id, row.utxo)}
            >
              <span className="wallet-record-title">
                <span aria-hidden="true">{annotation?.icon}</span>
                <strong>{annotation?.label || <ResponsiveIdentifier value={identifier} />}</strong>
              </span>
              {annotation?.label && (
                <span className="mono muted">
                  <ResponsiveIdentifier value={identifier} />
                </span>
              )}
              <span className="wallet-record-meta">
                <BlockTime
                  workspace={workspace}
                  transaction={walletRecordBlockObservation(
                    row.txid,
                    row.transaction,
                    row.height,
                    row.mempool,
                  )}
                />
                {row.utxo ? (
                  <Amount value={row.utxo.valueSats} />
                ) : (
                  <span title={row.transaction ? 'Inputs / outputs' : undefined}>
                    {row.transaction
                      ? `(${row.transaction.vin.length} / ${row.transaction.vout.length})`
                      : 'Load transaction'}
                  </span>
                )}
              </span>
              {row.utxo && (
                <>
                  <span className="mono muted" title={row.utxo.address}>
                    <ResponsiveIdentifier value={row.utxo.address} />
                  </span>
                  <span id={checkTimeId} className="small muted">
                    {checkedAt
                      ? `Checked ${formatLocalTimestamp(checkedAt) ?? 'at an unknown time'}`
                      : 'Check time unknown'}
                  </span>
                </>
              )}
            </button>
          );
        })}
        {!filtered.length && !loading && (
          <p className="small muted">
            {query
              ? 'No matching records.'
              : active === 'transactions'
                ? 'Scan this wallet to discover transactions.'
                : utxos
                  ? utxos.failed || invalidUtxos.size || utxos.nextCursor !== undefined
                    ? 'No UTXOs found in the addresses checked successfully so far.'
                    : 'No UTXOs found for the checked addresses.'
                  : 'No UTXO check available yet.'}
          </p>
        )}
      </div>
      {filtered.length > PAGE_SIZE && (
        <nav className="wallet-record-pages" aria-label="Wallet records pages">
          <button
            className="icon-button"
            aria-label="Previous wallet records page"
            disabled={!page}
            onClick={() => setPages((current) => ({ ...current, [active]: page - 1 }))}
          >
            <ArrowLeft size={15} />
          </button>
          <span>
            {page * PAGE_SIZE + 1}–{Math.min((page + 1) * PAGE_SIZE, filtered.length)} of{' '}
            {filtered.length}
          </span>
          <button
            className="icon-button"
            aria-label="Next wallet records page"
            disabled={(page + 1) * PAGE_SIZE >= filtered.length}
            onClick={() => setPages((current) => ({ ...current, [active]: page + 1 }))}
          >
            <ArrowRight size={15} />
          </button>
        </nav>
      )}
    </section>
  );
}
