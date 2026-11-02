import Link from 'next/link';
import type { Route } from 'next';
import { requirePermission } from '@/lib/auth/session';
import { getDictionary, getLocale } from '@/i18n/server';
import { createServerSupabase } from '@/lib/supabase/server';
import { Badge, Breadcrumb, Card, CardHeaderRow, EmptyState, PageHeader, Table, Td, Th, Tr, toneForStatus } from '@/components/ui';
import { DateTime } from '@/components/status-badge';
import { ORDER_IMPORT_COLUMNS } from '@/lib/orders/import-columns';
import { groupLines, loadImportLines, type RowError } from '@/lib/orders/import';
import { ImportWizard, type WizardBatch } from './wizard';

/**
 * Bulk Order Import — the five-step wizard and the import history.
 *
 * Steps 1–2 live in the browser. From step 3 on, the state is the stored
 * import itself (`?id=`), so a refresh, a back button or a colleague opening
 * the same link all land on the same step with the same numbers.
 */
export default async function OrderImportPage({
  searchParams,
}: {
  searchParams: Promise<{ id?: string; step?: string }>;
}) {
  const session = await requirePermission('orders.import');
  const { id, step } = await searchParams;
  const t = await getDictionary();
  const locale = await getLocale();
  const supabase = await createServerSupabase();
  const ti = t.orderImport;

  const headerFor = new Map<string, string>(
    ORDER_IMPORT_COLUMNS.map((column) => [column.key, locale === 'ar' ? column.headerAr : column.header]),
  );

  let batch: WizardBatch | null = null;

  if (id) {
    const { data } = await supabase
      .from('order_imports')
      .select('id, company_id, file_name, status, total_rows, valid_rows, error_rows, total_items, created_orders, uploaded_at')
      .eq('id', id)
      .maybeSingle();

    if (data) {
      const lines = await loadImportLines(supabase, data.id);
      const groups = groupLines(lines);
      const orderIds = groups.map((g) => g.order_id).filter((v): v is string => v != null).slice(0, 100);
      const { data: orders } = orderIds.length
        ? await supabase.from('orders').select('id, order_number').in('id', orderIds)
        : { data: [] as { id: string; order_number: string }[] };
      const numberOf = new Map((orders ?? []).map((row) => [row.id, row.order_number]));
      const { data: company } = await supabase.from('companies').select('base_currency').eq('id', data.company_id).maybeSingle();

      const errors = lines
        .filter((line) => !line.is_valid)
        .flatMap((line) =>
          (line.errors as RowError[]).map((error) => ({
            row: line.row_number,
            title:
              error.field === 'order'
                ? ti.orderRefused
                : (error.code === 'missing' ? ti.missingField : ti.invalidField).replace(
                    '{field}',
                    headerFor.get(error.field) ?? error.field,
                  ),
            message: error.message,
          })),
        );

      const importable = groups.filter((g) => g.importable);
      batch = {
        id: data.id,
        fileName: data.file_name,
        status: data.status,
        totalRows: data.total_rows,
        validRows: data.valid_rows,
        errorRows: data.error_rows,
        totalItems: data.total_items,
        createdOrders: data.created_orders,
        currency: company?.base_currency ?? 'EGP',
        errors: errors.slice(0, 300),
        errorCount: errors.length,
        groups: importable.slice(0, 200).map((g) => ({
          reference: g.reference,
          customer: g.customer,
          phone: g.phone,
          items: g.items,
          total: g.total,
          orderId: g.order_id,
          orderNumber: g.order_id ? (numberOf.get(g.order_id) ?? null) : null,
        })),
        orderCount: importable.length,
        skippedOrders: groups.length - importable.length,
        orderValue: importable.reduce((sum, g) => sum + g.total, 0),
        importItems: importable.reduce((sum, g) => sum + g.items, 0),
        failedOrders: groups.filter((g) => !g.order_id).length,
        createdItems: groups.filter((g) => g.order_id).reduce((sum, g) => sum + g.items, 0),
      };
    }
  }

  const initialStep: 1 | 3 | 4 | 5 = !batch
    ? 1
    : batch.status === 'completed' || batch.status === 'completed_with_errors'
      ? 5
      : step === 'preview'
        ? 4
        : 3;

  const { data: companies } = session.profile.company_id
    ? { data: [] as { id: string; name_en: string; name_ar: string }[] }
    : await supabase.from('companies').select('id, name_en, name_ar').is('archived_at', null).order('name_en');

  const { data: history } = await supabase
    .from('order_imports')
    .select('id, file_name, status, total_rows, valid_rows, error_rows, created_orders, uploaded_at, uploaded_by')
    .order('uploaded_at', { ascending: false })
    .limit(20);

  const uploaderIds = [...new Set((history ?? []).map((row) => row.uploaded_by).filter((v): v is string => v != null))];
  const { data: uploaders } = uploaderIds.length
    ? await supabase.from('app_users').select('id, full_name').in('id', uploaderIds)
    : { data: [] as { id: string; full_name: string }[] };
  const uploaderName = new Map((uploaders ?? []).map((row) => [row.id, row.full_name]));

  return (
    <>
      <PageHeader
        breadcrumb={<Breadcrumb items={[{ label: t.nav.orders, href: '/orders' }, { label: ti.title }]} />}
        title={ti.title}
        subtitle={ti.subtitle}
      />

      <ImportWizard
        key={batch ? `${batch.id}-${initialStep}` : 'new'}
        batch={batch}
        initialStep={initialStep}
        companies={(companies ?? []).map((row) => ({ id: row.id, name: locale === 'ar' ? row.name_ar : row.name_en }))}
      />

      <Card className="mt-6">
        <CardHeaderRow title={ti.history} />
        {(history ?? []).length === 0 ? (
          <EmptyState title={ti.noHistory} />
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <thead>
                <tr>
                  <Th>{ti.file}</Th>
                  <Th>{ti.uploadedAt}</Th>
                  <Th>{ti.uploadedBy}</Th>
                  <Th>{ti.status}</Th>
                  <Th className="text-end">{ti.totalRows}</Th>
                  <Th className="text-end">{ti.validRows}</Th>
                  <Th className="text-end">{ti.errorRows}</Th>
                  <Th className="text-end">{ti.createdOrders}</Th>
                </tr>
              </thead>
              <tbody>
                {(history ?? []).map((row) => (
                  <Tr key={row.id}>
                    <Td>
                      <Link href={`/orders/import?id=${row.id}` as Route} className="font-medium text-brand hover:underline">
                        {row.file_name}
                      </Link>
                    </Td>
                    <Td>
                      <DateTime value={row.uploaded_at} />
                    </Td>
                    <Td>{row.uploaded_by ? (uploaderName.get(row.uploaded_by) ?? '—') : '—'}</Td>
                    <Td>
                      <Badge tone={toneForStatus(row.status)}>{ti.statuses[row.status]}</Badge>
                    </Td>
                    <Td className="tnum text-end">{row.total_rows}</Td>
                    <Td className="tnum text-end">{row.valid_rows}</Td>
                    <Td className="tnum text-end">{row.error_rows}</Td>
                    <Td className="tnum text-end">{row.created_orders}</Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          </div>
        )}
      </Card>
    </>
  );
}
