import type { ReactNode } from 'react';
import { Check, Minus } from 'lucide-react';
import type { Dictionary } from '@/i18n/dictionaries/en';
import type { FeatureRow, PlanRow } from '@/lib/supabase/database.types';
import { Badge } from '@/components/ui';
import { cellValue, formatMoney, planPrice, type CellValue, type PlanGrid } from '@/lib/plans';
import { cn } from '@/lib/utils';

type Cycle = 'monthly' | 'yearly';

/**
 * Plan cards and the comparison grid, shared by the in-app Plans screen and
 * the public pricing page. Presentational only: whoever renders them decides
 * what each card's action is.
 */

export function CellText({ value, t }: { value: CellValue; t: Dictionary }) {
  switch (value.kind) {
    case 'no':
      return (
        <span className="inline-flex items-center text-ink-subtle" title={t.subscriptions.notIncluded}>
          <Minus className="size-4" aria-hidden />
          <span className="sr-only">{t.subscriptions.notIncluded}</span>
        </span>
      );
    case 'yes':
      return (
        <span className="inline-flex items-center text-brand" title={t.subscriptions.included}>
          <Check className="size-4" aria-hidden />
          <span className="sr-only">{t.subscriptions.included}</span>
        </span>
      );
    case 'addon':
      return <Badge tone="info">{t.subscriptions.addon}</Badge>;
    case 'tier':
      return (
        <Badge tone={value.tier === 'advanced' ? 'brand' : 'neutral'}>
          {value.tier === 'basic'
            ? t.subscriptions.tierBasic
            : value.tier === 'standard'
              ? t.subscriptions.tierStandard
              : t.subscriptions.tierAdvanced}
        </Badge>
      );
    case 'limit':
      return (
        <span className="tnum font-medium text-ink">
          {value.value == null ? t.subscriptions.unlimited : value.value.toLocaleString()}
        </span>
      );
  }
}

function name(row: { name_en: string; name_ar: string }, locale: string) {
  return locale === 'ar' ? row.name_ar : row.name_en;
}

function tagline(plan: PlanRow, locale: string) {
  return (locale === 'ar' ? plan.tagline_ar : plan.tagline_en) ?? plan.description;
}

/** The headline limits shown on a card, read from the grid. */
function cardHighlights(grid: PlanGrid, plan: PlanRow, t: Dictionary, locale: string) {
  const limits = grid.groups.find((group) => group.kind === 'limit')?.features ?? [];
  return limits.map((feature) => {
    const value = cellValue(feature, grid.cell(plan.id, feature.id));
    const amount =
      value.kind === 'limit'
        ? value.value == null
          ? t.subscriptions.unlimited
          : value.value.toLocaleString()
        : value.kind === 'no'
          ? '—'
          : t.subscriptions.included;
    return { key: feature.id, label: name(feature, locale), amount };
  });
}

export function PlanCards({
  grid,
  t,
  locale,
  cycle,
  currentPlanId,
  renderAction,
}: {
  grid: PlanGrid;
  t: Dictionary;
  locale: string;
  cycle: Cycle;
  currentPlanId?: string | null;
  renderAction?: (plan: PlanRow) => ReactNode;
}) {
  return (
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
      {grid.plans.map((plan) => {
        const price = planPrice(plan, cycle);
        const isCurrent = currentPlanId === plan.id;
        return (
          <div
            key={plan.id}
            className={cn(
              'relative flex flex-col rounded-card border bg-surface p-5 shadow-xs',
              plan.is_featured ? 'border-brand ring-1 ring-brand/30' : 'border-border',
              !plan.is_active && 'opacity-70',
            )}
          >
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base font-semibold text-ink">{name(plan, locale)}</h3>
              {plan.is_featured ? <Badge tone="brand">{t.subscriptions.mostPopular}</Badge> : null}
              {isCurrent ? <Badge tone="success">{t.subscriptions.currentPlan}</Badge> : null}
              {!plan.is_active ? <Badge tone="neutral">{t.common.inactive}</Badge> : null}
            </div>
            {tagline(plan, locale) ? (
              <p className="mt-1 text-sm text-ink-muted">{tagline(plan, locale)}</p>
            ) : null}

            <div className="mt-4 flex items-baseline gap-1">
              {price == null ? (
                <span className="text-sm text-ink-subtle">{t.subscriptions.notPriced}</span>
              ) : (
                <>
                  <span className="tnum text-2xl font-semibold text-ink">
                    {formatMoney(price, plan.currency, locale)}
                  </span>
                  <span className="text-sm text-ink-muted">
                    {cycle === 'yearly' ? t.subscriptions.perYear : t.subscriptions.perMonth}
                  </span>
                </>
              )}
            </div>
            <div className="mt-1 flex flex-wrap gap-2 text-xs text-ink-subtle">
              {plan.trial_days > 0 ? (
                <span>
                  {plan.trial_days}
                  {t.subscriptions.trialDaysSuffix}
                </span>
              ) : null}
              {plan.is_sample_pricing ? <Badge tone="warning">{t.subscriptions.samplePricing}</Badge> : null}
            </div>

            <ul className="mt-4 space-y-1.5 border-t border-border pt-4 text-sm">
              {cardHighlights(grid, plan, t, locale).map((item) => (
                <li key={item.key} className="flex items-center justify-between gap-3">
                  <span className="text-ink-muted">{item.label}</span>
                  <span className="tnum font-medium text-ink">{item.amount}</span>
                </li>
              ))}
            </ul>

            {renderAction ? <div className="mt-5 flex flex-wrap gap-2 pt-1">{renderAction(plan)}</div> : null}
          </div>
        );
      })}
    </div>
  );
}

const GROUP_LABEL: Record<FeatureRow['kind'], 'groupModule' | 'groupLimit' | 'groupFeature'> = {
  module: 'groupModule',
  limit: 'groupLimit',
  feature: 'groupFeature',
};

export function PlanGridTable({
  grid,
  t,
  locale,
  currentPlanId,
}: {
  grid: PlanGrid;
  t: Dictionary;
  locale: string;
  currentPlanId?: string | null;
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[560px] text-sm">
        <thead>
          <tr className="border-b border-border">
            <th className="px-4 py-3 text-start text-xs font-medium text-ink-muted">{t.subscriptions.feature}</th>
            {grid.plans.map((plan) => (
              <th
                key={plan.id}
                className={cn(
                  'px-4 py-3 text-center text-xs font-semibold text-ink',
                  currentPlanId === plan.id && 'bg-brand/5',
                )}
              >
                {name(plan, locale)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {grid.groups.map((group) => (
            <GridGroup key={group.kind} label={t.subscriptions[GROUP_LABEL[group.kind]]} colSpan={grid.plans.length + 1}>
              {group.features.map((feature) => (
                <tr key={feature.id} className="border-b border-border last:border-0">
                  <td className="px-4 py-2.5 text-ink">{name(feature, locale)}</td>
                  {grid.plans.map((plan) => (
                    <td
                      key={plan.id}
                      className={cn('px-4 py-2.5 text-center', currentPlanId === plan.id && 'bg-brand/5')}
                    >
                      <CellText value={cellValue(feature, grid.cell(plan.id, feature.id))} t={t} />
                    </td>
                  ))}
                </tr>
              ))}
            </GridGroup>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function GridGroup({ label, colSpan, children }: { label: string; colSpan: number; children: ReactNode }) {
  return (
    <>
      <tr className="bg-surface-muted">
        <td colSpan={colSpan} className="px-4 py-2 text-xs font-semibold uppercase tracking-wide text-ink-muted">
          {label}
        </td>
      </tr>
      {children}
    </>
  );
}
