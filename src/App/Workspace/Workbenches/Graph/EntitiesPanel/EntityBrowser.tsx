import { Amount } from '../../../../Controls/Display/Amount';
import {
  TransactionTimestamp,
  TransactionFeeLabel,
} from '../../../../Controls/Display/TransactionBlockTime';
import {
  memo,
  useLayoutEffect,
  useEffect,
  useEffectEvent,
  useId,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type RefObject,
} from 'react';
import {
  ArrowRightFromLine,
  ArrowUpDown,
  Asterisk,
  Bookmark,
  Box,
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  Layers,
  Link2,
  Link2Off,
  CheckSquare,
  Trash2,
  X,
} from 'lucide-react';
import { valueFilterError } from '../Filters/graphFilters';
import { sortEntities, type EntitySort } from './entitySort';
import { hasActiveFilters } from '../Filters/filterPresentation';
import type { GraphFilters } from '../../../../../Core/Workspace/view';
import type { Annotation } from '../../../../../Core/Workspace/Annotations/annotations';
import type { Workspace } from '../../../../../Core/Workspace/workspace';
import { transactionStatus } from '../../../../Controls/Display/transactionStatus';

import type { GraphNode } from '../../../GraphState/types';
import type { Transaction } from '../../../../../Core/ChainData';

import './entity-browser.css';
import type { VisibilityProps } from '../../../Selection/VisibilityActions';
import { AnchoredPopover } from '../../../../Controls/AnchoredPopover';
import { GraphConnectionsAction, GraphFilterButton } from '../Filters/GraphFilterControls';
import { SelectionCheckbox } from '../../../Selection/SelectionToolbar';
import type { EntitySelection } from '../../../Selection/useEntitySelection';
import { ResponsiveIdentifier } from '../../../../Controls/Display/ResponsiveIdentifier';

/** Icons mirror the transaction flow block (Box), output side toolbar (ArrowRightFromLine)
 * and the graph's address-node toggle (Layers), so entities read the same way everywhere. */
const TYPE_FILTERS: {
  value: GraphNode['kind'];
  label: string;
  Icon: ComponentType<{ size?: number; className?: string }>;
}[] = [
  { value: 'transaction', label: 'Transactions', Icon: Box },
  { value: 'output', label: 'Outputs', Icon: ArrowRightFromLine },
  { value: 'address', label: 'Addresses', Icon: Layers },
];
const TYPE_ICON = Object.fromEntries(
  TYPE_FILTERS.map(({ value, Icon }) => [value, Icon]),
) as Record<GraphNode['kind'], ComponentType<{ size?: number; className?: string }>>;

const SORT_OPTIONS: { value: EntitySort; label: string }[] = [
  { value: 'graph', label: 'Graph order' },
  { value: 'label', label: 'Label A–Z' },
  { value: 'value-desc', label: 'Value high first' },
  { value: 'value-asc', label: 'Value low first' },
  { value: 'type', label: 'Entity type' },
];

