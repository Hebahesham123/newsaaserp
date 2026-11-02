import type { Route } from 'next';
import { requirePermission, can } from '@/lib/auth/session';
import { getDictionary, getLocale } from '@/i18n/server';
import { createServerSupabase } from '@/lib/supabase/server';
import { Badge, ButtonLink, Card, EmptyState, Notice, PageHeader, Table, Td, Th, Tr, Tabs, type Tone } from '@/components/ui';
import { DateOnly } from '@/components/status-badge';
import { ActionButton } from '@/components/form/action-button';
import type { SignupRequestStatus } from '@/lib/supabase/database.types';
import { reviewSignupRequest } from './actions';

const TONE: Record<SignupRequestStatus, Tone> = { pending: 'warning', approved: 'success', rejected: 'neutral' };
const STATUSES: SignupRequestStatus[] = ['pending', 'approved', 'rejected'];

/** Requests left on the public pricing page, for a platform admin to review. */
export default async function SignupRequestsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string }>;
}) {
  const session = await requirePermission('signups.review');
  const { status: statusParam } = await searchParams;
  const status: SignupRequestStatus = STATUSES.includes(statusParam as SignupRequestStatus)
    ? (statusParam as SignupRequestStatus)
    : 'pending';
  const t = await getDictionary();
  const locale = await getLocale();
  const s = t.subscriptions;
  const supabase = await createServerSupabase();

  const [{ data: requests }, { data: plans }] = await Promise.all([
    supabase.from('signup_requests').select('*').eq('status', status).order('created_at', { ascending: false }),
    supabase.from('plans').select('id, name_en, name_ar'),
  ]);

  const planName = (id: string | null) => {
    const plan = (plans ?? []).find((row) => row.id === id);
    return plan ? (locale === 'ar' ? plan.name_ar : plan.name_en) : '—';
  };
  const label = { pending: s.pending, approved: s.approved, rejected: s.rejected };

  return (
    <>
      <PageHeader title={s.signupsTitle} subtitle={s.signupsSubtitle} />

      <Tabs
        active={`/signup-requests?status=${status}`}
        items={STATUSES.map((value) => ({ href: `/signup-requests?status=${value}` as Route, label: label[value] }))}
      />

      {status === 'pending' ? (
        <div className="mb-4">
          <Notice tone="info">{s.approveHint}</Notice>
        </div>
      ) : null}

      <Card>
        {!requests || requests.length === 0 ? (
          <EmptyState title={s.noRequests} />
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>{s.companyName}</Th>
                <Th>{s.contact}</Th>
                <Th>{s.plan}</Th>
                <Th>{s.expectedOrders}</Th>
                <Th>{s.requestedAt}</Th>
                <Th>{s.status}</Th>
                <Th className="text-end">{t.common.actions}</Th>
              </tr>
            </thead>
            <tbody>
              {requests.map((row) => (
                <Tr key={row.id}>
                  <Td>
                    <span className="font-medium text-ink">{row.company_name}</span>
                    {row.country ? <span className="block text-xs text-ink-subtle">{row.country}</span> : null}
                    {row.message ? <span className="block max-w-xs truncate text-xs text-ink-muted">{row.message}</span> : null}
                  </Td>
                  <Td>
                    {row.contact_name}
                    <span className="block text-xs text-ink-subtle" dir="ltr">
                      {row.email}
                      {row.phone ? ` · ${row.phone}` : ''}
                    </span>
                  </Td>
                  <Td>
                    {planName(row.plan_id)}
                    <span className="block text-xs text-ink-subtle">
                      {row.billing_cycle === 'yearly' ? s.yearly : s.monthly}
                    </span>
                  </Td>
                  <Td className="tnum">{row.expected_orders_per_month?.toLocaleString() ?? '—'}</Td>
                  <Td className="text-ink-muted">
                    <DateOnly value={row.created_at} />
                  </Td>
                  <Td>
                    <Badge tone={TONE[row.status]}>{label[row.status]}</Badge>
                  </Td>
                  <Td>
                    <div className="flex items-center justify-end gap-1">
                      {row.status === 'pending' ? (
                        <>
                          <ActionButton
                            action={reviewSignupRequest}
                            fields={{ id: row.id, decision: 'approved' }}
                            label={s.approve}
                            icon="approve"
                          />
                          <ActionButton
                            action={reviewSignupRequest}
                            fields={{ id: row.id, decision: 'rejected' }}
                            label={s.reject}
                            icon="reject"
                            confirm={`${s.reject}?`}
                          />
                        </>
                      ) : row.status === 'approved' && can(session, 'companies.create') ? (
                        <ButtonLink href="/companies" size="sm" variant="ghost">
                          {t.nav.companies}
                        </ButtonLink>
                      ) : null}
                    </div>
                  </Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </>
  );
}
