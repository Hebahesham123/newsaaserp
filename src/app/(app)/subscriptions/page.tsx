import Link from 'next/link';
import type { Route } from 'next';
import { redirect } from 'next/navigation';
import { requireSession, can, canAny } from '@/lib/auth/session';
import { getDictionary, getLocale } from '@/i18n/server';
import { createServerSupabase } from '@/lib/supabase/server';
import {
  Badge,
  ButtonLink,
  Card,
  CardBody,
  CardHeaderRow,
  Detail,
  DetailList,
  EmptyState,
  PageHeader,
  Table,
  Td,
  Th,
  Tr,
  type Tone,
} from '@/components/ui';
import { DateOnly } from '@/components/status-badge';
import { formatMoney } from '@/lib/plans';
import type { Dictionary } from '@/i18n/dictionaries/en';
import type { CompanySubscriptionRow, SubscriptionStatus } from '@/lib/supabase/database.types';
import { ChangePlanForm, ChangeStatusForm } from './subscription-forms';

const STATUS_TONE: Record<SubscriptionStatus, Tone> = {
  trial: 'info',
  active: 'success',
  past_due: 'warning',
  cancelled: 'neutral',
  expired: 'danger',
};

function statusLabel(t: Dictionary, status: SubscriptionStatus) {
  const s = t.subscriptions;
  return {
    trial: s.statusTrial,
    active: s.statusActive,
    past_due: s.statusPastDue,
    cancelled: s.statusCancelled,
    expired: s.statusExpired,
  }[status];
}

const CURRENT: SubscriptionStatus[] = ['trial', 'active', 'past_due'];

/**
 * Subscriptions — which plan each company is on.
 *
 * A platform admin sees every company and can assign or change a plan; a
 * company user sees only their own subscription and its history. The write
 * goes through `change_company_plan`, which also keeps `companies.plan_id` in
 * step so entitlements follow immediately.
 */
