import Link from 'next/link';
import type { Route } from 'next';
import { redirect } from 'next/navigation';
import { requireSession, can, canAny } from '@/lib/auth/session';
import { getDictionary, getLocale } from '@/i18n/server';
import { createServerSupabase } from '@/lib/supabase/server';
import { Badge, ButtonLink, Card, CardHeaderRow, EmptyState, Notice, PageHeader } from '@/components/ui';
import { PlanCards, PlanGridTable } from '@/components/plans';
import { loadPlanGrid } from '@/lib/plans';
import { cn } from '@/lib/utils';
import { PlanForm } from './plan-form';

/**
 * Plans — the comparison grid, as data.
 *
 * A platform admin prices plans and edits each plan's features here. A
 * company admin sees the same grid with their own plan marked, and an
 * "upgrade" prompt that is deliberately a request rather than a self-serve
 * switch: changing plan is a platform act (subscriptions.manage).
 */
export default async function PlansPage({
  searchParams,
}: {
  searchParams: Promise<{ cycle?: string }>;
}) {
  const session = await requireSession();
  if (!canAny(session, ['plans.view', 'plans.manage'])) redirect('/forbidden');

  const { cycle: cycleParam } = await searchParams;
  const cycle = cycleParam === 'yearly' ? 'yearly' : 'monthly';
  const t = await getDictionary();
  const locale = await getLocale();
  const s = t.subscriptions;
  const supabase = await createServerSupabase();

  const canManage = can(session, 'plans.manage');
  const grid = await loadPlanGrid(supabase, { activeOnly: !canManage });
  const currentPlanId = session.company?.plan_id ?? null;
  const currentPlan = grid.plans.find((plan) => plan.id === currentPlanId);
  const anySample =grid.plans.some((plan) => plan.is_sample_pricing);

  return (
    <>
      <PageHeader
        title={s.plansTitle}
        subtitle={s.plansSubtitle}
        actions={
          <div className="inline-flex rounded-lg border border-border p-0.5 text-sm">
            {(['monthly', 'yearly'] as const).map((value) => (
              <Link
                key={value}
                href={`/plans?cycle=${value}` as Route}
                className={cn(
                  'rounded-md px-3 py-1.5 transition-colors',
                  cycle === value ? 'bg-brand text-white' : 'text-ink-muted hover:text-ink',
                )}
              >
                {value === 'yearly' ? s.yearly : s.monthly}
              </Link>
            ))}
          </div>
        }
      />

      {anySample ? (
        <div className="mb-4">
          <Notice tone="warning">{s.samplePricingNotice}</Notice>
        </div>
      ) : null}

      {session.profile.company_id ? (
        <div className="mb-4">
          <Notice tone="info">
            <span className="font-medium">{s.yourPlan}: </span>
            {currentPlan ? (locale === 'ar' ? currentPlan.name_ar : currentPlan.name_en) : s.noPlan}
            {' · '}
            {s.upgradeHint}
          </Notice>
        </div>
      ) : null}

      {grid.plans.length === 0 ? (
        <Card>
          <EmptyState title={t.common.noResults} hint={s.plansSubtitle} />
        </Card>
      ) : (
        <>
          <PlanCards
            grid={grid}
            t={t}
            locale={locale}
            cycle={cycle}
            currentPlanId={currentPlanId}
            renderAction={(plan) =>
              canManage ? (
                <>
                  <PlanForm plan={plan} />
                  <ButtonLink href={`/plans/${plan.id}` as Route} size="sm" variant="ghost">
                    {s.editGrid}
                  </ButtonLink>
                </>
              ) : session.profile.company_id && plan.id !== currentPlanId ? (
                <Badge tone="neutral">{s.requestUpgrade}</Badge>
              ) : null
            }
          />

          <Card className="mt-6">
            <CardHeaderRow title={s.compare} />
            <PlanGridTable grid={grid} t={t} locale={locale} currentPlanId={currentPlanId} />
          </Card>
        </>
      )}
    </>
  );
}
