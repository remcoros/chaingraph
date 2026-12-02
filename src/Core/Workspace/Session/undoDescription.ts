import type { Annotation } from '../Annotations/annotations';
import type { Workspace } from '../workspace';

const fallback = 'Edit workspace';
import { emptyAnnotation } from '../Annotations/emptyAnnotation';

function changedKeys<T extends object>(before: T, after: T): Set<keyof T> {
  return new Set(
    [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
      (key) => before[key as keyof T] !== after[key as keyof T],
    ) as (keyof T)[],
  );
}

function difference(before: readonly string[], after: readonly string[]) {
  const oldIds = new Set(before);
  const newIds = new Set(after);
  return {
    added: [...newIds].filter((id) => !oldIds.has(id)),
    removed: [...oldIds].filter((id) => !newIds.has(id)),
  };
}

function counted(verb: string, count: number, noun: string) {
  return `${verb} ${count === 1 ? '' : `${count} `}${noun}${count === 1 ? '' : 's'}`;
}

function membershipDescription(before: readonly string[], after: readonly string[]) {
  const { added, removed } = difference(before, after);
  if (!added.length && !removed.length) return;
  if (added.length && removed.length) return 'Change view';
  const ids = added.length ? added : removed;
  let noun = 'node';
  if (ids.every((id) => id.startsWith('out:'))) noun = 'output';
  else if (ids.every((id) => id.startsWith('tx:'))) noun = 'transaction';
  else if (ids.every((id) => id.startsWith('addr:'))) noun = 'address';
  // Addresses have a different plural from the other graph entities.
  if (noun === 'address' && ids.length > 1)
    return `${added.length ? 'Add' : 'Remove'} ${ids.length} addresses`;
  return counted(added.length ? 'Add' : 'Remove', ids.length, noun);
}

function annotationDescription(
  before: Workspace['annotations']['entities'],
  after: Workspace['annotations']['entities'],
) {
  const fields = new Set<keyof Annotation>();
  const bookmarks = new Set<boolean>();
  let count = 0;
  for (const id of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (before[id] === after[id]) continue;
    const oldValue = before[id] ?? emptyAnnotation;
    const newValue = after[id] ?? emptyAnnotation;
    const changed = changedKeys(oldValue, newValue);
    if (changed.size) count++;
    for (const key of changed) {
      fields.add(key);
      if (key === 'bookmarked') bookmarks.add(newValue.bookmarked);
    }
  }
  if (!fields.size) return;
  if (fields.size > 1) return 'Edit annotations';
  if (fields.has('label')) return counted('Change', count, 'label');
  if (fields.has('icon')) return counted('Change', count, 'icon');
  if (fields.has('note')) return counted('Edit', count, 'note');
  if (bookmarks.size !== 1) return 'Edit annotations';
  return counted(bookmarks.has(true) ? 'Add' : 'Remove', count, 'bookmark');
}

/** Describe the action stored with an undo snapshot, without retaining its metadata.
 * Compare only changed collections and their shallow records. Unknown or mixed
 * changes deliberately use a broad label rather than claiming a narrower action.
 */
