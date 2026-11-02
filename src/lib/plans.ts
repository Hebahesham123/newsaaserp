import 'server-only';

import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  Database,
  FeatureRow,
  PlanEntitlementRow,
  PlanRow,
} from '@/lib/supabase/database.types';

/**
 * The plan comparison grid, read once and shared by the in-app Plans screen
 * and the public pricing page. Plans, features and cells are all rows (0023),
 * so nothing here names Basic / Grow / Pro.
 */
export type PlanGrid = {
  plans: PlanRow[];
  /** Grouped in display order: modules, then limits, then features. */
  groups: { kind: FeatureRow['kind']; features: FeatureRow[] }[];
  cell: (planId: string, featureId: string) => PlanEntitlementRow | undefined;
};

/** One cell of the grid, reduced to what the UI renders. */
export type CellValue =
  | { kind: 'no' }
  | { kind: 'yes' }
  | { kind: 'addon' }
  | { kind: 'tier'; tier: NonNullable<PlanEntitlementRow['tier']> }
  | { kind: 'limit'; value: number | null };

export async function loadPlanGrid(
  supabase: SupabaseClient<Database>,
  options: { publicOnly?: boolean; activeOnly?: boolean } = {},
): Promise<PlanGrid> {
  let planQuery = supabase.from('plans').select('*').order('sort_order').order('name_en');
  if (options.activeOnly) planQuery = planQuery.eq('is_active', true);
  if (options.publicOnly) planQuery = planQuery.eq('is_public', true);

  const [{ data: plans }, { data: features }, { data: cells }] = await Promise.all([
    planQuery,
    supabase.from('features').select('*').eq('is_active', true).order('sort_order'),
    supabase.from('plan_entitlements').select('*'),
  ]);

  const byKey = new Map<string, PlanEntitlementRow>();
  for (const row of cells ?? []) byKey.set(`${row.plan_id}:${row.feature_id}`, row);

  const order: FeatureRow['kind'][] = ['module', 'limit', 'feature'];
  const groups = order
    .map((kind) => ({ kind, features: (features ?? []).filter((feature) => feature.kind === kind) }))
    .filter((group) => group.features.length > 0);

  return {
    plans: plans ?? [],
    groups,
    cell: (planId, featureId) => byKey.get(`${planId}:${featureId}`),
  };
}

export function cellValue(feature: FeatureRow, row: PlanEntitlementRow | undefined): CellValue {
  if (!row) return { kind: 'no' };
  if (row.is_addon) return { kind: 'addon' };
  if (!row.is_included) return { kind: 'no' };
  if (feature.kind === 'limit') return { kind: 'limit', value: row.limit_value };
  if (row.tier) return { kind: 'tier', tier: row.tier };
  return { kind: 'yes' };
}

/** The value a grid-editor select starts on, and the one it posts back. */
export function cellChoice(value: CellValue): string {
  switch (value.kind) {
    case 'no':
      return 'no';
    case 'yes':
      return 'yes';
    case 'addon':
      return 'addon';
    case 'tier':
      return value.tier;
    case 'limit':
      return 'yes';
  }
}

/** Monthly or yearly price for a plan, or null when it is not priced yet. */
export function planPrice(plan: PlanRow, cycle: 'monthly' | 'yearly'): number | null {
  return cycle === 'yearly' ? plan.yearly_price : plan.monthly_price;
}

export function formatMoney(value: number | null, currency: string, locale: string): string {
  if (value == null) return '—';
  return new Intl.NumberFormat(locale === 'ar' ? 'ar-EG' : 'en-EG', {
    style: 'currency',
    currency,
    maximumFractionDigits: 0,
  }).format(value);
}
