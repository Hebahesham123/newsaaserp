import 'server-only';

import { createServerSupabase } from '@/lib/supabase/server';

/**
 * §Dashboard — which modules a client subscribes to.
 *
 * The dashboard is gated twice: by the modules a client's plan activates, and
 * by the viewer's permissions. This file answers the first question; the card
 * catalogue in `lib/dashboard-cards.ts` combines it with the second, and only
 * the cards that pass both are offered or loaded.
 */

export type ActiveModules = {
  fulfillment: boolean;
  ecommerce: boolean;
  operations: boolean;
};

/**
 * Which modules this company is subscribed to, resolved through plan + overrides.
 *
 * A company with no plan assigned falls back to both operational modules. That
 * keeps every tenant that existed before plans were introduced working exactly
 * as it did, rather than silently emptying their dashboard — and it is also why
 * this screen works before the plan migrations have been applied.
 */
export async function loadActiveModules(companyId: string | null): Promise<ActiveModules> {
  if (!companyId) return { fulfillment: false, ecommerce: false, operations: false };

  const supabase = await createServerSupabase();
  const { data } = await supabase
    .from('company_features')
    .select('feature_code, is_active')
    .eq('company_id', companyId)
    .eq('kind', 'module');

  const active = new Set((data ?? []).filter((row) => row.is_active).map((row) => row.feature_code));

  if (active.size === 0) {
    return { fulfillment: true, ecommerce: true, operations: false };
  }

  return {
    fulfillment: active.has('module_fulfillment'),
    ecommerce: active.has('module_ecommerce'),
    operations: active.has('module_operations'),
  };
}
