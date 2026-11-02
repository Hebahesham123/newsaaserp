'use client';

import { useI18n } from '@/i18n/provider';
import { EntityForm, type FieldSpec } from '@/components/form/entity-form';
import { Notice } from '@/components/ui';
import type { SubscriptionStatus } from '@/lib/supabase/database.types';
import { changeCompanyPlan, changeSubscriptionStatus } from './actions';

type Option = { value: string; label: string };

export function useSubscriptionStatusLabel() {
  const { t } = useI18n();
  const s = t.subscriptions;
  return (status: SubscriptionStatus) =>
    ({
      trial: s.statusTrial,
      active: s.statusActive,
      past_due: s.statusPastDue,
      cancelled: s.statusCancelled,
      expired: s.statusExpired,
    })[status];
}

export function ChangePlanForm({
  companyId,
  currentPlanId,
  currentCycle,
  plans,
  today,
}: {
  companyId: string;
  currentPlanId: string | null;
  currentCycle: 'monthly' | 'yearly' | null;
  plans: Option[];
  /** The server's date, so the default does not depend on the browser clock. */
  today: string;
}) {
  const { t } = useI18n();
  const s = t.subscriptions;
  const statusLabel = useSubscriptionStatusLabel();

  const fields: FieldSpec[] = [
    { kind: 'hidden', name: 'company_id', value: companyId },
    {
      kind: 'select',
      name: 'plan_id',
      label: s.plan,
      required: true,
      defaultValue: currentPlanId,
      options: plans,
      full: true,
    },
    {
      kind: 'select',
      name: 'billing_cycle',
      label: s.cycle,
      required: true,
      defaultValue: currentCycle ?? 'monthly',
      options: [
        { value: 'monthly', label: s.monthly },
        { value: 'yearly', label: s.yearly },
      ],
    },
    {
      kind: 'select',
      name: 'status',
      label: s.status,
      required: true,
      defaultValue: 'active',
      options: (['trial', 'active', 'past_due'] as const).map((value) => ({ value, label: statusLabel(value) })),
    },
    { kind: 'text', name: 'price', type: 'number', step: '0.01', min: 0, label: s.price, hint: s.priceHint, dir: 'ltr' },
    { kind: 'text', name: 'starts_on', type: 'date', label: s.startsOn, defaultValue: today, required: true, dir: 'ltr' },
    { kind: 'textarea', name: 'note', label: s.note, full: true, rows: 2 },
  ];

  return (
    <EntityForm
      action={changeCompanyPlan}
      title={currentPlanId ? s.changePlan : s.assignPlan}
      fields={fields}
      trigger={currentPlanId ? s.changePlan : s.assignPlan}
      triggerIcon={currentPlanId ? 'pencil' : 'plus'}
      triggerVariant={currentPlanId ? 'ghost' : 'secondary'}
      triggerSize="sm"
      submitLabel={t.common.save}
      banner={currentPlanId ? <Notice tone="info">{s.changePlanBanner}</Notice> : undefined}
    />
  );
}

export function ChangeStatusForm({
  companyId,
  currentStatus,
}: {
  companyId: string;
  currentStatus: SubscriptionStatus;
}) {
  const { t } = useI18n();
  const s = t.subscriptions;
  const statusLabel = useSubscriptionStatusLabel();

  const fields: FieldSpec[] = [
    { kind: 'hidden', name: 'company_id', value: companyId },
    {
      kind: 'select',
      name: 'status',
      label: s.status,
      required: true,
      defaultValue: currentStatus,
      options: (['trial', 'active', 'past_due', 'cancelled', 'expired'] as const).map((value) => ({
        value,
        label: statusLabel(value),
      })),
      full: true,
    },
    { kind: 'textarea', name: 'note', label: s.note, full: true, rows: 2 },
  ];

  return (
    <EntityForm
      action={changeSubscriptionStatus}
      title={s.changeStatus}
      fields={fields}
      trigger={s.changeStatus}
      triggerIcon="none"
      triggerVariant="ghost"
      triggerSize="sm"
      size="sm"
      submitLabel={t.common.save}
    />
  );
}
