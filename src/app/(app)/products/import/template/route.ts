import { NextResponse, type NextRequest } from 'next/server';
import { requirePermission } from '@/lib/auth/session';
import { PRODUCT_IMPORT_COLUMNS } from '@/lib/products/import-columns';
import { buildWorkbook, toCsv, XLSX_TYPE } from '@/lib/spreadsheet';

/** The product import template, built from PRODUCT_IMPORT_COLUMNS. `?format=csv` for CSV. */
export async function GET(request: NextRequest) {
  await requirePermission('products.import');

  const headers = PRODUCT_IMPORT_COLUMNS.map((column) => column.header);
  const examples = [0, 1, 2].map((i) => PRODUCT_IMPORT_COLUMNS.map((column) => column.example[i]));

  if (request.nextUrl.searchParams.get('format') === 'csv') {
    return new NextResponse(toCsv([headers, ...examples]), {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="product-import-template.csv"',
      },
    });
  }

  const workbook = await buildWorkbook([
    {
      name: 'Products',
      columns: PRODUCT_IMPORT_COLUMNS.map((column) => ({ header: column.header, width: column.width, required: column.required })),
      rows: examples,
      textColumns: true,
    },
    {
      name: 'Instructions',
      columns: [
        { header: 'Column', width: 20 },
        { header: 'العمود', width: 20 },
        { header: 'Required', width: 10 },
        { header: 'Notes', width: 70 },
      ],
      rows: [
        ...PRODUCT_IMPORT_COLUMNS.map((column) => [column.header, column.headerAr, column.required ? 'Yes' : 'No', column.note]),
        [],
        ['One row per sellable unit. Leave Variant SKU blank for a simple product.', '', '', ''],
        ['Repeat the Product SKU on each variant row of the same product.', '', '', ''],
        ['Existing SKUs are not updated; those rows are reported as errors.', '', '', ''],
        ['Delete the example rows before uploading.', '', '', ''],
      ],
    },
  ]);

  return new NextResponse(workbook, {
    headers: {
      'Content-Type': XLSX_TYPE,
      'Content-Disposition': 'attachment; filename="product-import-template.xlsx"',
    },
  });
}
