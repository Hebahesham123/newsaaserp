import { NextResponse, type NextRequest } from 'next/server';
import { revalidatePath } from 'next/cache';
import { requirePermission } from '@/lib/auth/session';
import { createServerSupabase } from '@/lib/supabase/server';
import { IMPORT_MAX_BYTES, IMPORT_MAX_ROWS } from '@/lib/orders/import-columns';
import { commitProductImport, planProductImport } from '@/lib/products/import';
import { readSpreadsheet, SpreadsheetError } from '@/lib/spreadsheet';

/**
 * `mode=validate` checks the file and reports; `mode=import` checks it again
 * and creates every product whose rows are all valid.
 */
export async function POST(request: NextRequest) {
  const session = await requirePermission('products.import');

  const form = await request.formData();
  const mode = form.get('mode') === 'import' ? 'import' : 'validate';
  if (mode === 'import') await requirePermission('products.create');

  const file = form.get('file');
  if (!(file instanceof File) || file.size === 0) return NextResponse.json({ error: 'Choose a file to upload.' }, { status: 400 });
  if (file.size > IMPORT_MAX_BYTES) return NextResponse.json({ error: 'The file is larger than 10 MB.' }, { status: 400 });

  const supabase = await createServerSupabase();
  let companyId = session.profile.company_id;
  if (!companyId) {
    const requested = String(form.get('company_id') ?? '');
    const { data } = requested
      ? await supabase.from('companies').select('id').eq('id', requested).maybeSingle()
      : { data: null };
    if (!data) return NextResponse.json({ error: 'Select the company to import into.' }, { status: 400 });
    companyId = data.id;
  }

  let sheet;
  try {
    sheet = await readSpreadsheet(await file.arrayBuffer(), file.name);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof SpreadsheetError ? error.message : 'The file could not be read.' },
      { status: 400 },
    );
  }
  if (sheet.rows.length > IMPORT_MAX_ROWS) {
    return NextResponse.json({ error: `Split the file into parts of at most ${IMPORT_MAX_ROWS} rows.` }, { status: 400 });
  }

  const plan = await planProductImport(supabase, companyId, sheet);
  if ('error' in plan) return NextResponse.json({ error: plan.error }, { status: 400 });

  const summary = {
    totalRows: plan.totalRows,
    errorRows: new Set(plan.errors.map((e) => e.row)).size,
    errors: plan.errors.slice(0, 300),
    errorCount: plan.errors.length,
    products: plan.products.length,
    units: plan.products.reduce((sum, p) => sum + 1 + p.variants.length, 0),
    skipped: plan.skipped,
    preview: plan.products.slice(0, 100).map((p) => ({
      sku: p.sku,
      name_en: p.name_en,
      name_ar: p.name_ar,
      variants: p.variants.length,
      price: (p.base ?? p.variants[0]).price,
      image: p.base?.image ?? p.variants.find((v) => v.image)?.image ?? null,
    })),
  };

  if (mode === 'validate') return NextResponse.json(summary);

  const result = await commitProductImport(supabase, plan, session.profile.id);
  revalidatePath('/products');
  return NextResponse.json({ ...summary, result });
}
