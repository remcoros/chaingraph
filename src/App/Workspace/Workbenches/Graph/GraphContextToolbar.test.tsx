// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import { GraphContextToolbar } from './GraphContextToolbar';

afterEach(cleanup);

describe('GraphContextToolbar address actions', () => {
  it.each([
    { outputCount: 3, lastTransactionCount: 2 },
    { outputCount: 0, lastTransactionCount: 0 },
  ])(
    'offers available address actions with $outputCount known outputs and $lastTransactionCount known transactions',
    ({ outputCount, lastTransactionCount }) => {
      const showOutputs = vi.fn();
      const showLastTransactions = vi.fn();
      render(
        <GraphContextToolbar
          selectedKind="address"
          canShowOutputs
          outputCount={outputCount}
          onShowOutputs={showOutputs}
          canShowLastTransactions
          lastTransactionCount={lastTransactionCount}
          onShowLastTransactions={showLastTransactions}
          onAddSide={() => {}}
          onHideSide={() => {}}
          onRemoveSide={() => {}}
          hideSelectionCount={0}
          removeSelectionCount={0}
          onHideSelection={() => {}}
          onRemoveSelection={() => {}}
          canHideBranch={false}
          canRemoveBranch={false}
          onHideBranch={() => {}}
          onRemoveBranch={() => {}}
          unconnectedCount={0}
          removableOutputCount={0}
          showAllOutputCount={0}
          onHideUnconnected={() => {}}
          onRemoveUnconnected={() => {}}
          onShowAllOutputs={() => {}}
        />,
      );

      const addressActions = within(screen.getByRole('region', { name: /address actions/i }));
      const outputs = addressActions.getByRole('button', { name: /(?:show|look up).*outputs/i });
      expect(outputs.textContent).toBe(outputCount ? `(${outputCount})` : '');
      expect(outputs.classList.contains('graph-context-wide-action')).toBe(false);
      expect(outputs.querySelector('.lucide-arrow-right-from-line')).not.toBeNull();
      fireEvent.click(outputs);
      expect(showOutputs).toHaveBeenCalledOnce();

      const transactions = addressActions.getByRole('button', {
        name: /(?:show|look up) last 5 transactions/i,
      });
      expect(transactions.textContent).toBe(
        lastTransactionCount ? `(${lastTransactionCount})` : '',
      );
      expect(transactions.classList.contains('graph-context-wide-action')).toBe(false);
      fireEvent.click(transactions);
      expect(showLastTransactions).toHaveBeenCalledOnce();
    },
  );
});
