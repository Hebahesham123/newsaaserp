'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { cn } from '@/lib/utils';

/**
 * A button that opens a floating panel, closed by Escape or a click outside.
 *
 * Local to the orders screen: the toolbar here needs four of these (views,
 * filter builder, date range, "…" menu) and nothing else in the app does yet.
 * `children` may be a function so a panel can close itself after acting.
 */
export function Popover({
  trigger,
  children,
  align = 'start',
  className,
  panelClassName,
  open: controlledOpen,
  onOpenChange,
}: {
  trigger: (props: { open: boolean; toggle: () => void }) => ReactNode;
  children: ReactNode | ((close: () => void) => ReactNode);
  align?: 'start' | 'end';
  className?: string;
  panelClassName?: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const [uncontrolled, setUncontrolled] = useState(false);
  const open = controlledOpen ?? uncontrolled;
  const ref = useRef<HTMLDivElement>(null);

  const setOpen = (next: boolean) => {
    if (onOpenChange) onOpenChange(next);
    if (controlledOpen === undefined) setUncontrolled(next);
  };

  // Kept in a ref so the listeners below never capture a stale setter.
  const setOpenRef = useRef(setOpen);
  useEffect(() => {
    setOpenRef.current = setOpen;
  });

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) setOpenRef.current(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpenRef.current(false);
    };
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const close = () => setOpen(false);

  return (
    <div ref={ref} className={cn('relative', className)}>
      {trigger({ open, toggle: () => setOpen(!open) })}
      {open ? (
        <div
          className={cn(
            'animate-panel-in absolute top-full z-40 mt-1.5 rounded-card border border-border bg-surface shadow-lg',
            align === 'end' ? 'end-0' : 'start-0',
            panelClassName,
          )}
        >
          {typeof children === 'function' ? children(close) : children}
        </div>
      ) : null}
    </div>
  );
}

/** One row of a menu panel. */
export function MenuItem({
  icon,
  children,
  onClick,
  danger,
  trailing,
  active,
}: {
  icon?: ReactNode;
  children: ReactNode;
  onClick?: () => void;
  danger?: boolean;
  trailing?: ReactNode;
  active?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-start text-sm transition-colors hover:bg-surface-muted',
        danger ? 'text-danger' : 'text-ink',
        active && 'bg-surface-muted font-medium',
      )}
    >
      {icon ? <span className="text-ink-subtle [&>svg]:size-4">{icon}</span> : null}
      <span className="flex-1">{children}</span>
      {trailing}
    </button>
  );
}
