'use server';

import { z } from 'zod';
import { createAdminSupabase } from '@/lib/supabase/server';
import { fieldErrorsFrom, nullIfBlank, numberOrNull } from '@/lib/forms';

export type SignupState = {
  ok?: boolean;
  error?: 'failed';
  fieldErrors?: Record<string, string>;
};

const schema = z.object({
  plan: z.string().trim().max(40).optional(),
  cycle: z.enum(['monthly', 'yearly']).catch('monthly'),
  company_name: z.string().trim().min(2, 'Required').max(200),
  contact_name: z.string().trim().min(2, 'Required').max(200),
  email: z.string().trim().toLowerCase().email('Enter a valid email').max(200),
  phone: z.string().trim().max(40).optional(),
  country: z.string().trim().max(80).optional(),
  expected_orders: z
    .string()
    .trim()
    .optional()
    .refine((value) => !value || (Number.isInteger(Number(value)) && Number(value) >= 0), 'Whole number'),
  message: z.string().trim().max(2000).optional(),
  // Honeypot: hidden from people, filled in by bots.
  website: z.string().optional(),
});

/**
 * Stores a request from the public pricing page.
 *
 * There is no session here, so the insert uses the service-role client — but
 * only after validation, and it writes nothing except one `pending` row. It
 * never creates an auth user or a company: sign-up stays invite-only.
 */
export async function submitSignupRequest(_prev: SignupState, formData: FormData): Promise<SignupState> {
  const parsed = schema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { fieldErrors: fieldErrorsFrom(parsed.error) };

  // Pretend success to a bot; store nothing.
  if (parsed.data.website) return { ok: true };

  try {
    const supabase = createAdminSupabase();

    // One open request per email is enough; a resubmission is not a new lead.
    const { data: existing } = await supabase
      .from('signup_requests')
      .select('id')
      .eq('email', parsed.data.email)
      .eq('status', 'pending')
      .limit(1);
    if (existing && existing.length > 0) return { ok: true };

    let planId: string | null = null;
    if (parsed.data.plan) {
      const { data: plan } = await supabase
        .from('plans')
        .select('id')
        .eq('code', parsed.data.plan)
        .eq('is_active', true)
        .maybeSingle();
      planId = plan?.id ?? null;
    }

    const { error } = await supabase.from('signup_requests').insert({
      plan_id: planId,
      billing_cycle: parsed.data.cycle,
      company_name: parsed.data.company_name,
      contact_name: parsed.data.contact_name,
      email: parsed.data.email,
      phone: nullIfBlank(parsed.data.phone),
      country: nullIfBlank(parsed.data.country),
      expected_orders_per_month: numberOrNull(parsed.data.expected_orders),
      message: nullIfBlank(parsed.data.message),
    });

    if (error) return { error: 'failed' };
    return { ok: true };
  } catch {
    return { error: 'failed' };
  }
}
