'use server';

import { revalidatePath } from 'next/cache';
import { requirePermission } from '@/lib/auth/session';
import { createServerSupabase } from '@/lib/supabase/server';
import { runImport } from '@/lib/orders/import';
import type { ActionState } from '@/lib/forms';

/** Step 4 → 5: create the orders from every fully valid order reference. */
export async function runOrderImport(importId: string): Promise<ActionState & { created?: number; failed?: number }> {
  const session = await requirePermission('orders.import');
  // Creating the orders is still creating orders.
  await requirePermission('orders.create');

  const supabase = await createServerSupabase();
  const result = await runImport(supabase, { importId, actorId: session.profile.id });
  if ('error' in result) return { error: result.error };

  revalidatePath('/orders');
  revalidatePath('/orders/import');
  revalidatePath('/');
  return { ok: true, created: result.created, failed: result.failed };
}

/** Abandon a validated import without creating anything. */
export async function cancelOrderImport(importId: string): Promise<ActionState> {
  await requirePermission('orders.import');
  const supabase = await createServerSupabase();
  const { error } = await supabase
    .from('order_imports')
    .update({ status: 'cancelled' })
    .eq('id', importId)
    .eq('status', 'validated');
  if (error) return { error: error.message };
  revalidatePath('/orders/import');
  return { ok: true };
}
