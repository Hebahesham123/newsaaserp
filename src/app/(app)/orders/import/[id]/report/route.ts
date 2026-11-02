import { NextResponse, type NextRequest } from 'next/server';
import { requirePermission } from '@/lib/auth/session';
import { createServerSupabase } from '@/lib/supabase/server';
import { ORDER_IMPORT_COLUMNS } from '@/lib/orders/import-columns';
import { loadImportLines } from '@/lib/orders/import';
import { buildWorkbook, XLSX_TYPE } from '@/lib/spreadsheet';

/**
 * The error report: every line that did not become an order, with its
 * original values and the reason, laid out in the template's own columns so
 * the person can fix the cells and upload this same file again.
 */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  await requirePermission('orders.import');
  const { id } = await params;
  const supabase = await createServerSupabase();

  const { data: batch } = await supabase.from('order_imports').select('id, file_name').eq('id', id).maybeSingle();
  if (!batch) return NextResponse.json({ error: 'Import not found.' }, { status: 404 });

  const lines = (await loadImportLines(supabase, id)).filter((line) => !line.order_id);
  // A valid line whose sibling failed was also not imported; say why.
  const failedRefs = new Set(lines.filter((line) => !line.is_valid).map((line) => line.order_reference));

  const rows = lines
    .filter((line) => !line.is_valid || failedRefs.has(line.order_reference))
    .map((line) => [
      ...ORDER_IMPORT_COLUMNS.map((column) => line.raw.values[column.key] ?? ''),
      line.row_number,
      line.is_valid
        ? 'Skipped: another line of this order has errors'
        : line.errors.map((error) => error.message).join('; '),
    ]);

  const workbook = await buildWorkbook([
    {
      name: 'Errors',
      columns: [
        ...ORDER_IMPORT_COLUMNS.map((column) => ({ header: column.header, width: column.width, required: column.required })),
        { header: 'Original Row', width: 12 },
        { header: 'Error', width: 60 },
      ],
      rows,
      textColumns: true,
    },
  ]);

  const base = batch.file_name.replace(/\.[^.]+$/, '');
  return new NextResponse(workbook, {
    headers: {
      'Content-Type': XLSX_TYPE,
      'Content-Disposition': `attachment; filename="${encodeURIComponent(base)}-errors.xlsx"`,
    },
  });
}
