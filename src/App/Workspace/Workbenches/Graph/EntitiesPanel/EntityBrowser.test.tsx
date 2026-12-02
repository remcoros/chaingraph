// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import EntityBrowser from './EntityBrowser';
import { transactionReference } from '../../../../../Core/Workspace/entityReferences';
import type { GraphFilters } from '../../../../../Core/Workspace/view';

import type { GraphNode } from '../../../GraphState/types';
import { installDomStubs } from '../../../../../../tests/domStubs';

installDomStubs();
afterEach(cleanup);

const nodes: GraphNode[] = Array.from({ length: 120 }, (_, i) => {
  const txid = i.toString(16).padStart(64, '0');
  return { id: transactionReference(txid), kind: 'transaction', label: `tx ${i}`, txid };
});

/** Mirrors the graph panel: it owns the filters the browser reports back. */
function Host() {
  const [filters, setFilters] = useState<GraphFilters>({});
  return (
    <EntityBrowser
      nodes={nodes}
      annotations={{}}
      filters={filters}
      onFiltersChange={setFilters}
      onResetFilters={() => setFilters({})}
      onSelect={() => {}}
      onRemoveNode={() => {}}
      onSetHidden={() => {}}
    />
  );
}

const pageLabel = () => screen.getByText(/^Page \d+ \/ \d+$/).textContent;

describe('EntityBrowser paging', () => {
  it('lets nested visibility controls handle their own keyboard activation', () => {
    const onSelect = vi.fn();
    const onSetHidden = vi.fn();
    render(
      <EntityBrowser
        nodes={[nodes[0]]}
        annotations={{}}
        filters={{}}
        onFiltersChange={() => {}}
        onResetFilters={() => {}}
        onSelect={onSelect}
        onSetHidden={onSetHidden}
      />,
    );
    const hide = screen.getByRole('button', { name: /hide .* from graph/i });
    expect(fireEvent.keyDown(hide, { key: 'Enter' })).toBe(true);
    expect(fireEvent.keyDown(hide, { key: ' ' })).toBe(true);
    expect(onSelect).not.toHaveBeenCalled();
    fireEvent.click(hide);
    expect(onSetHidden).toHaveBeenCalledWith([nodes[0].id], true);
    expect(onSelect).not.toHaveBeenCalled();
  });
  it('pages through the entities it is given', () => {
    render(<Host />);
    expect(pageLabel()).toMatch(/^Page 1 \//);
    fireEvent.click(screen.getByLabelText('Next entity page'));
    expect(pageLabel()).toMatch(/^Page 2 \//);
  });

  it('returns to the first page when the filters change', () => {
    // A later page of the old results says nothing about the new ones, and can
    // be past their end entirely.
    render(<Host />);
    fireEvent.click(screen.getByLabelText('Next entity page'));
    expect(pageLabel()).toMatch(/^Page 2 \//);
    fireEvent.change(screen.getByPlaceholderText(/^Search labels/), { target: { value: 'tx 1' } });
    expect(pageLabel()).toMatch(/^Page 1 \//);
  });

  it('stays on the page while nothing it depends on changes', () => {
    render(<Host />);
    fireEvent.click(screen.getByLabelText('Next entity page'));
    fireEvent.click(screen.getByLabelText('Next entity page'));
    expect(pageLabel()).toMatch(/^Page 3 \//);
  });
});
