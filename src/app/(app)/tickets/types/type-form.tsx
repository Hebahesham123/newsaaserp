'use client';

import { useI18n } from '@/i18n/provider';
import { EntityForm, type FieldSpec } from '@/components/form/entity-form';
import type {
  SlaClock,
  TicketPriority,
  TicketResponsibleParty,
} from '@/lib/supabase/database.types';
import { createTicketType, updateTicketType } from '../actions';

export type TicketTypeDraft = {
  id: string;
  code: string;
  name_en: string;
  name_ar: string;
  description: string | null;
  sla_clock: SlaClock;
  sla_hours: number | null;
  requires_sla_breach: boolean;
  default_priority: TicketPriority;
  kpi_id: string | null;
  kpi_weight: number;
  responsible_party: TicketResponsibleParty;
  assigned_department_id: string | null;
  assigned_team_id: string | null;
  sort_order: number;
  is_active: boolean;
};

type Option = { id: string; name: string };

const CLOCKS: SlaClock[] = ['none', 'confirmation', 'warehouse', 'shipping', 'delivery', 'return', 'settlement'];
const PRIORITIES: TicketPriority[] = ['low', 'medium', 'high', 'urgent'];
const PARTIES: TicketResponsibleParty[] = ['order_owner', 'team_leader', 'department_manager', 'reporter', 'manual'];

/**
 * One ticket rule, laid out in the order the chain reads:
 * type → SLA gate → severity / routing → KPI rule → who bears it.
 */
export function TicketTypeForm({
  type,
  departments,
  teams,
  kpis,
  companies,
}: {
  type?: TicketTypeDraft;
  departments: Option[];
  teams: Option[];
  kpis: Option[];
  companies?: Option[];
}) {
  const { t } = useI18n();
  const editing = type != null;

  const fields: FieldSpec[] = [
    ...(editing ? ([{ kind: 'hidden', name: 'id', value: type.id }] as FieldSpec[]) : []),
    ...(!editing && companies
      ? ([
          {
            kind: 'select',
            name: 'company_id',
            label: t.merchants.company,
            placeholder: t.merchants.selectCompany,
            required: true,
            full: true,
            options: companies.map((company) => ({ value: company.id, label: company.name })),
          },
        ] as FieldSpec[])
      : []),
    { kind: 'text', name: 'code', label: t.tickets.code, defaultValue: type?.code, required: true, dir: 'ltr', placeholder: 'delayed_confirmation' },
    { kind: 'text', name: 'sort_order', label: t.tickets.sortOrder, type: 'number', defaultValue: type?.sort_order ?? 0 },
    { kind: 'text', name: 'name_en', label: t.tickets.nameEn, defaultValue: type?.name_en, required: true, dir: 'ltr' },
    { kind: 'text', name: 'name_ar', label: t.tickets.nameAr, defaultValue: type?.name_ar, required: true },
    { kind: 'textarea', name: 'description', label: t.common.description, defaultValue: type?.description, rows: 2 },

    { kind: 'section', label: t.tickets.sla },
    {
      kind: 'select',
      name: 'sla_clock',
      label: t.tickets.slaClock,
      required: true,
      defaultValue: type?.sla_clock ?? 'none',
      options: CLOCKS.map((value) => ({ value, label: t.slaClock[value] })),
    },
    { kind: 'text', name: 'sla_hours', label: t.tickets.slaHours, type: 'number', step: '0.5', min: 0, defaultValue: type?.sla_hours },
    {
      kind: 'checkbox',
      name: 'requires_sla_breach',
      label: t.tickets.requiresBreach,
      hint: t.tickets.requiresBreachHint,
      defaultChecked: type?.requires_sla_breach ?? true,
      full: true,
    },

    { kind: 'section', label: t.tickets.routing },
    {
      kind: 'select',
      name: 'default_priority',
      label: t.tickets.severity,
      required: true,
      defaultValue: type?.default_priority ?? 'medium',
      options: PRIORITIES.map((value) => ({ value, label: t.ticketPriority[value] })),
      full: true,
    },
    {
      kind: 'select',
      name: 'assigned_department_id',
      label: t.tickets.routeDepartment,
      placeholder: t.tickets.routeFallback,
      defaultValue: type?.assigned_department_id,
      options: departments.map((row) => ({ value: row.id, label: row.name })),
    },
    {
      kind: 'select',
      name: 'assigned_team_id',
      label: t.tickets.routeTeam,
      placeholder: t.tickets.routeFallback,
      defaultValue: type?.assigned_team_id,
      options: teams.map((row) => ({ value: row.id, label: row.name })),
    },

    { kind: 'section', label: t.tickets.kpiSection },
    {
      kind: 'select',
      name: 'kpi_id',
      label: t.tickets.kpiRule,
      placeholder: '—',
      defaultValue: type?.kpi_id,
      options: kpis.map((row) => ({ value: row.id, label: row.name })),
    },
    { kind: 'text', name: 'kpi_weight', label: t.tickets.kpiWeight, type: 'number', step: '0.01', min: 0, defaultValue: type?.kpi_weight ?? 1 },
    {
      kind: 'select',
      name: 'responsible_party',
      label: t.tickets.responsibleParty,
      required: true,
      defaultValue: type?.responsible_party ?? 'order_owner',
      options: PARTIES.map((value) => ({ value, label: t.ticketParty[value] })),
      full: true,
    },
    { kind: 'checkbox', name: 'is_active', label: t.tickets.active, defaultChecked: type?.is_active ?? true, full: true },
  ];

  return (
    <EntityForm
      action={editing ? updateTicketType : createTicketType}
      title={editing ? t.tickets.editType : t.tickets.newType}
      description={t.tickets.rulesSubtitle}
      fields={fields}
      trigger={editing ? t.common.edit : t.tickets.newType}
      triggerIcon={editing ? 'pencil' : 'plus'}
      triggerVariant={editing ? 'ghost' : 'primary'}
      triggerSize={editing ? 'sm' : 'md'}
      size="lg"
    />
  );
}
