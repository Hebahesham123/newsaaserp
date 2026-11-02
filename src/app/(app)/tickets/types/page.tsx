import { ArrowRight } from 'lucide-react';
import { requirePermission } from '@/lib/auth/session';
import { getDictionary, getLocale } from '@/i18n/server';
import { createServerSupabase } from '@/lib/supabase/server';
import { Badge, Breadcrumb, Card, EmptyState, PageHeader, Table, Td, Th, Tr } from '@/components/ui';
import { ActionButton } from '@/components/form/action-button';
import { toggleTicketType } from '../actions';
import { priorityTone } from '../shared';
import { TicketTypeForm, type TicketTypeDraft } from './type-form';

/**
 * §3 Ticket Rules — one row per type, read left to right as the chain the
 * brief draws: Type → SLA gate → Severity / Weight → KPI rule → Responsible.
 * Types are deactivated, never deleted, because past tickets reference them.
 */
export default async function TicketTypesPage() {
  const session = await requirePermission('tickets.configure');
  const t = await getDictionary();
  const locale = await getLocale();
  const supabase = await createServerSupabase();
  const companyId = session.profile.company_id;

  const scoped = <Q extends { eq: (column: 'company_id', value: string) => Q }>(q: Q) =>
    companyId ? q.eq('company_id', companyId) : q;

  const [{ data: types }, { data: departments }, { data: teams }, { data: kpis }, companiesResult] =
    await Promise.all([
      scoped(supabase.from('ticket_types').select('*')).order('sort_order').order('name_en'),
      scoped(supabase.from('departments').select('id, name_en, name_ar, company_id')).is('archived_at', null).order('name_en'),
      scoped(supabase.from('teams').select('id, name, company_id')).is('archived_at', null).order('name'),
      scoped(supabase.from('kpi_definitions').select('id, name_en, name_ar, unit, company_id')).eq('is_active', true).order('name_en'),
      companyId
        ? Promise.resolve({ data: null })
        : supabase.from('companies').select('id, name_en, name_ar').is('archived_at', null).order('name_en'),
    ]);

  const name = (row: { name_en: string; name_ar: string }) => (locale === 'ar' ? row.name_ar : row.name_en);
  const deptOptions = (departments ?? []).map((row) => ({ id: row.id, name: name(row) }));
  const teamOptions = (teams ?? []).map((row) => ({ id: row.id, name: row.name }));
  const kpiOptions = (kpis ?? []).map((row) => ({ id: row.id, name: name(row) }));
  const companyOptions = companiesResult.data?.map((row) => ({ id: row.id, name: name(row) }));

  const deptName = new Map(deptOptions.map((row) => [row.id, row.name]));
  const teamName = new Map(teamOptions.map((row) => [row.id, row.name]));
  const kpiName = new Map(kpiOptions.map((row) => [row.id, row.name]));

  const rows = (types ?? []) as TicketTypeDraft[];

  return (
    <>
      <PageHeader
        breadcrumb={<Breadcrumb items={[{ label: t.tickets.title, href: '/tickets' }, { label: t.tickets.rules }]} />}
        title={t.tickets.rules}
        subtitle={t.tickets.rulesSubtitle}
        actions={
          <TicketTypeForm departments={deptOptions} teams={teamOptions} kpis={kpiOptions} companies={companyOptions} />
        }
      />

      <Card>
        {rows.length === 0 ? (
          <EmptyState title={t.tickets.noTickets} />
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>{t.tickets.type}</Th>
                <Th>{t.tickets.sla}</Th>
                <Th>{t.tickets.severity}</Th>
                <Th>{t.tickets.routing}</Th>
                <Th>{t.tickets.kpiRule}</Th>
                <Th>{t.tickets.responsibleParty}</Th>
                <Th>{t.common.status}</Th>
                <Th className="w-32" />
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <Tr key={row.id}>
                  <Td>
                    <p className="font-medium text-ink">{name(row)}</p>
                    <p className="text-xs text-ink-subtle" dir="ltr">{row.code}</p>
                  </Td>
                  <Td>
                    {row.sla_clock === 'none' ? (
                      <span className="text-ink-subtle">{t.tickets.noSla}</span>
                    ) : (
                      <>
                        <span>
                          {t.slaClock[row.sla_clock]} · <span className="tnum">{row.sla_hours ?? '—'}</span>
                          {t.tickets.hours}
                        </span>
                        {row.requires_sla_breach ? (
                          <p className="text-xs text-ink-subtle">{t.tickets.requiresBreach}</p>
                        ) : null}
                      </>
                    )}
                  </Td>
                  <Td>
                    <Badge tone={priorityTone(row.default_priority)}>{t.ticketPriority[row.default_priority]}</Badge>
                  </Td>
                  <Td>
                    {row.assigned_team_id ? teamName.get(row.assigned_team_id) ?? '—' : null}
                    {row.assigned_department_id ? (
                      <p className="text-xs text-ink-subtle">{deptName.get(row.assigned_department_id) ?? '—'}</p>
                    ) : null}
                    {!row.assigned_team_id && !row.assigned_department_id ? (
                      <span className="text-ink-subtle">{t.tickets.routeFallback}</span>
                    ) : null}
                  </Td>
                  <Td>
                    {row.kpi_id ? (
                      <span className="inline-flex items-center gap-1">
                        {kpiName.get(row.kpi_id) ?? '—'}
                        <ArrowRight className="size-3 text-ink-subtle rtl:rotate-180" aria-hidden />
                        <span className="tnum text-xs text-ink-muted">×{row.kpi_weight}</span>
                      </span>
                    ) : (
                      <span className="text-ink-subtle">—</span>
                    )}
                  </Td>
                  <Td>{t.ticketParty[row.responsible_party] ?? row.responsible_party}</Td>
                  <Td>
                    <Badge tone={row.is_active ? 'success' : 'neutral'}>
                      {row.is_active ? t.tickets.active : t.tickets.inactive}
                    </Badge>
                  </Td>
                  <Td>
                    <div className="flex items-center justify-end gap-1">
                      <TicketTypeForm type={row} departments={deptOptions} teams={teamOptions} kpis={kpiOptions} />
                      <ActionButton
                        action={toggleTicketType}
                        fields={{ id: row.id, active: row.is_active ? '0' : '1' }}
                        label={row.is_active ? t.tickets.deactivate : t.tickets.activate}
                        icon={row.is_active ? 'archive' : 'restore'}
                        iconOnly
                      />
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
