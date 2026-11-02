import Link from 'next/link';
import type { Route } from 'next';
import { ExternalLink, Paperclip, X } from 'lucide-react';
import { can, type Session } from '@/lib/auth/session';
import { getDictionary, getLocale } from '@/i18n/server';
import { createServerSupabase } from '@/lib/supabase/server';
import {
  Avatar,
  Badge,
  Card,
  CardBody,
  CardHeaderRow,
  Detail,
  DetailList,
  Notice,
  toneForStatus,
} from '@/components/ui';
import { DateTime, Money } from '@/components/status-badge';
import { cn } from '@/lib/utils';
import { TicketCommentBox, TicketControls } from './ticket-controls';
import { formatHours, priorityTone, slaState } from './shared';

/**
 * One ticket, laid out like the screenshot's right-hand panel: order, ticket,
 * assignment, SLA, then the tabs' worth of activity, attachments and KPI
 * impact stacked. Used both as the list's side panel (`compact`) and as the
 * full /tickets/[id] page.
 */
export async function TicketDetail({
  id,
  session,
  compact = false,
  closeHref,
}: {
  id: string;
  session: Session;
  compact?: boolean;
  closeHref?: string;
}) {
  const t = await getDictionary();
  const locale = await getLocale();
  const supabase = await createServerSupabase();

  const [{ data: board }, { data: ticket }] = await Promise.all([
    supabase.from('ticket_board').select('*').eq('id', id).maybeSingle(),
    supabase.from('tickets').select('*').eq('id', id).maybeSingle(),
  ]);

  if (!board || !ticket) {
    return <Notice tone="warning">{t.errors.notFound}</Notice>;
  }

  const [
    { data: type },
    { data: events },
    { data: attachments },
    { data: order },
    { data: teams },
    { data: users },
  ] = await Promise.all([
    supabase
      .from('ticket_types')
      .select('id, name_en, name_ar, kpi_id, kpi_weight, responsible_party, default_priority')
      .eq('id', ticket.ticket_type_id)
      .maybeSingle(),
    supabase.from('ticket_events').select('*').eq('ticket_id', id).order('occurred_at', { ascending: false }).limit(100),
    supabase.from('ticket_attachments').select('*').eq('ticket_id', id).order('created_at', { ascending: false }),
    ticket.order_id
      ? supabase
          .from('orders')
          .select('id, order_number, status, total, currency, customer_name, customer_phone, store_id')
          .eq('id', ticket.order_id)
          .maybeSingle()
      : Promise.resolve({ data: null }),
    supabase.from('teams').select('id, name').eq('company_id', ticket.company_id).is('archived_at', null).order('name'),
    supabase
      .from('app_users')
      .select('id, full_name')
      .eq('company_id', ticket.company_id)
      .eq('status', 'active')
      .is('archived_at', null)
      .order('full_name'),
  ]);

  const [{ data: kpi }, { data: kpiEntry }, { data: store }] = await Promise.all([
    type?.kpi_id
      ? supabase.from('kpi_definitions').select('id, name_en, name_ar, unit').eq('id', type.kpi_id).maybeSingle()
      : Promise.resolve({ data: null }),
    ticket.kpi_entry_id
      ? supabase
          .from('kpi_entries')
          .select('id, actual_value, period_start, period_end')
          .eq('id', ticket.kpi_entry_id)
          .maybeSingle()
      : Promise.resolve({ data: null }),
    order?.store_id
      ? supabase.from('stores').select('name').eq('id', order.store_id).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);

  const userName = new Map((users ?? []).map((user) => [user.id, user.full_name]));
  const name = (row: { name_en: string; name_ar: string }) => (locale === 'ar' ? row.name_ar : row.name_en);
  // eslint-disable-next-line react-hooks/purity -- a server render reads the clock once
  const sla = slaState(board, Date.now());

  const canManage = can(session, 'tickets.manage');
  const canResolve = can(session, 'tickets.resolve');
  const canResponsibility = can(session, 'tickets.responsibility');

  return (
    <div className="grid gap-4">
      <Card>
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-5 py-4">
          <div className="min-w-0">
            <p className="text-xs text-ink-subtle">{t.tickets.ticketNumber}</p>
            <h2 className="tnum text-lg font-semibold text-ink" dir="ltr">
              {board.ticket_number}
            </h2>
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              <Badge tone={toneForStatus(board.status)}>{t.ticketStatus[board.status]}</Badge>
              <Badge tone={priorityTone(board.priority)}>{t.ticketPriority[board.priority]}</Badge>
              {board.sla_breached ? <Badge tone="danger">{t.tickets.breached}</Badge> : null}
            </div>
          </div>
          <div className="flex items-center gap-1">
            {compact ? (
              <Link
                href={`/tickets/${id}` as Route}
                className="rounded-lg p-1.5 text-ink-muted hover:bg-surface-muted hover:text-ink"
                title={t.tickets.openFull}
                aria-label={t.tickets.openFull}
              >
                <ExternalLink className="size-4" aria-hidden />
              </Link>
            ) : null}
            {closeHref ? (
              <Link
                href={closeHref as Route}
                className="rounded-lg p-1.5 text-ink-muted hover:bg-surface-muted hover:text-ink"
                title={t.tickets.closePanel}
                aria-label={t.tickets.closePanel}
              >
                <X className="size-4" aria-hidden />
              </Link>
            ) : null}
          </div>
        </div>
        <CardBody>
          <TicketControls
            ticket={{
              id: ticket.id,
              status: ticket.status,
              priority: ticket.priority,
              resolution: ticket.resolution,
              assigned_team_id: ticket.assigned_team_id,
              responsible_user_id: ticket.responsible_user_id,
              supervisor_id: ticket.supervisor_id,
              responsibility_confirmed: ticket.responsibility_confirmed,
            }}
            teams={(teams ?? []).map((team) => ({ id: team.id, name: team.name }))}
            users={(users ?? []).map((user) => ({ id: user.id, name: user.full_name }))}
            can={{ manage: canManage, resolve: canResolve, responsibility: canResponsibility }}
          />
        </CardBody>
      </Card>

      <div className={cn('grid gap-4', compact ? '' : 'lg:grid-cols-2')}>
        {order ? (
          <Card>
            <CardHeaderRow title={t.tickets.orderInfo}>
              <Link href={`/orders/${order.id}` as Route} className="text-xs text-brand hover:underline">
                {t.tickets.viewOrder}
              </Link>
            </CardHeaderRow>
            <CardBody>
              <DetailList>
                <Detail label={t.tickets.order}>
                  <span dir="ltr" className="tnum">{order.order_number}</span>
                </Detail>
                <Detail label={t.tickets.customer}>{order.customer_name}</Detail>
                <Detail label={t.tickets.phone}>
                  <span dir="ltr">{order.customer_phone}</span>
                </Detail>
                <Detail label={t.tickets.store}>{store?.name}</Detail>
                <Detail label={t.tickets.status}>{order.status}</Detail>
                <Detail label={t.orders.total}>
                  <Money amount={order.total} currency={order.currency} />
                </Detail>
              </DetailList>
            </CardBody>
          </Card>
        ) : null}

        <Card>
          <CardHeaderRow title={t.tickets.ticketInfo} />
          <CardBody>
            <DetailList>
              <Detail label={t.tickets.type}>{type ? name(type) : name({ name_en: board.type_name_en, name_ar: board.type_name_ar })}</Detail>
              <Detail label={t.tickets.raisedBy}>{board.raised_by_name}</Detail>
              <Detail label={t.tickets.openedAt}>
                <DateTime value={board.opened_at} />
              </Detail>
              <Detail label={t.tickets.age}>{formatHours(board.age_hours)}</Detail>
              <Detail label={t.tickets.sla}>
                {board.sla_clock === 'none' ? (
                  t.tickets.noSla
                ) : (
                  <span>
                    {t.slaClock[board.sla_clock]} · {board.sla_hours}
                    {t.tickets.hours}
                  </span>
                )}
              </Detail>
              <Detail label={t.tickets.due}>
                {board.sla_due_at ? (
                  <span className={sla.kind === 'overdue' ? 'text-danger' : 'text-success'}>
                    <DateTime value={board.sla_due_at} />
                    {sla.hours != null ? (
                      <span className="ms-1 text-xs">
                        ({formatHours(sla.hours)} {sla.kind === 'overdue' ? t.tickets.overdue : t.tickets.remaining})
                      </span>
                    ) : null}
                  </span>
                ) : (
                  '—'
                )}
              </Detail>
            </DetailList>
            <p className="mt-4 text-xs font-medium text-ink-subtle">{t.tickets.description}</p>
            <p className="mt-1 text-sm whitespace-pre-wrap text-ink">{ticket.description}</p>
            {ticket.resolution ? (
              <>
                <p className="mt-3 text-xs font-medium text-ink-subtle">{t.tickets.resolution}</p>
                <p className="mt-1 text-sm whitespace-pre-wrap text-ink">{ticket.resolution}</p>
              </>
            ) : null}
          </CardBody>
        </Card>

        <Card>
          <CardHeaderRow title={t.tickets.assignment} />
          <CardBody>
            <DetailList>
              <Detail label={t.tickets.department}>{board.assigned_department_name}</Detail>
              <Detail label={t.tickets.team}>{board.assigned_team_name}</Detail>
              <Detail label={t.tickets.responsible}>
                {board.responsible_user_name ? (
                  <span className="inline-flex items-center gap-2">
                    <Avatar name={board.responsible_user_name} className="size-6 text-[10px]" />
                    {board.responsible_user_name}
                  </span>
                ) : (
                  t.tickets.unassigned
                )}
              </Detail>
              <Detail label={t.tickets.manager}>{board.supervisor_name}</Detail>
            </DetailList>
          </CardBody>
        </Card>

        <Card>
          <CardHeaderRow title={t.tickets.kpiImpact} />
          <CardBody>
            {!kpi ? (
              <p className="text-sm text-ink-subtle">{t.tickets.kpiNone}</p>
            ) : (
              <div className="grid gap-3">
                <DetailList>
                  <Detail label={t.tickets.kpiRule}>{name(kpi)}</Detail>
                  <Detail label={t.tickets.kpiWeight}>
                    <span className="tnum">{type?.kpi_weight ?? 1}</span>
                    {kpi.unit ? <span className="ms-1 text-ink-subtle">{kpi.unit}</span> : null}
                  </Detail>
                  <Detail label={t.tickets.severity}>
                    {type ? t.ticketPriority[type.default_priority] : '—'}
                  </Detail>
                  <Detail label={t.tickets.responsibleParty}>
                    {type ? t.ticketParty[type.responsible_party] : '—'}
                  </Detail>
                </DetailList>
                {ticket.kpi_applied ? (
                  <Notice tone="danger">
                    {t.tickets.kpiApplied}
                    {board.responsible_user_name ? ` — ${board.responsible_user_name}` : ''}
                    {kpiEntry ? ` (${kpiEntry.period_start} → ${kpiEntry.period_end}, ${kpiEntry.actual_value})` : ''}
                  </Notice>
                ) : ticket.responsibility_confirmed ? (
                  <Notice tone="info">{t.tickets.responsibilityConfirmed}</Notice>
                ) : (
                  <Notice tone="info">{t.tickets.kpiPending}</Notice>
                )}
              </div>
            )}
          </CardBody>
        </Card>
      </div>

      <div className={cn('grid gap-4', compact ? '' : 'lg:grid-cols-3')}>
        <Card className={compact ? undefined : 'lg:col-span-2'}>
          <CardHeaderRow title={t.tickets.activity} />
          <CardBody>
            <TicketCommentBox ticketId={id} />
            <ol className="mt-4 grid gap-3">
              {(events ?? []).map((event) => {
                const actor = event.actor_id ? userName.get(event.actor_id) ?? '—' : '—';
                const label =
                  (t.ticketEvent as Record<string, string>)[event.event_type] ?? event.event_type;
                const payload = event.payload as { from?: unknown; to?: unknown };
                return (
                  <li key={event.id} className="flex gap-3">
                    <Avatar name={actor} className="size-7 shrink-0 text-[10px]" />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm text-ink">
                        <span className="font-medium">{actor}</span>{' '}
                        <span className="text-ink-muted">· {label}</span>
                        {event.from_status && event.to_status ? (
                          <span className="ms-1 text-ink-muted">
                            {t.ticketStatus[event.from_status]} → {t.ticketStatus[event.to_status]}
                          </span>
                        ) : null}
                        {event.event_type === 'priority_changed' &&
                        typeof payload.from === 'string' &&
                        typeof payload.to === 'string' ? (
                          <span className="ms-1 text-ink-muted">
                            {(t.ticketPriority as Record<string, string>)[payload.from] ?? payload.from} →{' '}
                            {(t.ticketPriority as Record<string, string>)[payload.to] ?? payload.to}
                          </span>
                        ) : null}
                      </p>
                      {event.note ? (
                        <p className="mt-0.5 text-sm whitespace-pre-wrap text-ink-muted">{event.note}</p>
                      ) : null}
                      <p className="text-xs text-ink-subtle">
                        <DateTime value={event.occurred_at} />
                      </p>
                    </div>
                  </li>
                );
              })}
            </ol>
          </CardBody>
        </Card>

        <Card>
          <CardHeaderRow title={t.tickets.attachments} />
          <CardBody>
            {(attachments ?? []).length === 0 ? (
              <p className="text-sm text-ink-subtle">{t.tickets.noAttachments}</p>
            ) : (
              <ul className="grid gap-2">
                {(attachments ?? []).map((file) => (
                  <li key={file.id} className="flex items-center gap-2 text-sm">
                    <Paperclip className="size-4 shrink-0 text-ink-subtle" aria-hidden />
                    <a
                      href={file.file_url}
                      target="_blank"
                      rel="noreferrer noopener"
                      className="truncate text-brand hover:underline"
                      dir="ltr"
                    >
                      {file.file_name}
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </CardBody>
        </Card>
      </div>
    </div>
  );
}
