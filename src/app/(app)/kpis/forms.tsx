'use client';

import { useActionState } from 'react';
import { Upload } from 'lucide-react';
import { useI18n } from '@/i18n/provider';
import { EntityForm, type FieldSpec } from '@/components/form/entity-form';
import { Button, Field, Input, Notice, Table, Td, Th, Tr } from '@/components/ui';
import { saveKpiDefinition, saveKpiEntry } from '../departments/kpi-actions';
import { importKpiEntries, type KpiImportState } from './actions';

export type Option = { id: string; name: string };

const FREQUENCIES = ['daily', 'weekly', 'monthly', 'quarterly'] as const;
const DIRECTIONS = ['higher_is_better', 'lower_is_better'] as const;
const SUBJECTS = ['user', 'team', 'department', 'role'] as const;

export type LibraryKpiDraft = {
  id: string;
  department_id: string;
  code: string;
  name_en: string;
  name_ar: string;
  unit: string | null;
  frequency: string;
  direction: string;
  default_target: number | null;
  weight: number;
  default_subject: string;
  description: string | null;
  sort_order: number;
  is_active: boolean;
};

/**
 * The library's create/edit form. Same action as the department KPI tab, with
 * the owner department chosen here rather than implied by the page.
 */
export function LibraryKpiForm({ departments, kpi }: { departments: Option[]; kpi?: LibraryKpiDraft }) {
  const { t } = useI18n();
  const editing = kpi != null;

  const subjectLabel = {
    user: t.kpi.subjectUser,
    team: t.kpi.subjectTeam,
    department: t.kpi.subjectDepartment,
    role: t.kpiMgmt.subjectRole,
  } as const;

  const fields: FieldSpec[] = [
    ...(editing ? ([{ kind: 'hidden', name: 'id', value: kpi.id }] as FieldSpec[]) : []),
    {
      kind: 'select',
      name: 'department_id',
      label: t.kpiMgmt.owner,
      defaultValue: kpi?.department_id,
      required: true,
      full: true,
      options: departments.map((d) => ({ value: d.id, label: d.name })),
    },
    { kind: 'text', name: 'code', label: t.common.code, defaultValue: kpi?.code, required: true, dir: 'ltr', placeholder: 'confirmation_rate' },
    { kind: 'text', name: 'unit', label: t.kpi.unit, defaultValue: kpi?.unit, placeholder: '%' },
    { kind: 'text', name: 'name_en', label: t.companies.nameEn, defaultValue: kpi?.name_en, required: true },
    { kind: 'text', name: 'name_ar', label: t.companies.nameAr, defaultValue: kpi?.name_ar, required: true, dir: 'rtl' },
    {
      kind: 'select',
      name: 'frequency',
      label: t.kpi.frequency,
      defaultValue: kpi?.frequency ?? 'monthly',
      required: true,
      options: FREQUENCIES.map((value) => ({ value, label: t.kpiFrequency[value] })),
    },
    {
      kind: 'select',
      name: 'direction',
      label: t.kpi.direction,
      defaultValue: kpi?.direction ?? 'higher_is_better',
      required: true,
      options: DIRECTIONS.map((value) => ({ value, label: t.kpiDirection[value] })),
      hint: t.kpi.directionHint,
    },
    {
      kind: 'text',
      name: 'default_target',
      label: t.kpi.defaultTarget,
      type: 'number',
      step: '0.01',
      defaultValue: kpi?.default_target,
      hint: t.kpi.defaultTargetHint,
    },
    {
      kind: 'text',
      name: 'weight',
      label: t.kpiMgmt.weight,
      type: 'number',
      step: '0.1',
      min: 0.1,
      defaultValue: kpi?.weight ?? 1,
      hint: t.kpiMgmt.weightHint,
    },
    {
      kind: 'select',
      name: 'default_subject',
      label: t.kpiMgmt.defaultSubject,
      defaultValue: kpi?.default_subject ?? 'user',
      options: SUBJECTS.map((value) => ({ value, label: subjectLabel[value] })),
    },
    { kind: 'text', name: 'sort_order', label: t.catalog.sortOrder, type: 'number', defaultValue: kpi?.sort_order ?? 0 },
    { kind: 'textarea', name: 'description', label: t.common.description, defaultValue: kpi?.description, rows: 2, full: true },
    { kind: 'checkbox', name: 'is_active', label: t.common.active, defaultChecked: kpi?.is_active ?? true },
  ];

  return (
    <EntityForm
      action={saveKpiDefinition}
      title={editing ? t.kpi.editKpi : t.kpi.createKpi}
      fields={fields}
      trigger={editing ? t.common.edit : t.kpi.createKpi}
      triggerIcon={editing ? 'pencil' : 'plus'}
      triggerVariant={editing ? 'ghost' : 'primary'}
      triggerSize={editing ? 'sm' : 'md'}
      submitLabel={editing ? t.common.saveChanges : t.common.create}
      size="lg"
    />
  );
}

