'use server';

import { z } from 'zod';
import { revalidatePath } from 'next/cache';
import { requirePermission } from '@/lib/auth/session';
import { createServerSupabase } from '@/lib/supabase/server';
import { describeDbError, fieldErrorsFrom, nullIfBlank, numberOrNull, type ActionState } from '@/lib/forms';

const changePlanSchema = z.object({
  company_id: z.string().uuid('Choose a company'),
  plan_id: z.string().uuid('Choose a plan'),
  billing_cycle: z.enum(['monthly', 'yearly']),
  status: z.enum(['trial', 'active', 'past_due']),
  price: z
    .string()
    .trim()
    .optional()
    .refine((value) => !value || (Number.isFinite(Number(value)) && Number(value) >= 0), 'Enter a positive amount'),
  starts_on: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose a date'),
  note: z.string().trim().max(500).optional(),
});

/** Closes the current subscription and opens a new one, in the database. */
export async function changeCompanyPlan(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requirePermission('subscriptions.manage');

  const parsed = changePlanSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { fieldErrors: fieldErrorsFrom(parsed.error) };

  const supabase = await createServerSupabase();
  const { error } = await supabase.rpc('change_company_plan', {
    p_company_id: parsed.data.company_id,
    p_plan_id: parsed.data.plan_id,
    p_billing_cycle: parsed.data.billing_cycle,
    p_status: parsed.data.status,
    p_price: numberOrNull(parsed.data.price),
    p_starts_on: parsed.data.starts_on,
    p_note: nullIfBlank(parsed.data.note),
  });

  if (error) return describeDbError(error);

  revalidatePath('/subscriptions');
  revalidatePath('/companies');
  revalidatePath('/plans');
  revalidatePath('/');
  return { ok: true, message: 'Plan updated' };
}

const statusSchema = z.object({
  company_id: z.string().uuid(),
  status: z.enum(['trial', 'active', 'past_due', 'cancelled', 'expired']),
  note: z.string().trim().max(500).optional(),
});

export async function changeSubscriptionStatus(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requirePermission('subscriptions.manage');

  const parsed = statusSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { fieldErrors: fieldErrorsFrom(parsed.error) };

  const supabase = await createServerSupabase();
  const { error } = await supabase.rpc('set_subscription_status', {
    p_company_id: parsed.data.company_id,
    p_status: parsed.data.status,
    p_note: nullIfBlank(parsed.data.note),
  });

  if (error) return describeDbError(error);

  revalidatePath('/subscriptions');
  revalidatePath('/companies');
  return { ok: true, message: 'Subscription updated' };
}
