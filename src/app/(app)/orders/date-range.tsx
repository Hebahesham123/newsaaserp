'use client';

import { useMemo, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Calendar, ChevronLeft, ChevronRight, X } from 'lucide-react';
import { Button, Select } from '@/components/ui';
import { cn } from '@/lib/utils';
import { Popover } from './popover';

/**
 * §11 Date Range — presets plus a two-month calendar for a custom range.
 *
 * The range is URL state (`preset`, or `from`+`to`, plus `dateField`), the same
 * as every other filter, so it is saved with a view and survives a reload. The
 * server turns it into an ordinary `between` clause; this component only edits
 * the URL. Dates are handled as plain yyyy-mm-dd strings throughout — mixing in
 * `Date` objects across time zones is how a range quietly loses a day.
 */

type Labels = {
  anyDate: string;
  custom: string;
  clear: string;
  apply: string;
  from: string;
  to: string;
  field: string;
  weekdays: string;
};

const pad = (value: number) => String(value).padStart(2, '0');
const isoOf = (year: number, month: number, day: number) => `${year}-${pad(month + 1)}-${pad(day)}`;

function today(): string {
  const now = new Date();
  return isoOf(now.getFullYear(), now.getMonth(), now.getDate());
}

export function DateRangePicker({
  presets,
  dateFields,
  current,
  locale,
  labels,
}: {
  presets: { value: string; label: string }[];
  dateFields: { value: string; label: string }[];
  /** The resolved range the server applied, for the button label and calendar. */
  current: { field: string; preset: string | null; from: string; to: string } | null;
  locale: string;
  labels: Labels;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();

  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<string>(current?.preset ?? (current ? 'custom' : ''));
  const [field, setField] = useState(current?.field ?? params.get('dateField') ?? 'order_date');
  const [start, setStart] = useState<string | null>(current?.from ?? null);
  const [end, setEnd] = useState<string | null>(current?.to ?? null);

  const initial = (current?.from ?? today()).split('-').map(Number);
  const [cursor, setCursor] = useState({ year: initial[0], month: initial[1] - 1 });

  const intl = locale === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB';
  const formatDay = (iso: string) =>
    new Date(`${iso}T12:00:00`).toLocaleDateString(intl, { day: '2-digit', month: 'short', year: 'numeric' });

  const buttonLabel = current
    ? current.preset
      ? (presets.find((preset) => preset.value === current.preset)?.label ?? current.preset)
      : `${formatDay(current.from)} – ${formatDay(current.to)}`
    : labels.anyDate;

  const navigate = (mutate: (next: URLSearchParams) => void) => {
    const next = new URLSearchParams(params.toString());
    mutate(next);
    next.delete('page');
    const search = next.toString();
    router.push(search ? `${pathname}?${search}` : pathname);
  };

  const applyPreset = (preset: string) => {
    navigate((next) => {
      next.set('preset', preset);
      next.delete('from');
      next.delete('to');
      next.set('dateField', field);
    });
    setOpen(false);
  };

  const applyCustom = () => {
    if (!start) return;
    navigate((next) => {
      next.delete('preset');
      next.set('from', start);
      next.set('to', end ?? start);
      next.set('dateField', field);
    });
    setOpen(false);
  };

  const clear = () => {
    navigate((next) => {
      next.delete('preset');
      next.delete('from');
      next.delete('to');
    });
    setStart(null);
    setEnd(null);
    setMode('');
    setOpen(false);
  };

  const pick = (iso: string) => {
    setMode('custom');
    if (!start || (start && end)) {
      setStart(iso);
      setEnd(null);
    } else if (iso < start) {
      setEnd(start);
      setStart(iso);
    } else {
      setEnd(iso);
    }
  };

  const months = [cursor, nextMonth(cursor)];
  const weekdays = labels.weekdays.split(',');

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      align="end"
      panelClassName="w-[min(44rem,calc(100vw-2rem))] p-0"
      trigger={({ toggle }) => (
        <div className="flex items-center">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={toggle}
            className={cn(current && 'border-brand text-brand')}
          >
            <Calendar className="me-1.5 size-4" aria-hidden />
            {buttonLabel}
          </Button>
          {current ? (
            <button
              type="button"
              onClick={clear}
              className="ms-1 rounded p-1 text-ink-subtle hover:bg-surface-muted hover:text-danger"
              aria-label={labels.clear}
            >
              <X className="size-3.5" aria-hidden />
            </button>
          ) : null}
        </div>
      )}
    >
      <div className="flex flex-col sm:flex-row">
        <div className="space-y-0.5 border-b border-border p-2 sm:w-44 sm:border-b-0 sm:border-e">
          {presets.map((preset) => (
            <button
              key={preset.value}
              type="button"
              onClick={() => applyPreset(preset.value)}
              className={cn(
                'flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-start text-sm hover:bg-surface-muted',
                mode === preset.value ? 'bg-brand/10 font-medium text-brand' : 'text-ink',
              )}
            >
              <Calendar className="size-3.5 text-ink-subtle" aria-hidden />
              {preset.label}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setMode('custom')}
            className={cn(
              'flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-start text-sm hover:bg-surface-muted',
              mode === 'custom' ? 'bg-brand/10 font-medium text-brand' : 'text-ink',
            )}
          >
            <Calendar className="size-3.5 text-ink-subtle" aria-hidden />
            {labels.custom}
          </button>

          <div className="mt-3 border-t border-border pt-3">
            <label className="mb-1 block px-1 text-xs text-ink-subtle">{labels.field}</label>
            <Select value={field} onChange={(event) => setField(event.currentTarget.value)} className="text-xs">
              {dateFields.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </div>
        </div>

        <div className="flex-1 p-3">
          <div className="grid gap-4 sm:grid-cols-2">
            {months.map((month, index) => (
              <MonthGrid
                key={`${month.year}-${month.month}`}
                year={month.year}
                month={month.month}
                intl={intl}
                weekdays={weekdays}
                start={start}
                end={end}
                onPick={pick}
                onPrev={index === 0 ? () => setCursor(prevMonth(cursor)) : undefined}
                onNext={index === months.length - 1 ? () => setCursor(nextMonth(cursor)) : undefined}
              />
            ))}
          </div>

          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3 text-xs text-ink-muted">
            <span className="tnum" dir="ltr">
              {start ? formatDay(start) : '—'} → {end ? formatDay(end) : start ? formatDay(start) : '—'}
            </span>
            <div className="flex gap-2">
              <Button type="button" variant="ghost" size="sm" onClick={clear}>
                {labels.clear}
              </Button>
              <Button type="button" size="sm" onClick={applyCustom} disabled={!start}>
                {labels.apply}
              </Button>
            </div>
          </div>
        </div>
      </div>
    </Popover>
  );
}

function nextMonth({ year, month }: { year: number; month: number }) {
  return month === 11 ? { year: year + 1, month: 0 } : { year, month: month + 1 };
}

function prevMonth({ year, month }: { year: number; month: number }) {
  return month === 0 ? { year: year - 1, month: 11 } : { year, month: month - 1 };
}

function MonthGrid({
  year,
  month,
  intl,
  weekdays,
  start,
  end,
  onPick,
  onPrev,
  onNext,
}: {
  year: number;
  month: number;
  intl: string;
  weekdays: string[];
  start: string | null;
  end: string | null;
  onPick: (iso: string) => void;
  onPrev?: () => void;
  onNext?: () => void;
}) {
  const cells = useMemo(() => {
    const first = new Date(year, month, 1).getDay();
    const days = new Date(year, month + 1, 0).getDate();
    const list: (string | null)[] = Array.from({ length: first }, () => null);
    for (let day = 1; day <= days; day += 1) list.push(isoOf(year, month, day));
    return list;
  }, [year, month]);

  const title = new Date(year, month, 15).toLocaleDateString(intl, { month: 'long', year: 'numeric' });
  const now = today();
  const last = end ?? start;

  return (
    <div>
      <div className="mb-2 flex items-center justify-between">
        <button
          type="button"
          onClick={onPrev}
          className={cn('rounded p-1 hover:bg-surface-muted rtl:rotate-180', !onPrev && 'invisible')}
          aria-label="Previous month"
        >
          <ChevronLeft className="size-4" aria-hidden />
        </button>
        <span className="text-sm font-medium text-ink">{title}</span>
        <button
          type="button"
          onClick={onNext}
          className={cn('rounded p-1 hover:bg-surface-muted rtl:rotate-180', !onNext && 'invisible')}
          aria-label="Next month"
        >
          <ChevronRight className="size-4" aria-hidden />
        </button>
      </div>

      <div className="grid grid-cols-7 gap-y-0.5 text-center text-xs">
        {weekdays.map((day) => (
          <span key={day} className="py-1 text-[10px] text-ink-subtle">
            {day}
          </span>
        ))}
        {cells.map((iso, index) =>
          iso ? (
            <button
              key={iso}
              type="button"
              onClick={() => onPick(iso)}
              className={cn(
                'tnum mx-auto flex size-8 items-center justify-center rounded-lg transition-colors',
                start && last && iso >= start && iso <= last ? 'bg-brand/10 text-brand' : 'text-ink hover:bg-surface-muted',
                (iso === start || iso === last) && 'bg-brand font-semibold text-brand-contrast hover:bg-brand',
                iso === now && iso !== start && iso !== last && 'ring-1 ring-border-strong',
              )}
            >
              {Number(iso.slice(8))}
            </button>
          ) : (
            <span key={`blank-${index}`} />
          ),
        )}
      </div>
    </div>
  );
}
