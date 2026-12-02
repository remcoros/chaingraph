// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createWorkspace } from '../../../../../Core/Workspace/createWorkspace';
import { FlowPanelAddressView, type FlowPanelAddressViewProps } from './FlowPanelAddressView';

afterEach(cleanup);

it('exposes address records as buttons and admits cached navigation once foreground work ends', () => {
  const txid = 'a'.repeat(64);
  const workspace = createWorkspace('Address review fixture', 'mainnet');
  const transaction = { txid, vin: [], vout: [] };
  workspace.chainData.transactions[txid] = transaction;
  const open = vi.fn();
  const panel: FlowPanelAddressViewProps = {
    workspace,
    operationInProgress: true,
    disabledReason: 'Wait for the current operation to finish.',
    onOpenAddressHistoryTransaction: open,
    addressHistory: {
      address: 'fixture',
      entries: [
        {
          txid,
          height: 100,
          mempool: true,
          transaction,
          direction: 'received',
          onGraph: false,
          hidden: false,
        },
      ],
      knownCount: 1,
      loadedCount: 1,
      unloadedCount: 0,
      complete: true,
      source: 'address history',
    },
    addressUtxos: {
      network: 'mainnet',
      checkedAt: '2026-01-01T00:00:00.000Z',
      utxos: [{ txid, vout: 0, valueSats: 1000, height: 100 }],
    },
  };
  const { rerender } = render(<FlowPanelAddressView panel={panel} />);
  const historyRow = within(screen.getByRole('listitem'));
  expect(historyRow.getByRole('button', { name: /open transaction/i })).toHaveProperty(
    'disabled',
    true,
  );
  expect(historyRow.getByText('Pending')).toBeTruthy();
  expect(historyRow.queryByText('#100')).toBeNull();
  expect(screen.queryByRole('button', { name: /^0 confirmed$/i })).toBeNull();

  const utxos = screen.getByRole('button', { name: /utxos/i });
  fireEvent.click(utxos);
  expect(utxos.getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByText('Timestamp not loaded')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /^0 pending$/i })).toBeNull();
  const output = () =>
    within(screen.getByRole('listitem')).getByRole('button', { name: /open unspent output/i });
  expect(output()).toHaveProperty('disabled', true);
  fireEvent.click(output());
  expect(open).not.toHaveBeenCalled();

  rerender(
    <FlowPanelAddressView
      panel={{ ...panel, operationInProgress: false, disabledReason: 'Offline' }}
    />,
  );
  expect(output()).toHaveProperty('disabled', false);
  fireEvent.click(output());
  expect(open).toHaveBeenCalledWith(txid, 100, 0);
});
