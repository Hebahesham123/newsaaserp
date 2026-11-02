'use server';

import { revalidatePath } from 'next/cache';
import { requirePermission } from '@/lib/auth/session';
import { createServerSupabase } from '@/lib/supabase/server';
import { KPI_IMPORT_COLUMNS, parseCsv } from '@/lib/kpi/scorecard';

export type KpiImportState = {
  ok?: boolean;
  error?: string;
  imported?: number;
  failures?: { row: number; message: string }[];
};

const SUBJECT_TYPES = ['user', 'team', 'department', 'role'] as const;
type SubjectType = (typeof SUBJECT_TYPES)[number];

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_ROWS = 2_000;
const MAX_BYTES = 2 * 1024 * 1024;

/**
 * Bulk KPI results from a CSV.
 *
 * Each row is validated and written on its own, so one bad line does not lose
 * the rest — and the person fixing the file gets the line number and reason.
 * Every code is resolved within the viewer's own company (RLS decides what is
 * readable), so a file can never write into another tenant.
 */
export async function importKpiEntries(_prev: KpiImportState, formData: FormData): Promise<KpiImportState> {
  const session = await requirePermission('kpi.record');

  const file = formData.get('file');
  if (!(file instanceof File) || file.size === 0) return { error: 'Choose a CSV file.' };
  if (file.size > MAX_BYTES) return { error: 'The file is larger than 2 MB.' };

  const rows = parseCsv(await file.text());
  if (rows.length < 2) return { error: 'The file has no data rows.' };

  const header = rows[0].map((cell) => cell.trim().toLowerCase());
  const index = Object.fromEntries(KPI_IMPORT_COLUMNS.map((col) => [col, header.indexOf(col)])) as Record<
    (typeof KPI_IMPORT_COLUMNS)[number],
    number
  >;
  const missing = (['kpi_code', 'subject_type', 'subject', 'period_start', 'period_end'] as const).filter(
    (col) => index[col] < 0,
  );
  if (missing.length > 0) return { error: `Missing column(s): ${missing.join(', ')}` };

  const body = rows.slice(1, MAX_ROWS + 1);
  const supabase = await createServerSupabase();

  // Resolve every code once, up front.
  const [{ data: kpis }, { data: users }, { data: teams }, { data: departments }, { data: roles }] =
    await Promise.all([
      supabase.from('kpi_definitions').select('id, code, company_id, archived_at'),
      supabase.from('app_users').select('id, email, company_id').is('archived_at', null),
      supabase.from('teams').select('id, code, company_id').is('archived_at', null),
      supabase.from('departments').select('id, code, company_id').is('archived_at', null),
      supabase.from('roles').select('id, code, company_id').not('company_id', 'is', null),
    ]);

  // A platform admin may see several tenants; everyone else sees one. Codes
  // must resolve inside the KPI's own company either way.
  const key = (company: string, code: string) => `${company}|${code.trim().toLowerCase()}`;
  const kpiByCode = new Map<string, { id: string; company_id: string }[]>();
  for (const k of kpis ?? []) {
    if (k.archived_at) continue;
    const list = kpiByCode.get(k.code.toLowerCase()) ?? [];
    list.push({ id: k.id, company_id: k.company_id });
    kpiByCode.set(k.code.toLowerCase(), list);
  }
  const lookups: Record<SubjectType, Map<string, string>> = {
    user: new Map((users ?? []).filter((u) => u.company_id).map((u) => [key(u.company_id!, u.email), u.id])),
    team: new Map((teams ?? []).map((x) => [key(x.company_id, x.code), x.id])),
    department: new Map((departments ?? []).map((x) => [key(x.company_id, x.code), x.id])),
    role: new Map((roles ?? []).filter((r) => r.company_id).map((r) => [key(r.company_id!, r.code), r.id])),
  };
  const column: Record<SubjectType, 'user_id' | 'team_id' | 'department_id' | 'role_id'> = {
    user: 'user_id',
    team: 'team_id',
    department: 'department_id',
    role: 'role_id',
  };

  const failures: { row: number; message: string }[] = [];
  let imported = 0;

  for (let i = 0; i < body.length; i++) {
    const line = body[i];
    const rowNumber = i + 2;
    const cell = (col: (typeof KPI_IMPORT_COLUMNS)[number]) => (index[col] >= 0 ? (line[index[col]] ?? '').trim() : '');

    const code = cell('kpi_code').toLowerCase();
    const candidates = kpiByCode.get(code) ?? [];
    if (candidates.length === 0) {
      failures.push({ row: rowNumber, message: `KPI '${cell('kpi_code')}' not found` });
      continue;
    }
    const subjectType = cell('subject_type').toLowerCase() as SubjectType;
    if (!(SUBJECT_TYPES as readonly string[]).includes(subjectType)) {
      failures.push({ row: rowNumber, message: 'subject_type must be user, team, department or role' });
      continue;
    }

    // Codes are unique per department, so the same code in two departments
    // (or, for a platform admin, two companies) is ambiguous.
    if (candidates.length > 1) {
      failures.push({ row: rowNumber, message: `KPI code '${cell('kpi_code')}' is used by more than one department` });
      continue;
    }
    const kpi = candidates[0];

    const subjectId = lookups[subjectType].get(key(kpi.company_id, cell('subject')));
    if (!subjectId) {
      failures.push({ row: rowNumber, message: `${subjectType} '${cell('subject')}' not found` });
      continue;
    }

    const start = cell('period_start');
    const end = cell('period_end');
    if (!ISO_DATE.test(start) || !ISO_DATE.test(end)) {
      failures.push({ row: rowNumber, message: 'Dates must be YYYY-MM-DD' });
      continue;
    }
    if (end < start) {
      failures.push({ row: rowNumber, message: 'period_end is before period_start' });
      continue;
    }

    const num = (text: string) => (text === '' ? null : Number(text));
    const target = num(cell('target'));
    const actual = num(cell('actual'));
    if ((target != null && !Number.isFinite(target)) || (actual != null && !Number.isFinite(actual))) {
      failures.push({ row: rowNumber, message: 'target and actual must be numbers' });
      continue;
    }

    const subjectColumn = column[subjectType];

    // Update when the subject already has this period, otherwise insert. Done
    // as two steps because the uniqueness is enforced by partial indexes,
    // which an upsert cannot target through the API.
    const { data: existing } = await supabase
      .from('kpi_entries')
      .select('id')
      .eq('kpi_id', kpi.id)
      .eq(subjectColumn, subjectId)
      .eq('period_start', start)
      .maybeSingle();

    const values = {
      period_end: end,
      target_value: target,
      actual_value: actual,
      note: cell('note') || null,
    };

    const { error } = existing
      ? await supabase
          .from('kpi_entries')
          .update({ ...values, updated_by: session.profile.id })
          .eq('id', existing.id)
      : await supabase.from('kpi_entries').insert({
          ...values,
          kpi_id: kpi.id,
          company_id: kpi.company_id,
          subject: subjectType,
          [subjectColumn]: subjectId,
          period_start: start,
          created_by: session.profile.id,
        });

    if (error) failures.push({ row: rowNumber, message: error.message });
    else imported++;
  }

  if (rows.length - 1 > MAX_ROWS) {
    failures.push({ row: MAX_ROWS + 2, message: `Only the first ${MAX_ROWS} rows are imported per file` });
  }

  revalidatePath('/kpis');
  return { ok: true, imported, failures };
}