/** Popover-backed sort trigger, matching the graph filter button's disclosure pattern. */
function EntitySortButton({
  sort,
  onChange,
}: {
  sort: EntitySort;
  onChange: (sort: EntitySort) => void;
}) {
  const [open, setOpen] = useState(false);
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);
  const id = useId();
  const current = SORT_OPTIONS.find((option) => option.value === sort);
  return (
    <>
      <button
        type="button"
        className={`entity-sort-trigger ${sort !== 'graph' ? 'active' : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        title="Sort the entity list"
        onClick={(event) => {
          setTrigger(event.currentTarget);
          setOpen((value) => !value);
        }}
      >
        <ArrowUpDown size={12} />
        <span>{current?.label ?? 'Sort'}</span>
      </button>
      {open && trigger && (
        <AnchoredPopover
          id={id}
          anchor={trigger}
          title="Sort entities"
          width={200}
          className="entity-sort-popover"
          onClose={() => setOpen(false)}
        >
          <div role="menu" className="entity-sort-options">
            {SORT_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                role="menuitemradio"
                aria-checked={option.value === sort}
                className={option.value === sort ? 'active' : ''}
                onClick={() => {
                  onChange(option.value);
                  setOpen(false);
                }}
              >
                {option.label}
              </button>
            ))}
          </div>
        </AnchoredPopover>
      )}
    </>
  );
}

type VisibilityMode = 'visible' | 'hidden' | 'all' | 'graph';
/** Manual "Not hidden"/"Match graph" distinction collapses into one default state
 * for the tri-state control; both still map through unchanged to onVisibilityChange. */
const VISIBILITY_CYCLE: VisibilityMode[] = ['graph', 'hidden', 'all'];
const VISIBILITY_META: Record<
  VisibilityMode,
  { Icon: ComponentType<{ size?: number; className?: string }>; label: string; hint: string }
> = {
  graph: {
    Icon: Eye,
    label: 'On graph',
    hint: 'Listing entities currently drawn on the canvas.',
  },
  visible: {
    Icon: Eye,
    label: 'On graph',
    hint: 'Listing entities currently drawn on the canvas.',
  },
  hidden: {
    Icon: EyeOff,
    label: 'Hidden',
    hint: 'Listing only entities manually hidden from the graph.',
  },
  all: {
    Icon: Asterisk,
    label: 'All',
    hint: 'Listing every loaded entity, hidden or shown.',
  },
};
function nextVisibility(current: VisibilityMode): VisibilityMode {
  const index = VISIBILITY_CYCLE.indexOf(current === 'visible' ? 'graph' : current);
  return VISIBILITY_CYCLE[(index + 1) % VISIBILITY_CYCLE.length];
}

interface Props extends VisibilityProps {
  transactions?: Record<string, Transaction>;
  workspace?: Pick<Workspace, 'network'> & {
    chainData: Pick<Workspace['chainData'], 'transactions'>;
  };
  removableNodeIds?: readonly string[];
  onRemoveNode?: (id: string) => void;
  visibility?: 'visible' | 'hidden' | 'all' | 'graph';
  onVisibilityChange?: (visibility: 'visible' | 'hidden' | 'all' | 'graph') => void;
  hiddenCount?: number;
  onShowAllHidden?: () => void;
  nodes: GraphNode[];
  /** Rows eligible for batch actions; connected context is never included. */
  batchNodes?: GraphNode[];
  annotations: Record<string, Annotation>;
  filters: GraphFilters;
  onFiltersChange: (filters: GraphFilters) => void;
  onResetFilters?: () => void;
  extraFiltersActive?: boolean;
  selectedId?: string;
  onSelect: (id: string) => void;
  totalCount?: number;
  contextCount?: number;
  contextNodeCount?: number;
  contextPreviewPending?: boolean;
  wallets?: readonly { id: string; name: string }[];
  tags?: readonly { id: string; name: string }[];
  selection?: EntitySelection;
  filtersLinked?: boolean;
  onFiltersLinkedChange?: (linked: boolean) => void;
}

interface EntityRowActions {
  onSelect: Props['onSelect'];
  onSetHidden: Props['onSetHidden'];
  onRemoveNode: Props['onRemoveNode'];
  toggleSelection: EntitySelection['toggle'] | undefined;
}

interface EntityRowProps {
  node: GraphNode;
  annotation?: Annotation;
  transaction?: Transaction;
  workspace?: Pick<Workspace, 'network'> & {
    chainData: Pick<Workspace['chainData'], 'transactions'>;
  };
  selected: boolean;
  hidden: boolean;
  canSetHidden: boolean;
  canRemove: boolean;
  batchMode: boolean;
  batchSelected: boolean;
  actions: RefObject<EntityRowActions>;
}

const EntityRow = memo(function EntityRow({
  node,
  annotation,
  transaction,
  workspace,
  selected,
  hidden,
  canSetHidden,
  canRemove,
  batchMode,
  batchSelected,
  actions,
}: EntityRowProps) {
  const KindIcon = TYPE_ICON[node.kind];
  const status = transaction ? transactionStatus(transaction) : undefined;
  return (
    <div
      className={`entity-list-entry ${hidden ? 'is-hidden' : ''} ${canSetHidden ? 'has-visibility' : ''} ${canRemove ? 'has-removal' : ''} ${batchSelected ? 'is-batch-selected' : ''}`}
    >
      {batchMode && (
        <SelectionCheckbox
          id={node.id}
          label={node.label}
          checked={batchSelected}
          onToggle={(id) => actions.current.toggleSelection?.(id)}
        />
      )}
      <div
        className={`entity-row ${selected ? 'selected' : ''}`}
        data-testid="entity-row"
        role="button"
        tabIndex={0}
        aria-pressed={selected}
        onClick={(event) => {
          if (actions.current.toggleSelection && (event.ctrlKey || event.metaKey))
            actions.current.toggleSelection(node.id);
          else actions.current.onSelect(node.id);
        }}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          if (actions.current.toggleSelection && (event.ctrlKey || event.metaKey))
            actions.current.toggleSelection(node.id);
          else actions.current.onSelect(node.id);
        }}
        title={node.id}
      >
        <span className="entity-row-header">
          <KindIcon size={12} className={`entity-row-icon ${node.kind}`} />
          {annotation?.bookmarked && (
            <Bookmark size={12} className="entity-row-bookmark" aria-label="Bookmarked" />
          )}
          <span className="entity-row-title">
            <strong>
              <ResponsiveIdentifier value={node.id} preferFull />
            </strong>
            {transaction && (
              <small className="entity-row-io">
                {transaction.vin.length}/{transaction.vout.length}
              </small>
            )}
          </span>
        </span>
        <span className="entity-row-lower">
          <span className="entity-row-body">
            {annotation?.label && (
              <small className="entity-row-label">
                {annotation!.icon ? `${annotation!.icon} ` : ''}
                {annotation!.label}
              </small>
            )}
            <span className="entity-row-amount-line">
              <Amount as="small" className="entity-row-amount" value={node.value} />
            </span>
            {transaction && workspace && (
              <span className="entity-row-fee">
                <TransactionFeeLabel transaction={transaction} workspace={workspace} />
              </span>
            )}
            {transaction && status && (
              <span className="entity-row-metadata">
                <small className="entity-chain-status" title={status.title}>
                  {status.label}
                </small>
                <span className="entity-row-time">
                  <TransactionTimestamp transaction={transaction} />
                </span>
              </span>
            )}
          </span>
          <span className="entity-row-actions">
            {canSetHidden && (
              <button
                type="button"
                className="icon-button entity-row-restore"
                aria-label={`${hidden ? 'Show' : 'Hide'} ${node.label} ${hidden ? 'in' : 'from'} graph`}
                title={hidden ? 'Show entity in graph' : 'Hide entity from graph'}
                onClick={(event) => {
                  event.stopPropagation();
                  actions.current.onSetHidden?.([node.id], !hidden);
                }}
              >
                {hidden ? <Eye size={14} /> : <EyeOff size={14} />}
              </button>
            )}
            {canRemove && (
              <button
                type="button"
                className="icon-button danger entity-row-remove"
                aria-label={
                  node.kind === 'address'
                    ? `Stop watching ${node.label}`
                    : `Remove ${node.label} from workspace`
                }
                title={
                  node.kind === 'address'
                    ? 'Stop watching address'
                    : 'Remove transaction from workspace'
                }
                onClick={(event) => {
                  event.stopPropagation();
                  actions.current.onRemoveNode?.(node.id);
                }}
              >
                <Trash2 size={14} />
              </button>
            )}
          </span>
        </span>
      </div>
    </div>
  );
});

export default function EntityBrowser({
  nodes,
  batchNodes,
  annotations,
  filters,
  onFiltersChange,
  onResetFilters,
  extraFiltersActive = false,
  selectedId,
  onSelect,
  totalCount,
  contextCount = 0,
  contextNodeCount,
  contextPreviewPending,
  hiddenNodeIds = [],
  transactions = {},
  workspace,
  removableNodeIds = [],
  onRemoveNode,
  onSetHidden,
  visibility = 'graph',
  onVisibilityChange,
  hiddenCount = 0,
  onShowAllHidden,
  wallets = [],
  tags = [],
  selection,
  filtersLinked = true,
  onFiltersLinkedChange,
}: Props) {
  const loadedCount = totalCount ?? nodes.length;
  // Rows read actions only from event handlers. Refresh after commit so new
  // parent callbacks do not invalidate every row or retain stale selection logic.
  const rowActions = useRef<EntityRowActions>({
    onSelect,
    onSetHidden,
    onRemoveNode,
    toggleSelection: filtersLinked ? selection?.toggle : undefined,
  });
  useLayoutEffect(() => {
    rowActions.current = {
      onSelect,
      onSetHidden,
      onRemoveNode,
      toggleSelection: filtersLinked ? selection?.toggle : undefined,
    };
  });
  const network = workspace?.network;
  const evidenceTransactions = workspace?.chainData.transactions;
  // A saved view change is not new fee evidence. Output/address rows need none.
  const rowWorkspace = useMemo(
    () =>
      network && evidenceTransactions
        ? { network, chainData: { transactions: evidenceTransactions } }
        : undefined,
    [network, evidenceTransactions],
  );
  const removable = useMemo(() => new Set(removableNodeIds), [removableNodeIds]);
  const hidden = useMemo(() => new Set(hiddenNodeIds), [hiddenNodeIds]);
  const [sort, setSort] = useState<EntitySort>('graph');
  const [pageSize, setPageSize] = useState(50);
  const [page, setPage] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const sorted = useMemo(() => sortEntities(nodes, sort), [nodes, sort]);
  const pageCount = Math.max(1, Math.ceil(sorted.length / pageSize));
  const activePage = Math.min(page, pageCount - 1);
  const first = activePage * pageSize;
  const filterKey = JSON.stringify(filters);
  const error = valueFilterError(filters);
  const patch = (change: Partial<GraphFilters>) => onFiltersChange({ ...filters, ...change });
  // Adjusting during render rather than in an effect: a page of the old results
  // says nothing about the new ones and can be past their end, so paging resets
  // in the same pass that changes them.
  const listing = `${filterKey}|${sort}|${pageSize}|${visibility}`;
  const [shownListing, setShownListing] = useState(listing);
  if (shownListing !== listing) {
    setShownListing(listing);
    setPage(0);
  }
  useEffect(() => {
    listRef.current?.scrollTo({ top: 0 });
  }, [activePage, filterKey, sort, visibility]);
  const showSelectedPage = useEffectEvent(() => {
    if (!selectedId) return;
    const index = sorted.findIndex((node) => node.id === selectedId);
    if (index >= 0) setPage(Math.floor(index / pageSize));
  });
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- Follows an explicit selection change without undoing the page the user just turned to.
    showSelectedPage();
    // Follow explicit selection changes without undoing the user's next-page action.
  }, [selectedId]);
  const activeFilters = hasActiveFilters(filters) || extraFiltersActive;
  const selectable = batchNodes ?? nodes;
  const excludedContext = nodes.length - selectable.length;
  return (
    <div className="entity-browser" aria-busy={contextPreviewPending}>
      <div className="entity-filters">
        <input
          data-testid="entity-filter-query"
          aria-label={filtersLinked ? 'Filter graph entities' : 'Filter entities in the list'}
          type="search"
          placeholder="Search labels, IDs, notes…"
          value={filters.query ?? ''}
          onChange={(event) => patch({ query: event.target.value })}
        />
        <div className="entity-icon-row">
          <div className="entity-type-toggle" role="group" aria-label="Filter by entity type">
            {TYPE_FILTERS.map(({ value, label, Icon }) => {
              const active = filters.kind === value;
              return (
                <button
                  key={value}
                  type="button"
                  data-testid={`entity-type-filter-${value}`}
                  className={`entity-icon-toggle entity-type-${value} ${active ? 'active' : ''}`}
                  aria-pressed={active}
                  aria-label={label}
                  title={
                    active
                      ? `Showing ${label.toLowerCase()} only. Click to show all types.`
                      : `Show ${label.toLowerCase()} only`
                  }
                  onClick={() => patch({ kind: active ? 'all' : value })}
                >
                  <Icon size={13} />
                </button>
              );
            })}
          </div>
          {onVisibilityChange &&
            (() => {
              const meta =
                visibility === 'graph' && !filtersLinked
                  ? {
                      ...VISIBILITY_META.graph,
                      label: 'Not hidden',
                      hint: 'Show entities that are not hidden.',
                    }
                  : VISIBILITY_META[visibility];
              return (
                <button
                  type="button"
                  data-testid="entity-visibility-toggle"
                  className={`entity-icon-toggle entity-visibility-toggle ${visibility !== 'graph' && visibility !== 'visible' ? 'active' : ''}`}
                  title={`${meta.hint} Click to cycle visibility.`}
                  aria-label={`Entity visibility: ${meta.label}. Click to cycle.`}
                  onClick={() => onVisibilityChange(nextVisibility(visibility))}
                >
                  <meta.Icon size={13} />
                  <span>{meta.label}</span>
                  {hiddenCount > 0 && visibility !== 'hidden' && (
                    <span className="entity-visibility-badge">{hiddenCount}</span>
                  )}
                </button>
              );
            })()}
        </div>
        <div className="entity-filter-actions">
          <GraphFilterButton
            triggerLabel="More filters"
            className="entity-more-filters"
            filters={filters}
            onChange={onFiltersChange}
            onReset={onResetFilters}
            extraFiltersActive={extraFiltersActive}
            title={
              filtersLinked
                ? 'Filter the graph and entity list'
                : 'Filter entities in this list only'
            }
            wallets={wallets}
            tags={tags}
          />
          {selection && (
            <button
              type="button"
              className={`selection-mode-toggle ${selection.mode ? 'active' : ''}`}
              aria-pressed={selection.mode}
              disabled={!filtersLinked}
              title={
                filtersLinked
                  ? 'Show checkboxes for choosing several entities. Single click still inspects an entity.'
                  : 'Link filters to the graph to select entities from this panel.'
              }
              onClick={() => selection.setMode(!selection.mode)}
            >
              <CheckSquare size={13} /> Select
            </button>
          )}
          {onFiltersLinkedChange && (
            <button
              type="button"
              className={`entity-filter-link ${filtersLinked ? 'active' : ''}`}
              aria-label={
                filtersLinked ? 'Unlink entity filters from graph' : 'Link entity filters to graph'
              }
              aria-pressed={filtersLinked}
              title={
                filtersLinked
                  ? 'Entity filters are linked to the graph. Click to filter this list only.'
                  : 'Entity filters are local to this list. Click to follow the graph filters.'
              }
              onClick={() => onFiltersLinkedChange(!filtersLinked)}
            >
              {filtersLinked ? <Link2 size={14} /> : <Link2Off size={14} />}
            </button>
          )}
        </div>
        {activeFilters && (
          <button
            type="button"
            className="entity-clear-filters"
            onClick={() => (onResetFilters ? onResetFilters() : onFiltersChange({}))}
            aria-label={filtersLinked ? 'Clear entity and graph filters' : 'Clear entity filters'}
          >
            <X size={12} /> Clear filters
          </button>
        )}
        {filtersLinked && selection?.mode && (
          <div className="entity-selection-bar">
            {selectable.length > 0 && (
              <button
                type="button"
                className="entity-selection-primary"
                aria-label={`Select all (${selectable.length.toLocaleString()})`}
                disabled={contextPreviewPending}
                title={
                  excludedContext > 0
                    ? `Replace the selection with these matches. ${excludedContext.toLocaleString()} connected context entities are excluded.`
                    : 'Replace the selection with the entities listed here.'
                }
                onClick={() => {
                  if (!contextPreviewPending) selection.replace(selectable.map((node) => node.id));
                }}
              >
                Select all ({selectable.length.toLocaleString()})
              </button>
            )}
            {excludedContext > 0 && (
              <span>
                {excludedContext.toLocaleString()} context{' '}
                {excludedContext === 1 ? 'entity' : 'entities'} excluded
              </span>
            )}
            {selection.count > 0 && (
              <button type="button" onClick={selection.clear}>
                Clear ({selection.count.toLocaleString()})
              </button>
            )}
          </div>
        )}
        {error && (
          <p className="entity-filter-error" role="alert">
            {error}
          </p>
        )}
        {(visibility === 'visible' || visibility === 'graph') && (
          <GraphConnectionsAction
            filters={filters}
            onChange={onFiltersChange}
            extraNodeCount={contextNodeCount}
            pending={contextPreviewPending}
          />
        )}
        <div className="entity-result-count" tabIndex={-1}>
          <span role="status">
            {contextPreviewPending
              ? 'Filtering…'
              : `${nodes.length.toLocaleString()} ${visibility === 'graph' && filtersLinked ? 'on graph' : 'matches'} / ${loadedCount.toLocaleString()} loaded`}
          </span>
          <div className="entity-result-actions">
            <EntitySortButton sort={sort} onChange={setSort} />
          </div>
        </div>
        {visibility === 'hidden' && hiddenCount > 0 && onShowAllHidden && (
          <button type="button" className="text-button entity-show-all" onClick={onShowAllHidden}>
            <Eye size={12} /> Show all {hiddenCount} hidden entities
          </button>
        )}
        {contextCount > 0 && (
          <p className="entity-context-note">
            Canvas also shows {contextCount.toLocaleString()} connected context entities that do not
            match these filters.
          </p>
        )}
        {filters.focus && (
          <p className="entity-context-note">
            Limited to {filters.focus.hops} graph {filters.focus.hops === 1 ? 'hop' : 'hops'} from
            the focused entity.
          </p>
        )}
        {filters.includeIds && (
          <p className="entity-context-note">
            Limited to the isolated finding. Clear filters to return.
          </p>
        )}
      </div>
      <div
        ref={listRef}
        className="entity-list"
        data-testid="entity-list"
        aria-label={filtersLinked ? 'Matching graph entities' : 'Matching entities'}
      >
        {sorted.slice(first, first + pageSize).map((node) => (
          <EntityRow
            key={node.id}
            node={node}
            annotation={annotations[node.id]}
            transaction={node.kind === 'transaction' ? transactions[node.txid ?? ''] : undefined}
            workspace={node.kind === 'transaction' ? rowWorkspace : undefined}
            selected={selectedId === node.id}
            hidden={hidden.has(node.id)}
            canSetHidden={!!onSetHidden}
            canRemove={removable.has(node.id) && !!onRemoveNode}
            batchMode={filtersLinked && !!selection?.mode}
            batchSelected={filtersLinked && !!selection?.has(node.id)}
            actions={rowActions}
          />
        ))}
        {!nodes.length && (
          <p className="empty-panel">
            {loadedCount
              ? 'No matching entities. Adjust or clear the filters.'
              : 'Load a wallet, address, transaction or example to begin.'}
          </p>
        )}
      </div>
      <div className="entity-pagination">
        <div>
          <span>
            {nodes.length
              ? `${first + 1}–${Math.min(first + pageSize, nodes.length)} of ${nodes.length.toLocaleString()}`
              : '0 results'}
          </span>
          <label>
            Per page
            <select
              aria-label="Entities per page"
              value={pageSize}
              onChange={(event) => setPageSize(Number(event.target.value))}
            >
              <option value={25}>25</option>
              <option value={50}>50</option>
              <option value={100}>100</option>
            </select>
          </label>
        </div>
        <nav aria-label="Entity pages">
          <button
            type="button"
            aria-label="Previous entity page"
            disabled={activePage === 0}
            onClick={() => setPage(activePage - 1)}
          >
            <ChevronLeft size={14} />
          </button>
          <span>
            Page {activePage + 1} / {pageCount}
          </span>
          <button
            type="button"
            aria-label="Next entity page"
            disabled={activePage + 1 >= pageCount}
            onClick={() => setPage(activePage + 1)}
          >
            <ChevronRight size={14} />
          </button>
        </nav>
      </div>
    </div>
  );
}
