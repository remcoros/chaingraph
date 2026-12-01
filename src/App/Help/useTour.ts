import { useEffect, useRef, useState } from 'react';
import { WORKBENCH_TOUR, availableTourSteps } from './steps';
import type { TourStep } from './steps';
import { useWalletTourExample } from './useWalletTourExample';
import type { WalletTourExample } from './useWalletTourExample';

const SEEN_KEY = 'chaingraph.tour.seen';

/** What the workspace offers the tour, which decides the topics worth showing. */
export interface TourSubject {
  workspaceId: string | undefined;
  hasWallets: boolean;
  hasSelection: boolean;
  hasTransactions: boolean;
}

export interface Tour {
  /** The step being previewed, or undefined when no tour is running. */
  step: TourStep | undefined;
  steps: readonly TourStep[];
  activeId: string | undefined;
  /** The workspace has no wallet of its own, so wallet topics preview an example. */
  needsExample: boolean;
  example: WalletTourExample;
  /** Open the tour at its first topic. */
  start: () => void;
  show: (id: string | undefined) => void;
}

/**
 * The guided tour over a workspace. Every value here is presentation: a step
 * previews a view without touching saved workspace state, so callers gate
 * anything that edits or persists on `step` being undefined.
 */
export function useTour(subject: TourSubject): Tour {
  const { workspaceId, hasWallets, hasSelection, hasTransactions } = subject;
  const offered = useRef(false);
  const [visit, setVisit] = useState<{
    workspaceId: string | undefined;
    activeId: string | undefined;
  }>({ workspaceId, activeId: undefined });
  // A topic belongs to one workspace visit; returning must not resume an old tour.
  if (visit.workspaceId !== workspaceId) setVisit({ workspaceId, activeId: undefined });
  const activeId = visit.workspaceId === workspaceId ? visit.activeId : undefined;
  const steps = availableTourSteps(WORKBENCH_TOUR, {
    hasSelection,
    hasTransactions,
    features: [],
  });
  const step =
    activeId === undefined ? undefined : (steps.find((item) => item.id === activeId) ?? steps[0]);
  const needsExample = !!workspaceId && !hasWallets && !!step?.requiresWallet;
  const example = useWalletTourExample(workspaceId, needsExample);

  // Offer the tour once, the first time this browser shows a workspace. Reading
  // and marking the visit is what makes an effect right here; the tour state it
  // opens is a consequence of that external record, not derived from props.
  useEffect(() => {
    if (!workspaceId || offered.current) return;
    offered.current = true;
    try {
      if (localStorage.getItem(SEEN_KEY)) return;
      localStorage.setItem(SEEN_KEY, '1');
    } catch {
      // When storage is unavailable, the current App still remembers the offer.
    }
    // oxlint-disable-next-line react/set-state-in-effect -- Opens the tour after checking and recording the visit in localStorage.
    setVisit({ workspaceId, activeId: WORKBENCH_TOUR[0].id });
  }, [workspaceId]);

  return {
    step,
    steps,
    activeId,
    needsExample,
    example,
    start: () => setVisit({ workspaceId, activeId: WORKBENCH_TOUR[0].id }),
    show: (activeId) => setVisit({ workspaceId, activeId }),
  };
}
