'use client';

import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { toast } from 'sonner';
import { FileSpreadsheet, FileText, Search } from 'lucide-react';
import { Badge, Button, Input } from '@/components/ui';
import { Dialog } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';

/**
 * §12 Export Orders — scope, then format, then columns.
 *
 * The wizard only assembles a URL; the export route re-reads the filters,
 * re-checks the permission and intersects the chosen columns with what the
 * role may see. So a column missing from this list cannot be exported by
 * editing the URL either.
 *
 * It opens from the "…" menu and from the bulk "Export" action. The bulk bar
 * lives in a different component, so it asks by dispatching `orders:export`
 * rather than threading state through the page.
 */

export const EXPORT_EVENT = 'orders:export';

type Scope = 'current' | 'all' | 'selected';

export type ExportLabels = {
  title: string;
  scopeHint: string;
  currentView: string;
  currentViewHint: string;
  allMatching: string;
  allMatchingHint: string;
  selected: string;
  selectedHint: string;
  formatTitle: string;
  formatHint: string;
  excel: string;
  excelHint: string;
  csv: string;
  csvHint: string;
  headers: string;
  columnsTitle: string;
  columnsHint: string;
  selectAll: string;
  next: string;
  back: string;
  cancel: string;
  run: string;
  orders: string;
  started: string;
  pickColumns: string;
};

export function requestExport(scope: Scope = 'current') {
  window.dispatchEvent(new CustomEvent(EXPORT_EVENT, { detail: { scope } }));
}

function selectedIds(): string[] {
  return Array.from(document.querySelectorAll<HTMLInputElement>('input[name="orderId"]:checked')).map(
    (box) => box.value,
  );
}

