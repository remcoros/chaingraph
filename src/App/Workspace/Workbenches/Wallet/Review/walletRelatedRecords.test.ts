import { expect, it } from 'vitest';
import { walletRelatedRecords } from './walletRelatedRecords';
import { createWorkspace } from '../../../../../Core/Workspace/createWorkspace';
import type { WalletReviewItem } from '../../../../../Core/Workspace/Wallets/walletReview';
import type { WalletRow } from '../walletRows';
import {
  transactions,
  TX_FUNDING,
  TX_SPENDING,
  RECEIVE_ADDRESS,
} from '../../../../../../tests/fixtures/bitcoin';

const row = (nodeId: string, kind: WalletRow['kind']): WalletRow => ({
  key: nodeId,
  nodeId,
  kind,
  identifier: nodeId.slice(nodeId.indexOf(':') + 1),
  title: '',
  description: '',
  meta: '',
  contextTransactionIds: [],
  reviews: [],
  status: 'open',
  changed: false,
});
const fixture = () => {
  const workspace = createWorkspace('Public related records', 'mainnet');
  workspace.chainData.transactions = structuredClone(transactions);
  return workspace;
};

it('lists the actual input and output outpoints for a transaction', () => {
  const record = { ...row(`tx:${TX_SPENDING}`, 'transaction'), txid: TX_SPENDING };
  const related = walletRelatedRecords(fixture(), record);
  expect(related.inputs).toEqual([`out:${TX_FUNDING}:0`, `out:${TX_FUNDING}:1`]);
  expect(related.outputs).toEqual([`out:${TX_SPENDING}:0`, `out:${TX_SPENDING}:1`]);
  expect(related.transactions).toEqual([]);
});

it('lists creating and loaded spending transactions for an outpoint', () => {
  const record = { ...row(`out:${TX_FUNDING}:0`, 'output'), txid: TX_FUNDING };
  expect(walletRelatedRecords(fixture(), record).transactions).toEqual([
    `tx:${TX_FUNDING}`,
    `tx:${TX_SPENDING}`,
  ]);
});

it('uses authoritative scripts for address outpoints rather than a conflicting display label', () => {
  const workspace = fixture();
  workspace.chainData.transactions[TX_FUNDING].vout[1].scriptPubKey.address = RECEIVE_ADDRESS;
  const record = {
    ...row(`addr:${RECEIVE_ADDRESS}`, 'address'),
    address: RECEIVE_ADDRESS,
    contextTransactionIds: [TX_FUNDING, TX_SPENDING],
  };
  expect(walletRelatedRecords(workspace, record).outputs).toEqual([
    `out:${TX_FUNDING}:0`,
    `out:${TX_SPENDING}:0`,
  ]);
});

it('retains exact supporting records from every grouped finding', () => {
  const workspace = fixture();
  const extraTx = 'c'.repeat(64);
  const otherTx = 'd'.repeat(64);
  workspace.analysis.findings = [
    {
      id: 'one',
      algorithm: 'cioh-v2',
      title: 'One',
      description: '',
      nodeIds: [`out:${otherTx}:0`],
      txids: [otherTx],
      createdAt: '2026-09-01T00:00:00Z',
    },
    {
      id: 'two',
      algorithm: 'cioh-v2',
      title: 'Two',
      description: '',
      nodeIds: [`out:${extraTx}:1`],
      txids: [extraTx],
      createdAt: '2026-09-01T00:00:00Z',
    },
  ];
  const reviews: WalletReviewItem[] = workspace.analysis.findings.map((finding) => ({
    kind: 'finding',
    satisfied: false,
    contextSubjects: [],
    key: `wallet|link|${finding.id}`,
    reason: 'link',
    scope: 'transactions',
    title: finding.title,
    detail: '',
    nodeId: `tx:${TX_SPENDING}`,
    nodeIds: finding.nodeIds,
    subjectIds: [`tx:${TX_SPENDING}`],
    label: '',
    tags: [],
    evidence: '',
    status: 'open',
    changed: false,
  }));
  const related = walletRelatedRecords(workspace, {
    ...row(`tx:${TX_SPENDING}`, 'transaction'),
    txid: TX_SPENDING,
    reviews,
  });
  expect(related.outputs).toContain(`out:${extraTx}:1`);
  expect(related.outputs).toContain(`out:${otherTx}:0`);
  expect(related.transactions).toContain(`tx:${extraTx}`);
  expect(related.transactions).toContain(`tx:${otherTx}`);
});
