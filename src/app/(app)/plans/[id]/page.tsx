import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { requirePermission } from '@/lib/auth/session';
import { getDictionary, getLocale } from '@/i18n/server';
import { createServerSupabase } from '@/lib/supabase/server';
import { Breadcrumb, Card, CardHeaderRow, Notice, PageHeader } from '@/components/ui';
import { cellChoice, cellValue, loadPlanGrid } from '@/lib/plans';
import { PlanForm } from '../plan-form';
import { PlanGridForm, type GridRow } from './grid-form';

/** One plan's column of the grid, editable. */
export default async function PlanDetailPage({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('plans.manage');
  const { id } = await params;
  const t = await getDictionary();
  const locale = await getLocale();
  const s = t.subscriptions;
  const supabase = await createServerSupabase();

  const grid = await loadPlanGrid(supabase);
  const plan = grid.plans.find((row) => row.id === id);
  if (!plan) notFound();

  const labelFor = { module: s.groupModule, limit: s.groupLimit, feature: s.groupFeature } as const;
  const groups = grid.groups.map((group) => ({
    label: labelFor[group.kind],
    rows: group.features.map<GridRow>((feature) => {
      const cell = grid.cell(plan.id, feature.id);
      return {
        id: feature.id,
        name: locale === 'ar' ? feature.name_ar : feature.name_en,
        kind: feature.kind,
        choice: cellChoice(cellValue(feature, cell)),
        limit: cell?.limit_value ?? null,
      };
    }),
  }));

  const planName = locale === 'ar' ? plan.name_ar : plan.name_en;

  return (
    <>
      <PageHeader
        title={planName}
        subtitle={s.gridTitle}
        breadcrumb={<Breadcrumb items={[{ label: s.plansTitle, href: '/plans' as Route }, { label: planName }]} />}
        actions={<PlanForm plan={plan} />}
      />

      <div className="mb-4">
        <Notice tone="info">{s.gridHint}</Notice>
      </div>

      <Card>
        <CardHeaderRow title={s.gridTitle} />
        <PlanGridForm planId={plan.id} groups={groups} />
      </Card>
    </>
  );
}
