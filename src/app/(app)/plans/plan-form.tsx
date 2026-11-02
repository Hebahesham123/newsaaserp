'use client';

import { useI18n } from '@/i18n/provider';
import { EntityForm, type FieldSpec } from '@/components/form/entity-form';
import { Notice } from '@/components/ui';
import { updatePlan } from './actions';

export type PlanDraft = {
  id: string;
  name_en: string;
  name_ar: string;
  tagline_en: string | null;
  tagline_ar: string | null;
  monthly_price: number | null;
  yearly_price: number | null;
  currency: string;
  trial_days: number;
  is_featured: boolean;
  is_public: boolean;
  is_active: boolean;
  is_sample_pricing: boolean;
};

export function PlanForm({ plan }: { plan: PlanDraft }) {
  const { t } = useI18n();
  const s = t.subscriptions;

  const fields: FieldSpec[] = [
    { kind: 'hidden', name: 'id', value: plan.id },
    { kind: 'text', name: 'name_ar', label: t.companies.nameAr, defaultValue: plan.name_ar, required: true },
    { kind: 'text', name: 'name_en', label: t.companies.nameEn, defaultValue: plan.name_en, required: true, dir: 'ltr' },
    { kind: 'text', name: 'tagline_ar', label: s.taglineAr, defaultValue: plan.tagline_ar },
    { kind: 'text', name: 'tagline_en', label: s.taglineEn, defaultValue: plan.tagline_en, dir: 'ltr' },
    {
      kind: 'text',
      name: 'monthly_price',
      type: 'number',
      step: '0.01',
      min: 0,
      label: `${s.monthlyPrice} (${plan.currency})`,
      defaultValue: plan.monthly_price,
      dir: 'ltr',
    },
    {
      kind: 'text',
      name: 'yearly_price',
      type: 'number',
      step: '0.01',
      min: 0,
      label: `${s.yearlyPrice} (${plan.currency})`,
      defaultValue: plan.yearly_price,
      dir: 'ltr',
    },
    {
      kind: 'text',
      name: 'trial_days',
      type: 'number',
      step: '1',
      min: 0,
      max: 365,
      label: s.trialDays,
      defaultValue: plan.trial_days,
      required: true,
      dir: 'ltr',
    },
    { kind: 'checkbox', name: 'is_featured', label: s.featured, defaultChecked: plan.is_featured, full: true },
    { kind: 'checkbox', name: 'is_public', label: s.publicPlan, defaultChecked: plan.is_public, full: true },
    { kind: 'checkbox', name: 'is_active', label: s.activePlan, defaultChecked: plan.is_active, full: true },
  ];

  return (
    <EntityForm
      action={updatePlan}
      title={s.editPlan}
      fields={fields}
      trigger={s.editPlan}
      triggerIcon="pencil"
      triggerVariant="secondary"
      triggerSize="sm"
      submitLabel={t.common.saveChanges}
      banner={plan.is_sample_pricing ? <Notice tone="warning">{s.samplePricingNotice}</Notice> : undefined}
    />
  );
}