export default async function SubscriptionsPage({
  searchParams,
}: {
  searchParams: Promise<{ company?: string }>;
}) {
  const session = await requireSession();
  if (!canAny(session, ['subscriptions.view', 'subscriptions.manage'])) redirect('/forbidden');

  const { company: companyParam } = await searchParams;
  const t = await getDictionary();
  const locale = await getLocale();
  const s = t.subscriptions;
  const supabase = await createServerSupabase();
  const canManage = can(session, 'subscriptions.manage');
  const today = new Date().toISOString().slice(0, 10);

  const ownCompanyId = session.profile.company_id;
  const focusId = ownCompanyId ?? companyParam ?? null;

  let companiesQuery = supabase
    .from('companies')
    .select('id, code, name_en, name_ar, plan_id, status')
    .is('archived_at', null)
    .order('name_en');
  if (ownCompanyId) companiesQuery = companiesQuery.eq('id', ownCompanyId);

  let subsQuery = supabase.from('company_subscriptions').select('*').order('starts_on', { ascending: false });
  if (ownCompanyId) subsQuery = subsQuery.eq('company_id', ownCompanyId);

  const [{ data: companies }, { data: subscriptions }, { data: plans }] = await Promise.all([
    companiesQuery,
    subsQuery,
    supabase.from('plans').select('id, code, name_en, name_ar, is_active').order('sort_order'),
  ]);

  const planName = (id: string | null) => {
    const plan = (plans ?? []).find((row) => row.id === id);
    return plan ? (locale === 'ar' ? plan.name_ar : plan.name_en) : null;
  };
  const planOptions = (plans ?? [])
    .filter((plan) => plan.is_active)
    .map((plan) => ({ value: plan.id, label: locale === 'ar' ? plan.name_ar : plan.name_en }));

  const currentFor = new Map<string, CompanySubscriptionRow>();
  for (const row of subscriptions ?? []) {
    if (CURRENT.includes(row.status) && !currentFor.has(row.company_id)) currentFor.set(row.company_id, row);
  }

  const companyName = (row: { name_en: string; name_ar: string }) => (locale === 'ar' ? row.name_ar : row.name_en);
  const focusCompany = focusId ? (companies ?? []).find((row) => row.id === focusId) : undefined;
  const history = focusId ? (subscriptions ?? []).filter((row) => row.company_id === focusId) : [];

  return (
    <>
      <PageHeader
        title={s.subscriptionsTitle}
        subtitle={s.subscriptionsSubtitle}
        actions={
          canAny(session, ['plans.view', 'plans.manage']) ? (
            <ButtonLink href="/plans" size="sm">
              {s.viewPlans}
            </ButtonLink>
          ) : null
        }
      />

      {ownCompanyId ? (
        <OwnSubscription
          t={t}
          locale={locale}
          current={currentFor.get(ownCompanyId) ?? null}
          planName={planName(currentFor.get(ownCompanyId)?.plan_id ?? focusCompany?.plan_id ?? null)}
        />
      ) : (
        <Card>
          {!companies || companies.length === 0 ? (
            <EmptyState title={t.common.noResults} hint={s.subscriptionsSubtitle} />
          ) : (
            <Table>
              <thead>
                <tr>
                  <Th>{s.company}</Th>
                  <Th>{s.plan}</Th>
                  <Th>{s.status}</Th>
                  <Th>{s.cycle}</Th>
                  <Th className="text-end">{s.price}</Th>
                  <Th>{s.renewsOn}</Th>
                  {canManage ? <Th className="text-end">{t.common.actions}</Th> : null}
                </tr>
              </thead>
              <tbody>
                {companies.map((company) => {
                  const current = currentFor.get(company.id);
                  return (
                    <Tr key={company.id}>
                      <Td>
                        <Link
                          href={`/subscriptions?company=${company.id}` as Route}
                          className="text-brand hover:underline"
                        >
                          {companyName(company)}
                        </Link>
                        <span className="block text-xs text-ink-subtle tnum">{company.code}</span>
                      </Td>
                      <Td>{planName(current?.plan_id ?? company.plan_id) ?? <span className="text-ink-subtle">{s.noPlan}</span>}</Td>
                      <Td>
                        {current ? (
                          <Badge tone={STATUS_TONE[current.status]}>{statusLabel(t, current.status)}</Badge>
                        ) : (
                          <span className="text-ink-subtle">—</span>
                        )}
                      </Td>
                      <Td className="text-ink-muted">
                        {current ? (current.billing_cycle === 'yearly' ? s.yearly : s.monthly) : '—'}
                      </Td>
                      <Td className="tnum text-end">
                        {current ? formatMoney(current.price, current.currency, locale) : '—'}
                      </Td>
                      <Td className="text-ink-muted">
                        <DateOnly value={current?.trial_ends_on ?? current?.renews_on ?? null} />
                      </Td>
                      {canManage ? (
                        <Td>
                          <div className="flex items-center justify-end gap-1">
                            <ChangePlanForm
                              companyId={company.id}
                              currentPlanId={current?.plan_id ?? company.plan_id}
                              currentCycle={current?.billing_cycle ?? null}
                              plans={planOptions}
                              today={today}
                            />
                            {current ? <ChangeStatusForm companyId={company.id} currentStatus={current.status} /> : null}
                          </div>
                        </Td>
                      ) : null}
                    </Tr>
                  );
                })}
              </tbody>
            </Table>
          )}
        </Card>
      )}

      {focusId ? (
        <Card className="mt-6">
          <CardHeaderRow
            title={focusCompany && !ownCompanyId ? `${s.history} · ${companyName(focusCompany)}` : s.history}
          />
          {history.length === 0 ? (
            <EmptyState title={s.noHistory} />
          ) : (
            <Table>
              <thead>
                <tr>
                  <Th>{s.plan}</Th>
                  <Th>{s.status}</Th>
                  <Th>{s.cycle}</Th>
                  <Th className="text-end">{s.price}</Th>
                  <Th>{s.startsOn}</Th>
                  <Th>{s.endsOn}</Th>
                  <Th>{s.note}</Th>
                </tr>
              </thead>
              <tbody>
                {history.map((row) => (
                  <Tr key={row.id}>
                    <Td>{planName(row.plan_id) ?? '—'}</Td>
                    <Td>
                      <Badge tone={STATUS_TONE[row.status]}>{statusLabel(t, row.status)}</Badge>
                    </Td>
                    <Td className="text-ink-muted">{row.billing_cycle === 'yearly' ? s.yearly : s.monthly}</Td>
                    <Td className="tnum text-end">{formatMoney(row.price, row.currency, locale)}</Td>
                    <Td className="text-ink-muted">
                      <DateOnly value={row.starts_on} />
                    </Td>
                    <Td className="text-ink-muted">
                      <DateOnly value={row.ends_on} />
                    </Td>
                    <Td className="max-w-xs truncate text-ink-muted">{row.note ?? '—'}</Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          )}
        </Card>
      ) : null}
    </>
  );
}

function OwnSubscription({
  t,
  locale,
  current,
  planName,
}: {
  t: Dictionary;
  locale: string;
  current: CompanySubscriptionRow | null;
  planName: string | null;
}) {
  const s = t.subscriptions;
  return (
    <Card>
      <CardHeaderRow title={s.yourPlan} />
      <CardBody>
        {current ? (
          <DetailList>
            <Detail label={s.plan}>{planName ?? '—'}</Detail>
            <Detail label={s.status}>
              <Badge tone={STATUS_TONE[current.status]}>{statusLabel(t, current.status)}</Badge>
            </Detail>
            <Detail label={s.cycle}>{current.billing_cycle === 'yearly' ? s.yearly : s.monthly}</Detail>
            <Detail label={s.price}>
              <span className="tnum">{formatMoney(current.price, current.currency, locale)}</span>
            </Detail>
            <Detail label={s.startsOn}>
              <DateOnly value={current.starts_on} />
            </Detail>
            {current.trial_ends_on ? (
              <Detail label={s.trialEndsOn}>
                <DateOnly value={current.trial_ends_on} />
              </Detail>
            ) : null}
            <Detail label={s.renewsOn}>
              <DateOnly value={current.renews_on} />
            </Detail>
          </DetailList>
        ) : (
          <p className="text-sm text-ink-muted">
            {planName ? `${planName} · ` : ''}
            {s.noPlanHint}
          </p>
        )}
        <p className="mt-4 text-sm text-ink-muted">{s.upgradeHint}</p>
      </CardBody>
    </Card>
  );
}
