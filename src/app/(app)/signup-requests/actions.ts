'use server';

import { z } from 'zod';
import { revalidatePath } from 'next/cache';
import { requirePermission } from '@/lib/auth/session';
import { createServerSupabase } from '@/lib/supabase/server';
import { describeDbError, type ActionState } from '@/lib/forms';

const reviewSchema = z.object({
  id: z.string().uuid(),
  decision: z.enum(['approved', 'rejected']),
});

/**
 * Records the decision only. Approving does not create a tenant: a platform
 * admin still creates the company and invites the user, exactly as today, so
 * sign-up stays invite-only (0009).
 */
export async function reviewSignupRequest(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const session = await requirePermission('signups.review');

  const parsed = reviewSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: 'Invalid request.' };

  const supabase = await createServerSupabase();
  const { error } = await supabase
    .from('signup_requests')
    .update({
      status: parsed.data.decision,
      reviewed_by: session.profile.id,
      reviewed_at: new Date().toISOString(),
    })
    .eq('id', parsed.data.id)
    .eq('status', 'pending');

  if (error) return describeDbError(error);

  revalidatePath('/signup-requests');
  return { ok: true, message: parsed.data.decision === 'approved' ? 'Approved' : 'Rejected' };
}
