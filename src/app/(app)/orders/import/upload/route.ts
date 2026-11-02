import { NextResponse, type NextRequest } from 'next/server';
import { revalidatePath } from 'next/cache';
import { requirePermission } from '@/lib/auth/session';
import { createServerSupabase } from '@/lib/supabase/server';
import { IMPORT_MAX_BYTES, IMPORT_MAX_ROWS } from '@/lib/orders/import-columns';
import { validateAndStore } from '@/lib/orders/import';
import { readSpreadsheet, SpreadsheetError } from '@/lib/spreadsheet';

/**
 * Step 2 → 3: receive the file, validate every row and store the result.
 *
 * A route handler rather than a server action because a server action's body
 * is capped well below the 10 MB the wizard promises.
 */
export async function POST(request: NextRequest) {
  const session = await requirePermission('orders.import');

  const form = await request.formData();
  const file = form.get('file');
  if (!(file instanceof File) || file.size === 0) {
    return NextResponse.json({ error: 'Choose a file to upload.' }, { status: 400 });
  }
  if (file.size > IMPORT_MAX_BYTES) {
    return NextResponse.json({ error: 'The file is larger than 10 MB.' }, { status: 400 });
  }

  // A company user imports into their own company, whatever the form says.
  let companyId = session.profile.company_id;
  const supabase = await createServerSupabase();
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
    const message = error instanceof SpreadsheetError ? error.message : 'The file could not be read.';
    return NextResponse.json({ error: message }, { status: 400 });
  }

  if (sheet.rows.length > IMPORT_MAX_ROWS) {
    return NextResponse.json(
      { error: `The file has ${sheet.rows.length} rows; split it into files of at most ${IMPORT_MAX_ROWS}.` },
      { status: 400 },
    );
  }

  const result = await validateAndStore(supabase, {
    companyId,
    fileName: file.name,
    fileSize: file.size,
    sheet,
    actorId: session.profile.id,
  });

  if ('error' in result) return NextResponse.json({ error: result.error }, { status: 400 });

  revalidatePath('/orders/import');
  return NextResponse.json({ importId: result.importId });
}
