import Link from 'next/link';
import type { Route } from 'next';
import { getDictionary, getLocale } from '@/i18n/server';
import { createAdminSupabase } from '@/lib/supabase/server';
import { ButtonLink, Card, CardHeaderRow, Notice } from '@/components/ui';
import { PlanCards, PlanGridTable } from '@/components/plans';
import { loadPlanGrid, type PlanGrid } from '@/lib/plans';
import { cn } from '@/lib/utils';

export const metadata = { title: 'Plans & pricing — Green ERP' };

/**
 * Public pricing page — no session.
 *
 * Plans are read with the service-role client because the plan tables are
 * readable only by signed-in users. It reads public, active plans and nothing
 * else, and the page never writes.
 */
export default async function PricingPage({
  searchParams,
}: {
  searchParams: Promise<{ cycle?: string }>;
}) {
  const { cycle: cycleParam } = await searchParams;
  const cycle = cycleParam === 'yearly' ? 'yearly' : 'monthly';
  const t = await getDictionary();
  const locale = await getLocale();
  const s = t.subscriptions;

  let grid: PlanGrid | null = null;
  try {
    grid = await loadPlanGrid(createAdminSupabase(), { publicOnly: true, activeOnly: true });
  } catch {
    grid = null;
  }

  return (
    <div className="min-h-screen px-5 py-10">
      <div className="mx-auto max-w-6xl">
        <header className="mb-10 flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="text-lg font-semibold text-ink">{t.app.name}</p>
            <p className="text-sm text-ink-muted">{t.app.tagline}</p>
          </div>
          <Link href="/login" className="text-sm text-brand hover:underline">
            {s.signIn}
          </Link>
        </header>

        <div className="mb-8 text-center">
          <h1 className="text-2xl font-semibold tracking-tight text-ink">{s.pricingTitle}</h1>
          <p className="mx-auto mt-2 max-w-xl text-sm text-ink-muted">{s.pricingSubtitle}</p>
          <div className="mt-5 inline-flex rounded-lg border border-border p-0.5 text-sm">
            {(['monthly', 'yearly'] as const).map((value) => (
              <Link
                key={value}
                href={`/pricing?cycle=${value}` as Route}
                className={cn(
                  'rounded-md px-3 py-1.5 transition-colors',
                  cycle === value ? 'bg-brand text-white' : 'text-ink-muted hover:text-ink',
                )}
              >
                {value === 'yearly' ? s.yearly : s.monthly}
              </Link>
            ))}
          </div>
        </div>

        {!grid || grid.plans.length === 0 ? (
          <Notice tone="info">{s.notPriced}</Notice>
        ) : (
          <>
            {grid.plans.some((plan) => plan.is_sample_pricing) ? (
              <div className="mb-4">
                <Notice tone="warning">{s.samplePricingNotice}</Notice>
              </div>
            ) : null}
            <PlanCards
              grid={grid}
              t={t}
              locale={locale}
              cycle={cycle}
              renderAction={(plan) => (
                <ButtonLink
                  href={`/signup?plan=${encodeURIComponent(plan.code)}&cycle=${cycle}` as Route}
                  variant={plan.is_featured ? 'primary' : 'secondary'}
                  className="w-full justify-center"
                >
                  {s.choosePlan}
                </ButtonLink>
              )}
            />
            <Card className="mt-8">
              <CardHeaderRow title={s.compare} />
              <PlanGridTable grid={grid} t={t} locale={locale} />
            </Card>
          </>
        )}
      </div>
    </div>
  );
}