export function ExportWizard({
  pageCount,
  matchingCount,
  page,
  columns,
  locale,
  labels,
}: {
  pageCount: number;
  matchingCount: number;
  page: number;
  /** Every column the role may export, with the ones on screen pre-ticked. */
  columns: { key: string; label: string; visible: boolean }[];
  locale: string;
  labels: ExportLabels;
}) {
  const params = useSearchParams();
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState(1);
  const [scope, setScope] = useState<Scope>('current');
  const [format, setFormat] = useState<'xlsx' | 'csv'>('xlsx');
  const [headers, setHeaders] = useState(true);
  const [ids, setIds] = useState<string[]>([]);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState('');

  useEffect(() => {
    const onRequest = (event: Event) => {
      const detail = (event as CustomEvent<{ scope?: Scope }>).detail;
      const selection = selectedIds();
      setIds(selection);
      setScope(detail?.scope === 'selected' && selection.length > 0 ? 'selected' : 'current');
      setChosen(new Set(columns.filter((column) => column.visible).map((column) => column.key)));
      setStep(1);
      setQuery('');
      setOpen(true);
    };
    window.addEventListener(EXPORT_EVENT, onRequest);
    return () => window.removeEventListener(EXPORT_EVENT, onRequest);
  }, [columns]);

  const number = (value: number) => value.toLocaleString(locale === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB');

  const shown = useMemo(() => {
    const term = query.trim().toLowerCase();
    return term ? columns.filter((column) => column.label.toLowerCase().includes(term)) : columns;
  }, [columns, query]);

  const run = () => {
    if (chosen.size === 0) {
      toast.error(labels.pickColumns);
      return;
    }

    const search = new URLSearchParams();
    for (const key of ['q', 'preset', 'from', 'to', 'dateField', 'sort', 'archived']) {
      const value = params.get(key);
      if (value) search.set(key, value);
    }
    for (const entry of params.getAll('f')) search.append('f', entry);

    search.set('scope', scope);
    if (scope === 'current') search.set('page', String(page));
    if (scope === 'selected') search.set('ids', ids.join(','));
    search.set('format', format);
    search.set('headers', headers ? '1' : '0');
    // In catalogue order, which is also the order on screen for ticked ones.
    search.set('cols', columns.filter((column) => chosen.has(column.key)).map((c) => c.key).join(','));

    // A file download from the route handler, not a page navigation.
    const link = document.createElement('a');
    link.href = `/orders/export?${search}`;
    link.rel = 'noopener';
    document.body.appendChild(link);
    link.click();
    link.remove();
    toast.success(labels.started);
    setOpen(false);
  };

  const scopes: { value: Scope; label: string; hint: string; count: number; disabled?: boolean }[] = [
    { value: 'current', label: labels.currentView, hint: labels.currentViewHint, count: pageCount },
    { value: 'all', label: labels.allMatching, hint: labels.allMatchingHint, count: matchingCount },
    {
      value: 'selected',
      label: labels.selected,
      hint: labels.selectedHint,
      count: ids.length,
      disabled: ids.length === 0,
    },
  ];

  const titles = [labels.scopeHint, labels.formatHint, labels.columnsHint];

  return (
    <Dialog
      open={open}
      onClose={() => setOpen(false)}
      title={step === 1 ? labels.title : step === 2 ? labels.formatTitle : labels.columnsTitle}
      description={titles[step - 1]}
      size={step === 3 ? 'md' : 'sm'}
      footer={
        <>
          {step > 1 ? (
            <Button type="button" variant="ghost" size="sm" onClick={() => setStep(step - 1)} className="me-auto">
              {labels.back}
            </Button>
          ) : (
            <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(false)} className="me-auto">
              {labels.cancel}
            </Button>
          )}
          <span className="text-xs text-ink-subtle tnum">{step} / 3</span>
          {step < 3 ? (
            <Button type="button" size="sm" onClick={() => setStep(step + 1)}>
              {labels.next}
            </Button>
          ) : (
            <Button type="button" size="sm" onClick={run} disabled={chosen.size === 0}>
              {labels.run}
            </Button>
          )}
        </>
      }
    >
      {step === 1 ? (
        <div className="space-y-2">
          {scopes.map((option) => (
            <label
              key={option.value}
              className={cn(
                'flex cursor-pointer items-start gap-3 rounded-lg border p-3 transition-colors',
                scope === option.value ? 'border-brand bg-brand/5' : 'border-border hover:bg-surface-muted',
                option.disabled && 'cursor-not-allowed opacity-50',
              )}
            >
              <input
                type="radio"
                name="scope"
                className="mt-0.5"
                checked={scope === option.value}
                disabled={option.disabled}
                onChange={() => setScope(option.value)}
              />
              <span className="flex-1">
                <span className="block text-sm font-medium text-ink">{option.label}</span>
                <span className="block text-xs text-ink-subtle">{option.hint}</span>
              </span>
              <Badge tone="neutral" className="tnum shrink-0">
                {number(option.count)} {labels.orders}
              </Badge>
            </label>
          ))}
        </div>
      ) : null}

      {step === 2 ? (
        <div className="space-y-2">
          {(
            [
              { value: 'xlsx', label: labels.excel, hint: labels.excelHint, Icon: FileSpreadsheet },
              { value: 'csv', label: labels.csv, hint: labels.csvHint, Icon: FileText },
            ] as const
          ).map(({ value, label, hint, Icon }) => (
            <label
              key={value}
              className={cn(
                'flex cursor-pointer items-center gap-3 rounded-lg border p-3 transition-colors',
                format === value ? 'border-brand bg-brand/5' : 'border-border hover:bg-surface-muted',
              )}
            >
              <input type="radio" name="format" checked={format === value} onChange={() => setFormat(value)} />
              <Icon className={cn('size-6', value === 'xlsx' ? 'text-success' : 'text-ink-subtle')} aria-hidden />
              <span>
                <span className="block text-sm font-medium text-ink">{label}</span>
                <span className="block text-xs text-ink-subtle">{hint}</span>
              </span>
            </label>
          ))}

          <label className="mt-3 flex cursor-pointer items-center justify-between rounded-lg px-1 py-2 text-sm text-ink">
            {labels.headers}
            <input
              type="checkbox"
              checked={headers}
              onChange={(event) => setHeaders(event.currentTarget.checked)}
              className="size-4"
            />
          </label>
        </div>
      ) : null}

      {step === 3 ? (
        <div>
          <div className="mb-3 flex items-center gap-3">
            <div className="relative flex-1">
              <Search
                className="pointer-events-none absolute top-1/2 size-3.5 -translate-y-1/2 text-ink-subtle"
                style={{ insetInlineStart: '0.75rem' }}
                aria-hidden
              />
              <Input
                value={query}
                onChange={(event) => setQuery(event.currentTarget.value)}
                className="ps-8 text-sm"
              />
            </div>
            <label className="flex shrink-0 items-center gap-2 text-sm text-ink">
              <input
                type="checkbox"
                checked={chosen.size === columns.length}
                onChange={(event) =>
                  setChosen(
                    event.currentTarget.checked ? new Set(columns.map((column) => column.key)) : new Set(),
                  )
                }
                className="size-4"
              />
              {labels.selectAll} ({chosen.size}/{columns.length})
            </label>
          </div>

          <div className="grid gap-1 sm:grid-cols-3">
            {shown.map((column) => (
              <label
                key={column.key}
                className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-sm text-ink hover:bg-surface-muted"
              >
                <input
                  type="checkbox"
                  className="size-4"
                  checked={chosen.has(column.key)}
                  onChange={(event) => {
                    const isChecked = event.currentTarget.checked;
                    setChosen((current) => {
                      const next = new Set(current);
                      if (isChecked) next.add(column.key);
                      else next.delete(column.key);
                      return next;
                    });
                  }}
                />
                <span className="truncate">{column.label}</span>
              </label>
            ))}
          </div>
        </div>
      ) : null}
    </Dialog>
  );
}
