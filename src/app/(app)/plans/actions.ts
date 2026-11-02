'use server';

import { z } from 'zod';
import { revalidatePath } from 'next/cache';
import { requirePermission } from '@/lib/auth/session';
import { createServerSupabase } from '@/lib/supabase/server';
import {
  checkbox,
  describeDbError,
  fieldErrorsFrom,
  nullIfBlank,
  numberOrNull,
  type ActionState,
} from '@/lib/forms';
import type { FeatureTier } from '@/lib/supabase/database.types';

const money = z
  .string()
  .trim()
  .optional()
  .refine((value) => !value || (Number.isFinite(Number(value)) && Number(value) >= 0), 'Enter a positive amount');

const planSchema = z.object({
  id: z.string().uuid(),
  name_en: z.string().trim().min(2, 'Required').max(80),
  name_ar: z.string().trim().min(2, 'Required').max(80),
  tagline_en: z.string().trim().max(200).optional(),
  tagline_ar: z.string().trim().max(200).optional(),
  monthly_price: money,
  yearly_price: money,
  trial_days: z.coerce.number().int('Whole days only').min(0).max(365),
});

export async function updatePlan(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const session = await requirePermission('plans.manage');

  const parsed = planSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { fieldErrors: fieldErrorsFrom(parsed.error) };

  const supabase = await createServerSupabase();
  const { error } = await supabase
    .from('plans')
    .update({
      name_en: parsed.data.name_en,
      name_ar: parsed.data.name_ar,
      tagline_en: nullIfBlank(parsed.data.tagline_en),
      tagline_ar: nullIfBlank(parsed.data.tagline_ar),
      monthly_price: numberOrNull(parsed.data.monthly_price),
      yearly_price: numberOrNull(parsed.data.yearly_price),
      trial_days: parsed.data.trial_days,
      is_featured: checkbox(formData, 'is_featured'),
      is_public: checkbox(formData, 'is_public'),
      is_active: checkbox(formData, 'is_active'),
      updated_by: session.profile.id,
    })
    .eq('id', parsed.data.id);

  if (error) return describeDbError(error);

  // Only one plan wears the "most popular" badge.
  if (checkbox(formData, 'is_featured')) {
    await supabase.from('plans').update({ is_featured: false }).neq('id', parsed.data.id).eq('is_featured', true);
  }

  revalidatePath('/plans');
  revalidatePath('/pricing');
  return { ok: true, message: 'Plan saved' };
}

const CHOICES = ['no', 'yes', 'addon', 'basic', 'standard', 'advanced'] as const;
type Choice = (typeof CHOICES)[number];

/**
 * Saves every cell of one plan's column in the grid. The form posts
 * `cell:<featureId>` (one of CHOICES) and, for limits, `limit:<featureId>`.
 */
export async function savePlanGrid(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requirePermission('plans.manage');

  const planId = String(formData.get('plan_id') ?? '');
  if (!z.string().uuid().safeParse(planId).success) return { error: 'Missing plan.' };

  const supabase = await createServerSupabase();
  const { data: features, error: readError } = await supabase.from('features').select('id, kind').eq('is_active', true);
  if (readError) return describeDbError(readError);

  const rows = [];
  const fieldErrors: Record<string, string> = {};

  for (const feature of features ?? []) {
    const raw = formData.get(`cell:${feature.id}`);
    if (raw == null) continue;
    const choice = String(raw) as Choice;
    if (!CHOICES.includes(choice)) continue;

    let limit: number | null = null;
    if (feature.kind === 'limit' && choice === 'yes') {
      const text = nullIfBlank(formData.get(`limit:${feature.id}`));
      if (text !== null) {
        const value = Number(text);
        if (!Number.isInteger(value) || value < 0) {
          fieldErrors[`limit:${feature.id}`] = 'Whole number, 0 or more';
          continue;
        }
        limit = value;
      }
    }

    const isTier = choice === 'basic' || choice === 'standard' || choice === 'advanced';
    rows.push({
      plan_id: planId,
      feature_id: feature.id,
      is_included: choice === 'yes' || isTier,
      is_addon: choice === 'addon',
      tier: isTier ? (choice as FeatureTier) : null,
      limit_value: limit,
    });
  }

  if (Object.keys(fieldErrors).length > 0) {
    return { error: 'Some limits are not valid numbers.', fieldErrors };
  }

  if (rows.length > 0) {
    const { error } = await supabase.from('plan_entitlements').upsert(rows, { onConflict: 'plan_id,feature_id' });
    if (error) return describeDbError(error);
  }

  revalidatePath('/plans');
  revalidatePath(`/plans/${planId}`);
  revalidatePath('/pricing');
  return { ok: true, message: 'Features saved' };
}
