import Link from 'next/link';
import type { Route } from 'next';
import { getDictionary, getLocale } from '@/i18n/server';
import { createAdminSupabase } from '@/lib/supabase/server';
import { formatMoney } from '@/lib/plans';
import { SignupForm } from './signup-form';

export const metadata = { title: 'Request an account — Green ERP' };

/**
 * Public "request an account" form, reached from the pricing page.
 * It records a request for a platform admin; it does not create a login.
 */
export default async function SignupPage({
  searchParams,
}: {
  searchParams: Promise<{ plan?: string; cycle?: string }>;
}) {
  const { plan: planCode, cycle: cycleParam } = await searchParams;
  const cycle = cycleParam === 'yearly' ? 'yearly' : 'monthly';
  const t = await getDictionary();
  const locale = await getLocale();
  const s = t.subscriptions;

  let plan: { code: string; name_en: string; name_ar: string; monthly_price: number | null; yearly_price: number | null; currency: string } | null = null;
  if (planCode) {
    try {
      const { data } = await createAdminSupabase()
        .from('plans')
        .select('code, name_en, name_ar, monthly_price, yearly_price, currency')
        .eq('code', planCode)
        .eq('is_active', true)
        .eq('is_public', true)
        .maybeSingle();
      plan = data;
    } catch {
      plan = null;
    }
  }

  const price = plan ? (cycle === 'yearly' ? plan.yearly_price : plan.monthly_price) : null;

  return (
    <div className="flex min-h-screen items-center justify-center px-5 py-12">
      <div className="w-full max-w-xl">
        <div className="mb-6 text-center">
          <p className="text-lg font-semibold text-ink">{t.app.name}</p>
          <h1 className="mt-4 text-xl font-semibold tracking-tight text-ink">{s.signupTitle}</h1>
          <p className="mt-1 text-sm text-ink-muted">{s.signupSubtitle}</p>
        </div>

        {plan ? (
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-card border border-brand/40 bg-brand/5 px-4 py-3 text-sm">
            <span>
              <span className="text-ink-muted">{s.selectedPlan}: </span>
              <span className="font-medium text-ink">{locale === 'ar' ? plan.name_ar : plan.name_en}</span>
              {price != null ? (
                <span className="tnum text-ink-muted">
                  {' · '}
                  {formatMoney(price, plan.currency, locale)} {cycle === 'yearly' ? s.perYear : s.perMonth}
                </span>
              ) : null}
            </span>
            <Link href={`/pricing?cycle=${cycle}` as Route} className="text-brand hover:underline">
              {s.backToPlans}
            </Link>
          </div>
        ) : null}

        <SignupForm plan={plan?.code ?? ''} cycle={cycle} />
      </div>
    </div>
  );
}
