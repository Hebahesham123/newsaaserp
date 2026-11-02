import Link from 'next/link';
import type { Route } from 'next';
import {
  AlarmClock,
  CheckCircle2,
  CircleDot,
  Inbox,
  KanbanSquare,
  List,
  Lock,
  Settings2,
  Timer,
} from 'lucide-react';
import { can, requirePermission } from '@/lib/auth/session';
import { getDictionary, getLocale } from '@/i18n/server';
import { createServerSupabase } from '@/lib/supabase/server';
import {
  Avatar,
  Badge,
  ButtonLink,
  Card,
  EmptyState,
  Input,
  PageHeader,
  Table,
  Td,
  Th,
  Tr,
  toneForStatus,
} from '@/components/ui';
import { Toolbar } from '@/components/form/toolbar';
import { DateTime } from '@/components/status-badge';
import { pickFilter, searchTerm } from '@/lib/filters';
import { cn } from '@/lib/utils';
import type { TicketBoardRow, TicketPriority, TicketStatus } from '@/lib/supabase/database.types';
import { TicketDetail } from './ticket-detail';
import { formatHours, priorityTone, slaState } from './shared';

const STATUSES = ['open', 'in_progress', 'resolved', 'closed'] as const satisfies readonly TicketStatus[];
const PRIORITIES = ['low', 'medium', 'high', 'urgent'] as const satisfies readonly TicketPriority[];
const PAGE_SIZE = 25;

type Params = {
  q?: string;
  status?: string;
  priority?: string;
  type?: string;
  department?: string;
  team?: string;
  assignee?: string;
  breached?: string;
  from?: string;
  to?: string;
  view?: string;
  ticket?: string;
  page?: string;
};

/**
 * §Tickets — the support desk.
 *
 * One query shape drives the tiles, the list and the board: the same filters
 * are applied to each, except that a tile ignores the status filter so the
 * row of numbers keeps describing the whole filtered set while one of them
 * is selected. Everything lives in the URL, including the open side panel, so
 * a ticket view can be shared as a link.
 */
