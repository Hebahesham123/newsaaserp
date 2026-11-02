import { requirePermission } from '@/lib/auth/session';
import { getDictionary } from '@/i18n/server';
import { Breadcrumb, PageHeader } from '@/components/ui';
import { TicketDetail } from '../ticket-detail';

export default async function TicketPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await requirePermission('tickets.view');
  const { id } = await params;
  const t = await getDictionary();

  return (
    <>
      <PageHeader
        breadcrumb={<Breadcrumb items={[{ label: t.tickets.title, href: '/tickets' }, { label: t.tickets.ticketNumber }]} />}
        title={t.tickets.ticketInfo}
      />
      <TicketDetail id={id} session={session} />
    </>
  );
}