export function describeWorkspaceChange(before: Workspace, after: Workspace): string {
  const keys = new Set<string>(changedKeys(before, after));
  for (const group of ['chainData', 'annotations', 'wallets', 'analysis'] as const)
    keys.delete(group);
  const fields = (workspace: Workspace) => ({
    ...workspace.chainData,
    annotations: workspace.annotations.entities,
    tags: workspace.annotations.tags,
    wallets: workspace.wallets.definitions,
    walletReviews: workspace.wallets.reviews,
    findings: workspace.analysis.findings,
  });
  for (const field of changedKeys(fields(before), fields(after))) keys.add(field);
  const labels: string[] = [];
  const consume = (key: string, description?: string) => {
    keys.delete(key);
    if (description) labels.push(description);
  };
  if (keys.has('name')) consume('name', 'Rename workspace');
  if (keys.has('description')) consume('description', 'Edit workspace description');
  if (keys.has('annotations'))
    consume(
      'annotations',
      annotationDescription(before.annotations.entities, after.annotations.entities),
    );

  if (keys.has('tags')) {
    const oldTags = new Map((before.annotations.tags ?? []).map((tag) => [tag.id, tag]));
    const newTags = new Map((after.annotations.tags ?? []).map((tag) => [tag.id, tag]));
    const { added, removed } = difference([...oldTags.keys()], [...newTags.keys()]);
    const edited = [...newTags].flatMap(([id, tag]) => {
      const oldTag = oldTags.get(id);
      if (!oldTag || oldTag === tag) return [];
      const fields = changedKeys(oldTag, tag);
      const members = fields.has('nodeIds') ? difference(oldTag.nodeIds, tag.nodeIds) : undefined;
      if (members && !members.added.length && !members.removed.length) fields.delete('nodeIds');
      return fields.size ? [{ fields, members }] : [];
    });
    let tagLabel: string | undefined;
    if (added.length && !removed.length && !edited.length)
      tagLabel = counted('Add', added.length, 'tag');
    else if (removed.length && !added.length && !edited.length)
      tagLabel = counted('Remove', removed.length, 'tag');
    else if (edited.length === 1 && !added.length && !removed.length) {
      const { fields, members } = edited[0];
      tagLabel = 'Edit tag';
      if (members && fields.size === 1 && fields.has('nodeIds')) {
        if (members.added.length && members.removed.length) tagLabel = 'Change tags';
        else tagLabel = members.added.length ? 'Assign tag' : 'Unassign tag';
      }
    } else if (added.length || removed.length || edited.length) tagLabel = 'Change tags';
    consume('tags', tagLabel);
  }

  if (keys.has('wallets')) {
    const oldWallets = new Map(before.wallets.definitions.map((wallet) => [wallet.id, wallet]));
    const newWallets = new Map(after.wallets.definitions.map((wallet) => [wallet.id, wallet]));
    const { added, removed } = difference([...oldWallets.keys()], [...newWallets.keys()]);
    const edits = [...newWallets]
      .flatMap(([id, wallet]) => {
        const oldWallet = oldWallets.get(id);
        return oldWallet && oldWallet !== wallet ? [changedKeys(oldWallet, wallet)] : [];
      })
      .filter((fields) => fields.size);
    let walletLabel: string | undefined;
    if (added.length && !removed.length && !edits.length)
      walletLabel = counted('Add', added.length, 'wallet');
    else if (removed.length && !added.length && !edits.length)
      walletLabel = counted('Remove', removed.length, 'wallet');
    else if (
      !added.length &&
      !removed.length &&
      edits.length &&
      edits.every((fields) => fields.size === 1 && fields.has('name'))
    )
      walletLabel = counted('Rename', edits.length, 'wallet');
    else if (edits.length || added.length || removed.length) walletLabel = fallback;
    consume('wallets', walletLabel);
  }

  if (keys.has('findings')) {
    const oldFindings = new Map(before.analysis.findings.map((finding) => [finding.id, finding]));
    const sameIds =
      before.analysis.findings.length === after.analysis.findings.length &&
      after.analysis.findings.every((finding) => oldFindings.has(finding.id));
    const changed = after.analysis.findings.filter((finding) => {
      const oldFinding = oldFindings.get(finding.id);
      if (!oldFinding) return true;
      const fields = changedKeys(oldFinding, finding);
      fields.delete('stale');
      return fields.size > 0;
    });
    const exclusionOnly =
      sameIds &&
      changed.length &&
      changed.every((finding) => {
        const fields = changedKeys(oldFindings.get(finding.id)!, finding);
        fields.delete('stale');
        return fields.size === 1 && fields.has('excluded');
      });
    let findingsLabel: string | undefined;
    if (exclusionOnly) {
      if (changed.every((finding) => finding.excluded))
        findingsLabel = counted('Exclude', changed.length, 'finding');
      else if (changed.every((finding) => !finding.excluded))
        findingsLabel = counted('Restore', changed.length, 'finding');
      else findingsLabel = 'Edit findings';
    } else if (changed.length || !sameIds) findingsLabel = 'Run analysis';
    consume('findings', findingsLabel);
  }

  if (keys.has('transactions')) {
    const { added, removed } = difference(
      Object.keys(before.chainData.transactions),
      Object.keys(after.chainData.transactions),
    );
    const changedExisting = Object.keys(after.chainData.transactions).some(
      (id) =>
        before.chainData.transactions[id] &&
        before.chainData.transactions[id] !== after.chainData.transactions[id],
    );
    let label: string | undefined;
    if (changedExisting || (added.length && removed.length)) label = fallback;
    else if (added.length) label = counted('Add', added.length, 'transaction');
    else if (removed.length) label = counted('Remove', removed.length, 'transaction');
    consume('transactions', label);
    if (label && label !== fallback) {
      // Loaded transaction membership also updates its context and graph projection.
      keys.delete('contextTransactionIds');
    }
  }

  if (keys.has('view')) {
    const viewKeys = changedKeys(before.view, after.view);
    let viewLabel: string | undefined;
    if (viewKeys.has('graphNodeIds')) {
      // Undefined membership has legacy semantics; do not invent an empty graph.
      viewLabel =
        before.view.graphNodeIds && after.view.graphNodeIds
          ? membershipDescription(before.view.graphNodeIds, after.view.graphNodeIds)
          : 'Change view';
      viewKeys.delete('graphNodeIds');
    }
    if (viewKeys.has('hiddenNodeIds')) {
      const { added, removed } = difference(
        before.view.hiddenNodeIds ?? [],
        after.view.hiddenNodeIds ?? [],
      );
      if (added.length || removed.length) {
        const visibilityLabel =
          added.length && removed.length
            ? 'Change visibility'
            : counted(added.length ? 'Hide' : 'Show', added.length || removed.length, 'node');
        viewLabel = viewLabel ? 'Change view' : visibilityLabel;
      }
      viewKeys.delete('hiddenNodeIds');
    }
    // Selection and camera snapshots frequently accompany a content edit.
    viewKeys.delete('selectionId');
    viewKeys.delete('graphSnapshot');
    const transactionChange =
      labels.length === 1 && /^(Add|Remove) (\d+ )?transactions?$/.test(labels[0]);
    if (transactionChange) viewKeys.delete('inputContext');
    if (viewKeys.size) viewLabel = 'Change view';
    consume(
      'view',
      transactionChange && !viewKeys.size
        ? undefined
        : (viewLabel ?? (labels.length ? undefined : 'Change view')),
    );
  }
  return !keys.size && labels.length === 1 ? labels[0] : fallback;
}