export default async function TicketsPage({ searchParams }: { searchParams: Promise<Params> }) {
  const session = await requirePermission('tickets.view');
  const params = await searchParams;
  const t = await getDictionary();
  const locale = await getLocale();
  const supabase = await createServerSupabase();

  const status = pickFilter(params.status, STATUSES);
  const priority = pickFilter(params.priority, PRIORITIES);
  const view = params.view === 'board' ? 'board' : 'list';
  const term = searchTerm(params.q);
  const assignee = params.assignee === 'me' ? session.profile.id : params.assignee || undefined;
  const page = Math.max(1, Number(params.page) || 1);
  const isDate = (value?: string) => (value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : undefined);
  const from = isDate(params.from);
  const to = isDate(params.to);

  const companyId = session.profile.company_id;

  /** The shared filter set. `withStatus` is false for the tiles. */
  const query = (withStatus: boolean, head: boolean) => {
    let q = supabase
      .from('ticket_board')
      .select('*', head ? { count: 'exact', head: true } : { count: 'exact' });
    if (companyId) q = q.eq('company_id', companyId);
    if (withStatus && status) q = q.eq('status', status);
    if (priority) q = q.eq('priority', priority);
    if (params.type) q = q.eq('type_code', params.type);
    if (params.department) q = q.eq('assigned_department_id', params.department);
    if (params.team) q = q.eq('assigned_team_id', params.team);
    if (assignee) q = q.eq('responsible_user_id', assignee);
    if (params.breached === '1') q = q.eq('sla_breached', true);
    if (from) q = q.gte('opened_at', `${from}T00:00:00`);
    if (to) q = q.lte('opened_at', `${to}T23:59:59.999`);
    if (term) {
      q = q.or(
        `ticket_number.ilike.%${term}%,order_number.ilike.%${term}%,customer_name.ilike.%${term}%,customer_phone.ilike.%${term}%,description.ilike.%${term}%`,
      );
    }
    return q;
  };

  const offset = (page - 1) * PAGE_SIZE;
  const listQuery =
    view === 'board'
      ? query(true, false).order('opened_at', { ascending: false }).limit(200)
      : query(true, false).order('opened_at', { ascending: false }).range(offset, offset + PAGE_SIZE - 1);

  const [
    { data: rows, count },
    allCount,
    openCount,
    progressCount,
    breachedCount,
    resolvedCount,
    closedCount,
    { data: types },
    { data: departments },
    { data: teams },
    { data: users },
  ] = await Promise.all([
    listQuery,
    query(false, true),
    query(false, true).eq('status', 'open'),
    query(false, true).eq('status', 'in_progress'),
    query(false, true).eq('sla_breached', true).in('status', ['open', 'in_progress']),
    query(false, true).eq('status', 'resolved'),
    query(false, true).eq('status', 'closed'),
    supabase.from('ticket_types').select('code, name_en, name_ar').order('sort_order'),
    supabase.from('departments').select('id, name_en, name_ar').is('archived_at', null).order('name_en'),
    supabase.from('teams').select('id, name').is('archived_at', null).order('name'),
    supabase.from('app_users').select('id, full_name').eq('status', 'active').is('archived_at', null).order('full_name'),
  ]);

  const tickets = (rows ?? []) as TicketBoardRow[];
  const name = (row: { name_en: string; name_ar: string }) => (locale === 'ar' ? row.name_ar : row.name_en);
  // eslint-disable-next-line react-hooks/purity -- a server render reads the clock once
  const now = Date.now();

  /** Current URL with some params replaced; `null` removes one. */
  const href = (changes: Partial<Record<keyof Params, string | null>>) => {
    const next = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) if (value) next.set(key, value);
    for (const [key, value] of Object.entries(changes)) {
      if (value == null || value === '') next.delete(key);
      else next.set(key, value);
    }
    if (!('page' in changes) && Object.keys(changes).some((key) => key !== 'ticket')) next.delete('page');
    const text = next.toString();
    return (`/tickets${text ? `?${text}` : ''}`) as Route;
  };

  const tiles: {
    key: string;
    label: string;
    value: number;
    icon: typeof Inbox;
    tone: string;
    active: boolean;
    link: Route;
  }[] = [
    { key: 'all', label: t.tickets.all, value: allCount.count ?? 0, icon: Inbox, tone: 'text-brand bg-brand/10', active: !status && params.breached !== '1', link: href({ status: null, breached: null }) },
    { key: 'open', label: t.tickets.open, value: openCount.count ?? 0, icon: CircleDot, tone: 'text-info bg-info/10', active: status === 'open', link: href({ status: 'open', breached: null }) },
    { key: 'in_progress', label: t.tickets.inProgress, value: progressCount.count ?? 0, icon: Timer, tone: 'text-warning bg-warning/10', active: status === 'in_progress', link: href({ status: 'in_progress', breached: null }) },
    { key: 'breached', label: t.tickets.breached, value: breachedCount.count ?? 0, icon: AlarmClock, tone: 'text-danger bg-danger/10', active: params.breached === '1', link: href({ breached: '1', status: null }) },
    { key: 'resolved', label: t.tickets.resolved, value: resolvedCount.count ?? 0, icon: CheckCircle2, tone: 'text-success bg-success/10', active: status === 'resolved', link: href({ status: 'resolved', breached: null }) },
    { key: 'closed', label: t.tickets.closed, value: closedCount.count ?? 0, icon: Lock, tone: 'text-ink-muted bg-surface-muted', active: status === 'closed', link: href({ status: 'closed', breached: null }) },
  ];

  const totalPages = Math.max(1, Math.ceil((count ?? 0) / PAGE_SIZE));
  const selected = params.ticket && /^[0-9a-f-]{36}$/i.test(params.ticket) ? params.ticket : null;

  const slaCell = (row: TicketBoardRow) => {
    const state = slaState(row, now);
    if (state.kind === 'none') return <span className="text-ink-subtle">{t.tickets.noSla}</span>;
    if (state.hours == null) return <Badge tone="danger">{t.tickets.breached}</Badge>;
    return (
      <span className={cn('tnum text-xs whitespace-nowrap', state.kind === 'overdue' ? 'text-danger' : 'text-success')}>
        {formatHours(state.hours)} {state.kind === 'overdue' ? t.tickets.overdue : t.tickets.remaining}
      </span>
    );
  };

  return (
    <>
      <PageHeader
        title={t.tickets.title}
        subtitle={t.tickets.subtitle}
        actions={
          can(session, 'tickets.configure') ? (
            <ButtonLink href="/tickets/types" variant="secondary">
              <Settings2 className="size-4" aria-hidden />
              {t.tickets.manageRules}
            </ButtonLink>
          ) : null
        }
      />

      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
        {tiles.map((tile) => (
          <Link
            key={tile.key}
            href={tile.link}
            className={cn(
              'rounded-card border bg-surface px-4 py-3 transition-colors hover:border-border-strong',
              tile.active ? 'border-brand ring-1 ring-brand' : 'border-border',
            )}
          >
            <div className="flex items-center gap-3">
              <span className={cn('rounded-lg p-2', tile.tone)}>
                <tile.icon className="size-4" aria-hidden />
              </span>
              <div className="min-w-0">
                <p className="truncate text-xs text-ink-muted">{tile.label}</p>
                <p className="tnum text-xl font-semibold text-ink">{tile.value}</p>
              </div>
            </div>
          </Link>
        ))}
      </div>

      <Toolbar
        placeholder={`${t.tickets.ticketNumber} / ${t.tickets.order} / ${t.tickets.phone}`}
        filters={[
          { name: 'type', label: t.tickets.type, options: (types ?? []).map((row) => ({ value: row.code, label: name(row) })) },
          { name: 'priority', label: t.tickets.priority, options: PRIORITIES.map((value) => ({ value, label: t.ticketPriority[value] })) },
          { name: 'status', label: t.tickets.status, options: STATUSES.map((value) => ({ value, label: t.ticketStatus[value] })) },
          { name: 'department', label: t.tickets.department, options: (departments ?? []).map((row) => ({ value: row.id, label: name(row) })) },
          { name: 'team', label: t.tickets.team, options: (teams ?? []).map((row) => ({ value: row.id, label: row.name })) },
          {
            name: 'assignee',
            label: t.tickets.responsible,
            options: [
              { value: 'me', label: t.tickets.mine },
              ...(users ?? []).map((row) => ({ value: row.id, label: row.full_name })),
            ],
          },
        ]}
      >
        {view === 'board' ? <input type="hidden" name="view" value="board" /> : null}
        {params.breached === '1' ? <input type="hidden" name="breached" value="1" /> : null}
        <label className="flex items-center gap-1 text-xs text-ink-muted">
          {t.tickets.from}
          <Input type="date" name="from" defaultValue={from} className="w-auto py-1.5" />
        </label>
        <label className="flex items-center gap-1 text-xs text-ink-muted">
          {t.tickets.to}
          <Input type="date" name="to" defaultValue={to} className="w-auto py-1.5" />
        </label>
        <div className="flex overflow-hidden rounded-lg border border-border">
          <Link
            href={href({ view: null })}
            className={cn('flex items-center gap-1 px-2.5 py-1.5 text-xs', view === 'list' ? 'bg-brand/10 text-brand' : 'text-ink-muted hover:bg-surface-muted')}
            aria-current={view === 'list' ? 'page' : undefined}
          >
            <List className="size-4" aria-hidden />
            {t.tickets.list}
          </Link>
          <Link
            href={href({ view: 'board' })}
            className={cn('flex items-center gap-1 border-s border-border px-2.5 py-1.5 text-xs', view === 'board' ? 'bg-brand/10 text-brand' : 'text-ink-muted hover:bg-surface-muted')}
            aria-current={view === 'board' ? 'page' : undefined}
          >
            <KanbanSquare className="size-4" aria-hidden />
            {t.tickets.board}
          </Link>
        </div>
      </Toolbar>

      <div className={cn('grid gap-4', selected ? 'xl:grid-cols-[minmax(0,1fr)_480px]' : '')}>
        <div className="min-w-0">
          {tickets.length === 0 ? (
            <Card>
              <EmptyState title={t.tickets.noTickets} hint={t.tickets.noTicketsHint} />
            </Card>
          ) : view === 'board' ? (
            <div className="grid gap-3 md:grid-cols-2 2xl:grid-cols-4">
              {STATUSES.filter((column) => !status || column === status).map((column) => {
                const items = tickets.filter((row) => row.status === column);
                return (
                  <section key={column} className="rounded-card border border-border bg-surface-muted/40 p-2">
                    <header className="mb-2 flex items-center justify-between px-1">
                      <Badge tone={toneForStatus(column)}>{t.ticketStatus[column]}</Badge>
                      <span className="tnum text-xs text-ink-subtle">{items.length}</span>
                    </header>
                    <div className="grid gap-2">
                      {items.map((row) => (
                        <Link
                          key={row.id}
                          href={href({ ticket: row.id })}
                          className={cn(
                            'block rounded-lg border bg-surface p-3 text-sm transition-colors hover:border-border-strong',
                            selected === row.id ? 'border-brand' : 'border-border',
                            row.sla_breached && (row.status === 'open' || row.status === 'in_progress') ? 'border-s-4 border-s-danger' : '',
                          )}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="tnum font-medium text-brand" dir="ltr">{row.ticket_number}</span>
                            <Badge tone={priorityTone(row.priority)}>{t.ticketPriority[row.priority]}</Badge>
                          </div>
                          <p className="mt-1 font-medium text-ink">{name({ name_en: row.type_name_en, name_ar: row.type_name_ar })}</p>
                          <p className="line-clamp-2 text-xs text-ink-muted">{row.description}</p>
                          <div className="mt-2 flex items-center justify-between gap-2 text-xs text-ink-subtle">
                            <span dir="ltr">{row.order_number ?? '—'}</span>
                            {slaCell(row)}
                          </div>
                          {row.responsible_user_name ? (
                            <div className="mt-2 flex items-center gap-1.5 text-xs text-ink-muted">
                              <Avatar name={row.responsible_user_name} className="size-5 text-[9px]" />
                              {row.responsible_user_name}
                            </div>
                          ) : null}
                        </Link>
                      ))}
                    </div>
                  </section>
                );
              })}
            </div>
          ) : (
            <Card>
              <Table>
                <thead>
                  <tr>
                    <Th>{t.tickets.ticketNumber}</Th>
                    <Th>{t.tickets.order}</Th>
                    <Th>{t.tickets.type}</Th>
                    <Th>{t.tickets.priority}</Th>
                    <Th>{t.tickets.status}</Th>
                    <Th>{t.tickets.team}</Th>
                    <Th>{t.tickets.responsible}</Th>
                    <Th>{t.tickets.sla}</Th>
                    <Th>{t.tickets.openedAt}</Th>
                  </tr>
                </thead>
                <tbody>
                  {tickets.map((row) => (
                    <Tr key={row.id} className={selected === row.id ? 'bg-brand/5' : undefined}>
                      <Td>
                        <Link href={href({ ticket: row.id })} className="tnum font-medium text-brand hover:underline" dir="ltr">
                          {row.ticket_number}
                        </Link>
                      </Td>
                      <Td>
                        {row.order_id ? (
                          <Link href={`/orders/${row.order_id}` as Route} className="tnum hover:underline" dir="ltr">
                            {row.order_number}
                          </Link>
                        ) : (
                          '—'
                        )}
                        {row.customer_name ? <p className="text-xs text-ink-subtle">{row.customer_name}</p> : null}
                      </Td>
                      <Td>{name({ name_en: row.type_name_en, name_ar: row.type_name_ar })}</Td>
                      <Td>
                        <Badge tone={priorityTone(row.priority)}>{t.ticketPriority[row.priority]}</Badge>
                      </Td>
                      <Td>
                        <Badge tone={toneForStatus(row.status)}>{t.ticketStatus[row.status]}</Badge>
                      </Td>
                      <Td>
                        {row.assigned_team_name ?? '—'}
                        {row.assigned_department_name ? (
                          <p className="text-xs text-ink-subtle">{row.assigned_department_name}</p>
                        ) : null}
                      </Td>
                      <Td>{row.responsible_user_name ?? <span className="text-ink-subtle">{t.tickets.unassigned}</span>}</Td>
                      <Td>{slaCell(row)}</Td>
                      <Td>
                        <DateTime value={row.opened_at} />
                      </Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>
            </Card>
          )}

          {view === 'list' && tickets.length > 0 ? (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-xs text-ink-subtle">
              <span>
                {t.common.showing} {offset + 1}–{offset + tickets.length} {t.common.of} {count ?? 0}
              </span>
              {totalPages > 1 ? (
                <div className="flex items-center gap-1">
                  {page > 1 ? (
                    <Link href={href({ page: String(page - 1) })} className="rounded border border-border px-2 py-1 hover:bg-surface-muted">
                      ‹
                    </Link>
                  ) : null}
                  <span className="tnum px-2">
                    {page} / {totalPages}
                  </span>
                  {page < totalPages ? (
                    <Link href={href({ page: String(page + 1) })} className="rounded border border-border px-2 py-1 hover:bg-surface-muted">
                      ›
                    </Link>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>

        {selected ? (
          <aside className="min-w-0">
            <TicketDetail id={selected} session={session} compact closeHref={href({ ticket: null })} />
          </aside>
        ) : null}
      </div>
    </>
  );
}
