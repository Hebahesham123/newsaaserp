import { NextResponse, type NextRequest } from 'next/server';
import { requirePermission } from '@/lib/auth/session';
import { ORDER_IMPORT_COLUMNS } from '@/lib/orders/import-columns';
import { buildWorkbook, toCsv, XLSX_TYPE } from '@/lib/spreadsheet';

/**
 * Step 1 of the import wizard: the template. Built from ORDER_IMPORT_COLUMNS
 * so the file people fill in can never disagree with what upload expects.
 * `?format=csv` gives the same columns as CSV.
 */
export async function GET(request: NextRequest) {
  await requirePermission('orders.import');

  const format = request.nextUrl.searchParams.get('format') === 'csv' ? 'csv' : 'xlsx';
  const headers = ORDER_IMPORT_COLUMNS.map((column) => column.header);
  const examples = [0, 1, 2].map((i) => ORDER_IMPORT_COLUMNS.map((column) => column.example[i]));

  if (format === 'csv') {
    return new NextResponse(toCsv([headers, ...examples]), {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="order-import-template.csv"',
      },
    });
  }

  const workbook = await buildWorkbook([
    {
      name: 'Orders',
      columns: ORDER_IMPORT_COLUMNS.map((column) => ({
        header: column.header,
        width: column.width,
        required: column.required,
      })),
      rows: examples,
      textColumns: true,
    },
    {
      name: 'Instructions',
      columns: [
        { header: 'Column', width: 24 },
        { header: 'العمود', width: 22 },
        { header: 'Required', width: 10 },
        { header: 'Notes', width: 70 },
      ],
      rows: [
        ...ORDER_IMPORT_COLUMNS.map((column) => [
          column.header,
          column.headerAr,
          column.required ? 'Yes' : 'No',
          column.note,
        ]),
        [],
        ['Each row is one product line. Rows with the same Order Reference become one order.', '', '', ''],
        ['Do not rename the columns. Green headers are required.', '', '', ''],
        ['Invalid rows are skipped and listed in the validation step.', '', '', ''],
        ['Delete the three example rows before uploading.', '', '', ''],
      ],
    },
  ]);

  return new NextResponse(workbook, {
    headers: {
      'Content-Type': XLSX_TYPE,
      'Content-Disposition': 'attachment; filename="order-import-template.xlsx"',
    },
  });
}