/** Record one result for any KPI and any subject in the company. */
export function ResultForm({
  kpis,
  departments,
  teams,
  users,
  roles,
  defaultKpiId,
}: {
  kpis: Option[];
  departments: Option[];
  teams: Option[];
  users: Option[];
  roles: Option[];
  defaultKpiId?: string;
}) {
  const { t } = useI18n();

  const subjectOptions = [
    ...users.map((u) => ({ value: `user:${u.id}`, label: `${t.kpi.subjectUser} — ${u.name}` })),
    ...teams.map((x) => ({ value: `team:${x.id}`, label: `${t.kpi.subjectTeam} — ${x.name}` })),
    ...departments.map((d) => ({ value: `department:${d.id}`, label: `${t.kpi.subjectDepartment} — ${d.name}` })),
    ...roles.map((r) => ({ value: `role:${r.id}`, label: `${t.kpiMgmt.subjectRole} — ${r.name}` })),
  ];

  const fields: FieldSpec[] = [
    {
      kind: 'select',
      name: 'kpi_id',
      label: t.kpi.title,
      defaultValue: defaultKpiId,
      required: true,
      full: true,
      options: kpis.map((k) => ({ value: k.id, label: k.name })),
    },
    { kind: 'select', name: 'subject_ref', label: t.kpi.subject, required: true, full: true, options: subjectOptions },
    { kind: 'text', name: 'period_start', label: t.kpi.periodStart, type: 'date', required: true },
    { kind: 'text', name: 'period_end', label: t.kpi.periodEnd, type: 'date', required: true },
    { kind: 'text', name: 'target_value', label: t.kpi.target, type: 'number', step: '0.01', hint: t.kpi.targetHint },
    { kind: 'text', name: 'actual_value', label: t.kpi.actual, type: 'number', step: '0.01' },
    { kind: 'textarea', name: 'note', label: t.common.notes, rows: 2, full: true },
  ];

  return (
    <EntityForm
      action={saveKpiEntry}
      title={t.kpi.recordResult}
      fields={fields}
      trigger={t.kpi.recordResult}
      triggerVariant="secondary"
      submitLabel={t.common.save}
      size="lg"
    />
  );
}

const INITIAL: KpiImportState = {};

export function ImportResultsForm() {
  const { t } = useI18n();
  const [state, formAction, pending] = useActionState(importKpiEntries, INITIAL);

  return (
    <div className="space-y-4">
      <form action={formAction} className="flex flex-wrap items-end gap-3">
        <div className="min-w-64 flex-1">
          <Field label={t.kpiMgmt.importFile} required>
            <Input type="file" name="file" accept=".csv,text/csv" required />
          </Field>
        </div>
        <Button type="submit" disabled={pending}>
          <Upload className="size-4" aria-hidden />
          {t.kpiMgmt.importRun}
        </Button>
      </form>

      {state.error ? <Notice tone="danger">{state.error}</Notice> : null}

      {state.ok ? (
        <Notice tone={state.failures && state.failures.length > 0 ? 'warning' : 'success'}>
          {t.kpiMgmt.importDone}: {state.imported ?? 0} · {t.kpiMgmt.importFailed}: {state.failures?.length ?? 0}
        </Notice>
      ) : null}

      {state.failures && state.failures.length > 0 ? (
        <div>
          <p className="mb-2 text-sm font-medium text-ink">{t.kpiMgmt.importErrors}</p>
          <Table>
            <thead>
              <tr>
                <Th className="w-20">{t.kpiMgmt.row}</Th>
                <Th>{t.kpiMgmt.error}</Th>
              </tr>
            </thead>
            <tbody>
              {state.failures.map((failure) => (
                <Tr key={`${failure.row}-${failure.message}`}>
                  <Td className="tnum">{failure.row}</Td>
                  <Td className="text-danger">{failure.message}</Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        </div>
      ) : null}
    </div>
  );
}
