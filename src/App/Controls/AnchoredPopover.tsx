import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { useDialogFocus } from './useDialogFocus';
import './anchored-popover.css';

function readViewport() {
  return {
    width: window.visualViewport?.width ?? window.innerWidth,
    height: window.visualViewport?.height ?? window.innerHeight,
    top: window.visualViewport?.offsetTop ?? 0,
    left: window.visualViewport?.offsetLeft ?? 0,
  };
}

/** Small anchored dialog shared by the filter and batch editors.
 * Focus moves inside, Escape and outside pointer input close it, and the
 * trigger regains focus through useDialogFocus.
 */
export function AnchoredPopover({
  id,
  anchor,
  title,
  headingAccessory,
  width = 300,
  className = '',
  onClose,
  children,
}: {
  id: string;
  anchor: HTMLElement;
  title: string;
  headingAccessory?: ReactNode;
  width?: number;
  className?: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useDialogFocus(onClose);
  const [viewport, setViewport] = useState(readViewport);
  useEffect(() => {
    let frame = 0;
    const update = () => setViewport(readViewport());
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(update);
    };
    window.addEventListener('resize', schedule);
    window.visualViewport?.addEventListener('resize', schedule);
    window.visualViewport?.addEventListener('scroll', schedule, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', schedule);
      window.visualViewport?.removeEventListener('resize', schedule);
      window.visualViewport?.removeEventListener('scroll', schedule);
    };
  }, []);
  const rect = anchor.getBoundingClientRect();
  const shown = Math.min(width, viewport.width - 24);
  const left = Math.max(
    viewport.left + 12,
    Math.min(rect.left, viewport.left + viewport.width - shown - 12),
  );
  // A trigger low in the viewport, such as the floating selection toolbar, opens
  // upward so its actions stay reachable instead of being clipped off-screen.
  const openUp = rect.top - viewport.top > viewport.height * 0.55;
  const visibleBottom = viewport.top + viewport.height - 12;
  const upwardEdge = Math.min(rect.top - 6, visibleBottom);
  const position = openUp
    ? {
        bottom: window.innerHeight - upwardEdge,
        maxHeight: Math.max(0, upwardEdge - viewport.top - 12),
      }
    : (() => {
        const top = Math.max(
          viewport.top + 12,
          Math.min(rect.bottom + 6, viewport.top + viewport.height - 220),
        );
        return { top, maxHeight: Math.max(0, visibleBottom - top) };
      })();
  return createPortal(
    <div
      className="anchored-popover-backdrop"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        id={id}
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`anchored-popover ${className}`}
        style={{ left, width: shown, ...position }}
      >
        <div className="anchored-popover-heading">
          <div className="anchored-popover-title">
            <strong>{title}</strong>
            {headingAccessory}
          </div>
          <button
            type="button"
            className="icon-button"
            aria-label={`Close ${title.toLowerCase()}`}
            onClick={onClose}
          >
            <X size={15} />
          </button>
        </div>
        <div className="anchored-popover-body">{children}</div>
      </div>
    </div>,
    document.body,
  );
}
