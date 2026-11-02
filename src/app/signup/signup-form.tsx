'use client';

import Link from 'next/link';
import type { Route } from 'next';
import { useActionState } from 'react';
import { useFormStatus } from 'react-dom';
import { CheckCircle2 } from 'lucide-react';
import { useI18n } from '@/i18n/provider';
import { Button, Field, Input, Notice, Textarea } from '@/components/ui';
import { submitSignupRequest, type SignupState } from './actions';

function SubmitButton() {
  const { t } = useI18n();
  const { pending } = useFormStatus();
  return (
    <Button type="submit" disabled={pending} className="w-full">
      {pending ? t.subscriptions.sending : t.subscriptions.sendRequest}
    </Button>
  );
}

export function SignupForm({ plan, cycle }: { plan: string; cycle: 'monthly' | 'yearly' }) {
  const { t } = useI18n();
  const s = t.subscriptions;
  const [state, formAction] = useActionState<SignupState, FormData>(submitSignupRequest, {});
  const err = state.fieldErrors ?? {};

  if (state.ok) {
    return (
      <div className="rounded-card border border-border bg-surface p-6 text-center">
        <CheckCircle2 className="mx-auto size-10 text-brand" aria-hidden />
        <h2 className="mt-3 text-base font-semibold text-ink">{s.thanksTitle}</h2>
        <p className="mt-2 text-sm text-ink-muted">{s.thanksBody}</p>
        <Link href={'/pricing' as Route} className="mt-5 inline-block text-sm text-brand hover:underline">
          {s.backToPlans}
        </Link>
      </div>
    );
  }

  return (
    <form action={formAction} className="rounded-card border border-border bg-surface p-6">
      {state.error ? (
        <div className="mb-4">
          <Notice tone="danger">{s.requestFailed}</Notice>
        </div>
      ) : null}

      <input type="hidden" name="plan" value={plan} />
      <input type="hidden" name="cycle" value={cycle} />
      {/* Honeypot — visually hidden, skipped by keyboard and screen readers. */}
      <div aria-hidden className="absolute -left-[9999px] h-0 w-0 overflow-hidden">
        <label>
          Website
          <input type="text" name="website" tabIndex={-1} autoComplete="off" />
        </label>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={s.companyName} required error={err.company_name}>
          <Input name="company_name" required autoComplete="organization" />
        </Field>
        <Field label={s.contactName} required error={err.contact_name}>
          <Input name="contact_name" required autoComplete="name" />
        </Field>
        <Field label={s.email} required error={err.email}>
          <Input type="email" name="email" required autoComplete="email" dir="ltr" />
        </Field>
        <Field label={s.phone} error={err.phone}>
          <Input type="tel" name="phone" autoComplete="tel" dir="ltr" />
        </Field>
        <Field label={s.country} error={err.country}>
          <Input name="country" autoComplete="country-name" />
        </Field>
        <Field label={s.expectedOrders} error={err.expected_orders}>
          <Input type="number" name="expected_orders" min={0} step={1} dir="ltr" />
        </Field>
        <div className="sm:col-span-2">
          <Field label={s.message} error={err.message}>
            <Textarea name="message" rows={3} />
          </Field>
        </div>
      </div>

      <div className="mt-5">
        <SubmitButton />
      </div>
      <p className="mt-4 text-center text-sm text-ink-muted">
        {s.haveAccount}{' '}
        <Link href="/login" className="text-brand hover:underline">
          {s.signIn}
        </Link>
      </p>
    </form>
  );
}
