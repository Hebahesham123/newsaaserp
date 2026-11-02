'use client';

import Form from 'next/form';
import Link from 'next/link';
import type { Route } from 'next';
import { useState } from 'react';
import { CalendarRange, SlidersHorizontal } from 'lucide-react';
import { Button, Card, CardBody, Input, Select } from '@/components/ui';
import {
  DATE_BASES,
  DATE_PRESETS,
  type DashboardFilters,
  type DateBasis,
  type DatePreset,
  type DimensionKey,
} from '@/lib/dashboard-filters';

export type DimensionOption = {
  key: DimensionKey;
  label: string;
  options: { value: string; label: string }[];
};

export type FilterBarLabels = {
  dateRange: string;
  from: string;
  to: string;
  basis: string;
  basisHint: string;
  filters: string;
  apply: string;
  clear: string;
  all: string;
  presets: Record<DatePreset, string>;
  bases: Record<DateBasis, string>;
};

/**
 * The dashboard's date range, date basis and dimension filters.
 *
 * A GET form, so the filters land in the URL: a filtered dashboard can be
 * bookmarked, shared, and reloaded without losing its state. `next/form`
 * turns the submit into a client-side navigation.
 */
export function DashboardFilterBar({
  filters,
  dimensions,
  labels,
  company,
}: {
  filters: DashboardFilters;
  dimensions: DimensionOption[];
  labels: FilterBarLabels;
  company: string | null;
}) {
  const [preset, setPreset] = useState<DatePreset>(filters.preset);
  const activeDims = Object.values(filters.dims).filter(Boolean).length;
  const [showMore, setShowMore] = useState(activeDims > 0);

  const clearHref = (company ? `/?company=${company}` : '/') as Route;

  return (
    <Card className="mb-4">
      <CardBody>
        <Form action="/" className="space-y-3">
          {company ? <input type="hidden" name="company" value={company} /> : null}
          {filters.view !== 'cards' ? <input type="hidden" name="view" value={filters.view} /> : null}
          {filters.edit ? <input type="hidden" name="edit" value="1" /> : null}

          <div className="flex flex-wrap items-end gap-3">
            <label className="block min-w-40">
              <span className="mb-1 flex items-center gap-1.5 text-xs font-medium text-ink-muted">
                <CalendarRange className="size-3.5" aria-hidden />
                {labels.dateRange}
              </span>
              <Select
                name="preset"
                value={preset}
                onChange={(event) => setPreset(event.target.value as DatePreset)}
              >
                {DATE_PRESETS.map((value) => (
                  <option key={value} value={value}>
                    {labels.presets[value]}
                  </option>
                ))}
              </Select>
            </label>

            {preset === 'custom' ? (
              <>
                <label className="block">
                  <span className="mb-1 block text-xs font-medium text-ink-muted">{labels.from}</span>
                  <Input type="date" name="from" defaultValue={filters.from ?? ''} />
                </label>
                <label className="block">
                  <span className="mb-1 block text-xs font-medium text-ink-muted">{labels.to}</span>
                  <Input type="date" name="to" defaultValue={filters.to ?? ''} />
                </label>
              </>
            ) : null}

            <label className="block min-w-52" title={labels.basisHint}>
              <span className="mb-1 block text-xs font-medium text-ink-muted">{labels.basis}</span>
              <Select name="basis" defaultValue={filters.basis}>
                {DATE_BASES.map((value) => (
                  <option key={value} value={value}>
                    {labels.bases[value]}
                  </option>
                ))}
              </Select>
            </label>

            <Button
              type="button"
              variant="secondary"
              onClick={() => setShowMore((value) => !value)}
              aria-expanded={showMore}
            >
              <SlidersHorizontal className="size-4" aria-hidden />
              {labels.filters}
              {activeDims > 0 ? (
                <span className="rounded-full bg-brand px-1.5 text-xs text-brand-contrast">{activeDims}</span>
              ) : null}
            </Button>

            <div className="ms-auto flex gap-2">
              <Link
                href={clearHref}
                className="inline-flex items-center rounded-lg px-3 py-2 text-sm text-ink-muted hover:bg-surface-muted hover:text-ink"
              >
                {labels.clear}
              </Link>
              <Button type="submit">{labels.apply}</Button>
            </div>
          </div>

          {/* Kept in the form even when collapsed, so applying a date change does
              not silently drop the dimension filters already in the URL. */}
          <div className={showMore ? 'grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5' : 'hidden'}>
            {dimensions.map((dimension) => (
              <label key={dimension.key} className="block">
                <span className="mb-1 block text-xs font-medium text-ink-muted">{dimension.label}</span>
                <Select name={dimension.key} defaultValue={filters.dims[dimension.key] ?? ''}>
                  <option value="">{labels.all}</option>
                  {dimension.options.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </Select>
              </label>
            ))}
          </div>
        </Form>
      </CardBody>
    </Card>
  );
}
