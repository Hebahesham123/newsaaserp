'use client';

import { useMemo, useState, useTransition } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { toast } from 'sonner';
import { GripVertical, Search } from 'lucide-react';
import { Button, Input } from '@/components/ui';
import { Dialog } from '@/components/ui/dialog';
import { EMPTY_STATE } from '@/lib/forms';
import { cn } from '@/lib/utils';
import { saveColumnPreference, resetColumnPreference } from './preferences';

/**
 * §6 Customize Columns.
 *
 * The list is what the server decided this person may see, so a column their
 * role forbids is absent rather than disabled — the brief is specific that it
 * should not appear here at all, and a greyed-out row still tells you the
 * column exists.
 *
 * Order is the display order. Rows are dragged with plain HTML5 drag-and-drop
 * (no library for one list), and the checked keys are submitted in that order.
 * When a view of the viewer's own is open, Apply also updates that view's
 * columns; on someone else's shared view it drops back to the plain list,
 * because the arrangement on screen is no longer that view.
 */
export function ColumnPicker({
  columns,
  open,
  onClose,
  activeView,
  labels,
}: {
  /** Every permitted column, visible ones first in their current order. */
  columns: { key: string; label: string; checked: boolean }[];
  open: boolean;
  onClose: () => void;
  activeView: { id: string; isMine: boolean } | null;
  labels: {
    customizeColumns: string;
    columnsHint: string;
    apply: string;
    resetToDefault: string;
    search: string;
    drag: string;
  };
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [pending, startTransition] = useTransition();

  const [order, setOrder] = useState(() => columns.map((column) => column.key));
  const [checked, setChecked] = useState(
    () => new Set(columns.filter((column) => column.checked).map((column) => column.key)),
  );
  const [query, setQuery] = useState('');
  const [dragging, setDragging] = useState<string | null>(null);

  const labelFor = useMemo(() => new Map(columns.map((column) => [column.key, column.label])), [columns]);
  const term = query.trim().toLowerCase();
  const shown = term ? order.filter((key) => labelFor.get(key)?.toLowerCase().includes(term)) : order;

  const leaveForeignView = () => {
    if (activeView && !activeView.isMine) {
      const next = new URLSearchParams(params.toString());
      next.delete('view');
      router.push(next.toString() ? `${pathname}?${next}` : pathname);
    }
  };

  const submit = () => {
    const formData = new FormData();
    for (const key of order) if (checked.has(key)) formData.append('column', key);
    if (activeView?.isMine) formData.set('viewId', activeView.id);

    startTransition(async () => {
      const result = await saveColumnPreference(EMPTY_STATE, formData);
      if (result.error) toast.error(result.error);
      else {
        toast.success(result.message ?? labels.apply);
        onClose();
        leaveForeignView();
      }
    });
  };

  const reset = () => {
    startTransition(async () => {
      const result = await resetColumnPreference();
      if (result.error) toast.error(result.error);
      else {
        toast.success(result.message ?? labels.resetToDefault);
        onClose();
        leaveForeignView();
      }
    });
  };

  const moveBefore = (source: string, target: string) => {
    if (source === target) return;
    setOrder((current) => {
      const next = current.filter((key) => key !== source);
      next.splice(next.indexOf(target), 0, source);
      return next;
    });
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={labels.customizeColumns}
      description={labels.columnsHint}
      size="sm"
      footer={
        <>
          <Button type="button" variant="ghost" size="sm" onClick={reset} disabled={pending} className="me-auto">
            {labels.resetToDefault}
          </Button>
          <Button type="button" size="sm" onClick={submit} disabled={pending || checked.size === 0}>
            {labels.apply}
          </Button>
        </>
      }
    >
      <div className="relative mb-2">
        <Search
          className="pointer-events-none absolute top-1/2 size-3.5 -translate-y-1/2 text-ink-subtle"
          style={{ insetInlineStart: '0.75rem' }}
          aria-hidden
        />
        <Input
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
          placeholder={labels.search}
          className="ps-8 text-sm"
        />
      </div>

      <ul className="space-y-0.5">
        {shown.map((key) => (
          <li
            key={key}
            draggable={!term}
            onDragStart={(event) => {
              setDragging(key);
              event.dataTransfer.effectAllowed = 'move';
            }}
            onDragOver={(event) => {
              event.preventDefault();
              if (dragging) moveBefore(dragging, key);
            }}
            onDragEnd={() => setDragging(null)}
            className={cn(
              'flex items-center gap-2.5 rounded-lg px-2 py-1.5 text-sm transition-colors hover:bg-surface-muted',
              dragging === key && 'opacity-50',
            )}
          >
            <input
              type="checkbox"
              checked={checked.has(key)}
              onChange={(event) => {
                const isChecked = event.currentTarget.checked;
                setChecked((current) => {
                  const next = new Set(current);
                  if (isChecked) next.add(key);
                  else next.delete(key);
                  return next;
                });
              }}
              className="size-4 rounded border-border"
              aria-label={labelFor.get(key)}
            />
            <span className="flex-1 text-ink">{labelFor.get(key)}</span>
            {!term ? (
              <GripVertical className="size-4 cursor-grab text-ink-subtle" aria-label={labels.drag} />
            ) : null}
          </li>
        ))}
      </ul>
    </Dialog>
  );
}
