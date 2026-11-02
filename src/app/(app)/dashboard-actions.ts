'use server';

import { revalidatePath } from 'next/cache';
import { can, requireSession } from '@/lib/auth/session';
import { createServerSupabase } from '@/lib/supabase/server';
import { describeDbError, type ActionState } from '@/lib/forms';
import { CARDS } from '@/lib/dashboard-cards';

const SCREEN = 'dashboard';

/**
 * Saves which dashboard cards a person sees, in order.
 *
 * Stored in `user_table_preferences` under screen 'dashboard': the same
 * personal, unnamed "how I left it" preference the orders columns use. The
 * list is intersected with the cards the viewer's permissions allow on the
 * way in, so a hand-made request cannot persist a card they may not see.
 * Module gates are applied again on render, per company being viewed.
 */
export async function saveDashboardLayout(keys: string[]): Promise<ActionState> {
  const session = await requireSession();

  const allowed = new Set(
    CARDS.filter((card) => card.permissions.some((code) => can(session, code))).map((card) => card.key),
  );
  const cards = [...new Set(keys.map(String))].filter((key) => allowed.has(key));

  const supabase = await createServerSupabase();
  const { error } = await supabase.from('user_table_preferences').upsert(
    {
      company_id: session.profile.company_id,
      user_id: session.profile.id,
      screen: SCREEN,
      columns: cards,
    },
    { onConflict: 'user_id,screen' },
  );

  if (error) return describeDbError(error);

  revalidatePath('/');
  return { ok: true };
}

/** Drops the saved layout, so the default card set returns. */
export async function resetDashboardLayout(): Promise<ActionState> {
  const session = await requireSession();
  const supabase = await createServerSupabase();

  const { error } = await supabase
    .from('user_table_preferences')
    .delete()
    .eq('user_id', session.profile.id)
    .eq('screen', SCREEN);

  if (error) return describeDbError(error);

  revalidatePath('/');
  return { ok: true };
}
