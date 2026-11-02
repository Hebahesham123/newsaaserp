import Link from 'next/link';
import type { Route } from 'next';
import { can, requireSession } from '@/lib/auth/session';
import { getDictionary, getLocale } from '@/i18n/server';
import { createServerSupabase } from '@/lib/supabase/server';
import { Badge, Card, CardHeaderRow, Table, Td, Th, Tr, toneForStatus } from '@/components/ui';
import { RaiseTicketButton } from './raise-ticket-dialog';
import { priorityTone } from './shared';

/**
 * The tickets raised on one order, for the order workspace. Fetches its own
 * rows so the order page needs only to place it; renders nothing for a viewer
 * who can neither see nor raise tickets.
 */
export async function OrderTicketsCard({ orderId, orderNumber }: { orderId: string; orderNumber: string }) {
  const session = await requireSession();
  const canView = can(session, 'tickets.view');
  const canCreate = can(session, 'tickets.create');
  if (!canView && !canCreate) return null;

  const t = await getDictionary();
  const locale = await getLocale();
  const supabase = await createServerSupabase();

  const { data } = await supabase
    .from('ticket_board')
    .select('id, ticket_number, type_name_en, type_name_ar, status, priority, sla_breached, responsible_user_name')
    .eq('order_id', orderId)
    .order('opened_at', { ascending: false })
    .limit(20);

  const rows = data ?? [];

  return (
    <Card>
      <CardHeaderRow title={t.tickets.orderTickets}>
        {canCreate ? <RaiseTicketButton orderId={orderId} orderNumber={orderNumber} iconOnly={false} /> : null}
      </CardHeaderRow>
      {rows.length === 0 ? (
        <p className="px-5 py-4 text-sm text-ink-subtle">{t.tickets.noTickets}</p>
      ) : (
        <Table>
          <thead>
            <tr>
              <Th>{t.tickets.ticketNumber}</Th>
              <Th>{t.tickets.type}</Th>
              <Th>{t.tickets.priority}</Th>
              <Th>{t.tickets.status}</Th>
              <Th>{t.tickets.responsible}</Th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <Tr key={row.id}>
                <Td>
                  <Link href={`/tickets/${row.id}` as Route} className="tnum font-medium text-brand hover:underline" dir="ltr">
                    {row.ticket_number}
                  </Link>
                  {row.sla_breached ? (
                    <Badge tone="danger" className="ms-2 text-[10px]">
                      {t.tickets.breached}
                    </Badge>
                  ) : null}
                </Td>
                <Td>{locale === 'ar' ? row.type_name_ar : row.type_name_en}</Td>
                <Td>
                  <Badge tone={priorityTone(row.priority)}>{t.ticketPriority[row.priority]}</Badge>
                </Td>
                <Td>
                  <Badge tone={toneForStatus(row.status)}>{t.ticketStatus[row.status]}</Badge>
                </Td>
                <Td>{row.responsible_user_name ?? '—'}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      )}
    </Card>
  );
}
