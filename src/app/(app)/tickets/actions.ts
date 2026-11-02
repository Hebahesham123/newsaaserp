'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { can, requirePermission, requireSession } from '@/lib/auth/session';
import { createServerSupabase } from '@/lib/supabase/server';
import { resolveCompanyId } from '@/lib/actions';
import {
  checkbox,
  describeDbError,
  fieldErrorsFrom,
  nullIfBlank,
  numberOrNull,
  type ActionState,
} from '@/lib/forms';
import type {
  SlaClock,
  TicketPriority,
  TicketResponsibleParty,
  TicketStatus,
} from '@/lib/supabase/database.types';

const STATUSES = ['open', 'in_progress', 'resolved', 'closed'] as const satisfies readonly TicketStatus[];
const PRIORITIES = ['low', 'medium', 'high', 'urgent'] as const satisfies readonly TicketPriority[];
const CLOCKS = [
  'none', 'confirmation', 'warehouse', 'shipping', 'delivery', 'return', 'settlement',
] as const satisfies readonly SlaClock[];
const PARTIES = [
  'order_owner', 'team_leader', 'department_manager', 'reporter', 'manual',
] as const satisfies readonly TicketResponsibleParty[];

function revalidateTickets(id?: string | null, orderId?: string | null) {
  revalidatePath('/tickets');
  if (id) revalidatePath(`/tickets/${id}`);
  if (orderId) revalidatePath(`/orders/${orderId}`);
}

/* -------------------------------------------------------------------------- */
/* Raise ticket                                                               */
/* -------------------------------------------------------------------------- */

export type RaiseTicketContext = {
  order: {
    id: string;
    order_number: string;
    customer_name: string | null;
    customer_phone: string | null;
    store_name: string | null;
  } | null;
  types: {
    id: string;
    code: string;
    name_en: string;
    name_ar: string;
    description: string | null;
    sla_clock: SlaClock;
    sla_hours: number | null;
    requires_sla_breach: boolean;
    default_priority: TicketPriority;
  }[];
  openTickets: { id: string; ticket_number: string; type_name_en: string; type_name_ar: string; status: TicketStatus }[];
  error?: string;
};

/**
 * Loaded when the dialog opens rather than by every page that shows the button.
 * The orders list renders one button per row; fetching the order summary and
 * the type list once, on demand, keeps that list a single query.
 */
export async function loadRaiseTicketContext(orderId: string): Promise<RaiseTicketContext> {
  const session = await requireSession();
  if (!can(session, 'tickets.create')) {
    return { order: null, types: [], openTickets: [], error: 'Your permissions do not allow raising tickets.' };
  }

  const supabase = await createServerSupabase();
  const { data: order } = await supabase
    .from('orders')
    .select('id, company_id, store_id, order_number, customer_name, customer_phone')
    .eq('id', orderId)
    .maybeSingle();

  if (!order) {
    return { order: null, types: [], openTickets: [], error: 'Order not found, or you do not have access to it.' };
  }

  const [{ data: types }, { data: openTickets }, { data: store }] = await Promise.all([
    supabase
      .from('ticket_types')
      .select('id, code, name_en, name_ar, description, sla_clock, sla_hours, requires_sla_breach, default_priority')
      .eq('company_id', order.company_id)
      .eq('is_active', true)
      .order('sort_order')
      .order('name_en'),
    supabase
      .from('ticket_board')
      .select('id, ticket_number, type_name_en, type_name_ar, status')
      .eq('order_id', orderId)
      .in('status', ['open', 'in_progress'])
      .order('opened_at', { ascending: false }),
    order.store_id
      ? supabase.from('stores').select('name').eq('id', order.store_id).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);

  const storeName = store?.name ?? null;

  return {
    order: {
      id: order.id,
      order_number: order.order_number,
      customer_name: order.customer_name,
      customer_phone: order.customer_phone,
      store_name: storeName,
    },
    types: (types ?? []) as RaiseTicketContext['types'],
    openTickets: (openTickets ?? []) as RaiseTicketContext['openTickets'],
  };
}

const raiseSchema = z.object({
  order_id: z.string().uuid('Missing order'),
  ticket_type_id: z.string().uuid('Choose an issue type'),
  description: z.string().trim().min(5, 'Describe the issue (at least 5 characters)').max(4000),
  attachments: z.string().max(4000).optional(),
});

/** One URL per line; anything that is not a web link is ignored rather than stored. */
function parseLinks(text: string | undefined): { url: string; name: string }[] {
  return (text ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^https?:\/\/\S+$/i.test(line))
    .slice(0, 10)
    .map((url) => ({ url, name: decodeURIComponent(url.split('/').pop()?.split('?')[0] || url) }));
}

function attachmentKind(name: string): 'screenshot' | 'document' | 'call_recording' | 'file' {
  if (/\.(png|jpe?g|gif|webp|heic)$/i.test(name)) return 'screenshot';
  if (/\.(mp3|wav|m4a|ogg|amr)$/i.test(name)) return 'call_recording';
  if (/\.(pdf|docx?|xlsx?|csv|txt)$/i.test(name)) return 'document';
  return 'file';
}

/**
 * The reporter supplies type, description and evidence. Number, routing,
 * priority, SLA state and the responsible person are all derived by the
 * 0028/0032 triggers — and a premature ticket is refused there with a message
 * that says how long is left, which is passed straight back to the dialog.
 */
export async function raiseTicket(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const session = await requirePermission('tickets.create');

  const parsed = raiseSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { fieldErrors: fieldErrorsFrom(parsed.error) };

  const supabase = await createServerSupabase();
  const { data: order } = await supabase
    .from('orders')
    .select('id, company_id')
    .eq('id', parsed.data.order_id)
    .maybeSingle();

  if (!order) return { error: 'Order not found, or you do not have access to it.' };

  // The column default ('medium') is applied before route_ticket runs, so its
  // coalesce to the type's severity never fires. Passing it here is what makes
  // a type's configured severity actually reach the ticket.
  const { data: type } = await supabase
    .from('ticket_types')
    .select('default_priority')
    .eq('id', parsed.data.ticket_type_id)
    .eq('company_id', order.company_id)
    .maybeSingle();

  if (!type) return { fieldErrors: { ticket_type_id: 'Choose an issue type' } };

  const { data: ticket, error } = await supabase
    .from('tickets')
    .insert({
      company_id: order.company_id,
      order_id: order.id,
      ticket_type_id: parsed.data.ticket_type_id,
      priority: type.default_priority,
      description: parsed.data.description,
      raised_by: session.profile.id,
      created_by: session.profile.id,
    })
    .select('id, ticket_number')
    .single();

  if (error || !ticket) return describeDbError(error ?? { message: 'Ticket was not created.' });

  const links = parseLinks(parsed.data.attachments);
  if (links.length > 0) {
    await supabase.from('ticket_attachments').insert(
      links.map((link) => ({
        company_id: order.company_id,
        ticket_id: ticket.id,
        kind: attachmentKind(link.name),
        file_url: link.url,
        file_name: link.name,
        uploaded_by: session.profile.id,
      })),
    );
  }

  revalidateTickets(ticket.id, order.id);
  revalidatePath('/orders');
  return { ok: true, message: `Ticket ${ticket.ticket_number} raised` };
}

/* -------------------------------------------------------------------------- */
/* Working a ticket                                                           */
/* -------------------------------------------------------------------------- */

async function loadTicket(id: string) {
  const supabase = await createServerSupabase();
  const { data } = await supabase
    .from('tickets')
    .select('id, company_id, order_id, status, priority, assigned_team_id, responsible_user_id, supervisor_id, resolution, responsibility_confirmed')
    .eq('id', id)
    .maybeSingle();
  return { supabase, ticket: data };
}

async function logEvent(
  supabase: Awaited<ReturnType<typeof createServerSupabase>>,
  ticket: { id: string; company_id: string },
  actorId: string,
  eventType: string,
  note: string | null,
  payload: Record<string, unknown> = {},
) {
  await supabase.from('ticket_events').insert({
    company_id: ticket.company_id,
    ticket_id: ticket.id,
    event_type: eventType,
    note,
    payload,
    actor_id: actorId,
  });
}

const statusSchema = z.object({
  id: z.string().uuid(),
  status: z.enum(STATUSES, { message: 'Choose a status' }),
  resolution: z.string().trim().max(4000).optional(),
});

export async function changeTicketStatus(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const session = await requireSession();
  const parsed = statusSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { fieldErrors: fieldErrorsFrom(parsed.error) };

  const closing = parsed.data.status === 'resolved' || parsed.data.status === 'closed';
  if (closing && !can(session, 'tickets.resolve')) {
    return { error: 'Resolving or closing a ticket requires the tickets.resolve permission.' };
  }

  const { supabase, ticket } = await loadTicket(parsed.data.id);
  if (!ticket) return { error: 'Ticket not found, or you do not have access to it.' };

  const resolution = nullIfBlank(parsed.data.resolution) ?? ticket.resolution;
  if (closing && !resolution) {
    return { fieldErrors: { resolution: 'A resolved ticket needs a resolution.' } };
  }

  const { error } = await supabase
    .from('tickets')
    .update({ status: parsed.data.status, resolution, updated_by: session.profile.id })
    .eq('id', ticket.id);

  if (error) return describeDbError(error);

  revalidateTickets(ticket.id, ticket.order_id);
  return { ok: true, message: 'Status updated' };
}

const prioritySchema = z.object({
  id: z.string().uuid(),
  priority: z.enum(PRIORITIES, { message: 'Choose a priority' }),
});

export async function changeTicketPriority(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const session = await requirePermission('tickets.manage');
  const parsed = prioritySchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { fieldErrors: fieldErrorsFrom(parsed.error) };

  const { supabase, ticket } = await loadTicket(parsed.data.id);
  if (!ticket) return { error: 'Ticket not found, or you do not have access to it.' };
  if (ticket.priority === parsed.data.priority) return { ok: true, message: 'No change' };

  const { error } = await supabase
    .from('tickets')
    .update({ priority: parsed.data.priority, updated_by: session.profile.id })
    .eq('id', ticket.id);
  if (error) return describeDbError(error);

  await logEvent(supabase, ticket, session.profile.id, 'priority_changed', null, {
    from: ticket.priority,
    to: parsed.data.priority,
  });

  revalidateTickets(ticket.id, ticket.order_id);
  return { ok: true, message: 'Priority updated' };
}

const assignSchema = z.object({
  id: z.string().uuid(),
  assigned_team_id: z.string().optional(),
  responsible_user_id: z.string().optional(),
  supervisor_id: z.string().optional(),
});

/**
 * Reassignment is the manager's lever before responsibility is confirmed: once
 * confirmed, the KPI entry has been written against a person and moving the
 * ticket would leave the penalty on the wrong record, so it is refused.
 */
export async function assignTicket(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const session = await requirePermission('tickets.manage');
  const parsed = assignSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { fieldErrors: fieldErrorsFrom(parsed.error) };

  const { supabase, ticket } = await loadTicket(parsed.data.id);
  if (!ticket) return { error: 'Ticket not found, or you do not have access to it.' };

  const next = {
    assigned_team_id: nullIfBlank(parsed.data.assigned_team_id),
    responsible_user_id: nullIfBlank(parsed.data.responsible_user_id),
    supervisor_id: nullIfBlank(parsed.data.supervisor_id),
  };

  if (ticket.responsibility_confirmed && next.responsible_user_id !== ticket.responsible_user_id) {
    return { error: 'Responsibility is already confirmed; the responsible person can no longer change.' };
  }

  let departmentId: string | null | undefined;
  if (next.assigned_team_id && next.assigned_team_id !== ticket.assigned_team_id) {
    const { data: team } = await supabase
      .from('teams')
      .select('department_id, leader_id')
      .eq('id', next.assigned_team_id)
      .maybeSingle();
    departmentId = team?.department_id ?? null;
    // A team change without an explicit manager hands it to the new leader.
    if (!next.supervisor_id) next.supervisor_id = team?.leader_id ?? null;
  }

  const { error } = await supabase
    .from('tickets')
    .update({
      ...next,
      ...(departmentId !== undefined ? { assigned_department_id: departmentId } : {}),
      updated_by: session.profile.id,
    })
    .eq('id', ticket.id);
  if (error) return describeDbError(error);

  await logEvent(supabase, ticket, session.profile.id, 'assigned', null, {
    from: {
      team: ticket.assigned_team_id,
      responsible: ticket.responsible_user_id,
      supervisor: ticket.supervisor_id,
    },
    to: next,
  });

  revalidateTickets(ticket.id, ticket.order_id);
  return { ok: true, message: 'Assignment updated' };
}

const commentSchema = z.object({
  id: z.string().uuid(),
  note: z.string().trim().min(1, 'Write a comment').max(4000),
  attachments: z.string().max(4000).optional(),
});

export async function addTicketComment(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const session = await requireSession();
  if (!can(session, 'tickets.view') && !can(session, 'tickets.create') && !can(session, 'tickets.manage')) {
    return { error: 'Your permissions do not allow commenting on tickets.' };
  }

  const parsed = commentSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { fieldErrors: fieldErrorsFrom(parsed.error) };

  const { supabase, ticket } = await loadTicket(parsed.data.id);
  if (!ticket) return { error: 'Ticket not found, or you do not have access to it.' };

  await logEvent(supabase, ticket, session.profile.id, 'comment', parsed.data.note);

  const links = parseLinks(parsed.data.attachments);
  if (links.length > 0) {
    const { error } = await supabase.from('ticket_attachments').insert(
      links.map((link) => ({
        company_id: ticket.company_id,
        ticket_id: ticket.id,
        kind: attachmentKind(link.name),
        file_url: link.url,
        file_name: link.name,
        uploaded_by: session.profile.id,
      })),
    );
    if (!error) {
      await logEvent(supabase, ticket, session.profile.id, 'attachment_added', null, {
        count: links.length,
      });
    }
  }

  // First human reply on an open ticket counts as picking it up.
  if (ticket.status === 'open' && can(session, 'tickets.manage')) {
    await supabase
      .from('tickets')
      .update({ status: 'in_progress', updated_by: session.profile.id })
      .eq('id', ticket.id);
  }

  revalidateTickets(ticket.id, ticket.order_id);
  return { ok: true, message: 'Comment added' };
}

/**
 * The only path to a KPI penalty (§4). The trigger writes the entry; this
 * action exists so the confirmation carries a note explaining the decision.
 */
export async function confirmTicketResponsibility(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const session = await requirePermission('tickets.responsibility');
  const id = String(formData.get('id') ?? '');
  const note = nullIfBlank(formData.get('note'));

  const { supabase, ticket } = await loadTicket(id);
  if (!ticket) return { error: 'Ticket not found, or you do not have access to it.' };
  if (ticket.responsibility_confirmed) return { ok: true, message: 'Already confirmed' };
  if (!ticket.responsible_user_id) {
    return { error: 'Assign a responsible person before confirming responsibility.' };
  }

  const { error } = await supabase
    .from('tickets')
    .update({
      responsibility_confirmed: true,
      resolution: ticket.resolution ?? note,
      updated_by: session.profile.id,
    })
    .eq('id', ticket.id);
  if (error) return describeDbError(error);

  if (note) await logEvent(supabase, ticket, session.profile.id, 'comment', note);

  revalidateTickets(ticket.id, ticket.order_id);
  return { ok: true, message: 'Responsibility confirmed — KPI applied' };
}

/* -------------------------------------------------------------------------- */
/* Ticket rules (types)                                                       */
/* -------------------------------------------------------------------------- */

const typeSchema = z
  .object({
    code: z
      .string()
      .trim()
      .min(2, 'At least 2 characters')
      .max(48)
      .regex(/^[a-z0-9_]+$/, 'Lowercase letters, digits and underscore only'),
    name_en: z.string().trim().min(2, 'Required').max(200),
    name_ar: z.string().trim().min(2, 'Required').max(200),
    description: z.string().trim().max(1000).optional(),
    sla_clock: z.enum(CLOCKS),
    sla_hours: z.string().optional(),
    default_priority: z.enum(PRIORITIES),
    kpi_id: z.string().optional(),
    kpi_weight: z.string().optional(),
    responsible_party: z.enum(PARTIES),
    assigned_department_id: z.string().optional(),
    assigned_team_id: z.string().optional(),
    sort_order: z.string().optional(),
  });

function typeValues(data: z.infer<typeof typeSchema>, formData: FormData) {
  const slaHours = numberOrNull(data.sla_hours);
  return {
    code: data.code,
    name_en: data.name_en,
    name_ar: data.name_ar,
    description: nullIfBlank(data.description),
    sla_clock: data.sla_clock,
    sla_hours: data.sla_clock === 'none' ? null : slaHours,
    requires_sla_breach: data.sla_clock !== 'none' && checkbox(formData, 'requires_sla_breach'),
    default_priority: data.default_priority,
    kpi_id: nullIfBlank(data.kpi_id),
    kpi_weight: numberOrNull(data.kpi_weight) ?? 1,
    responsible_party: data.responsible_party,
    assigned_department_id: nullIfBlank(data.assigned_department_id),
    assigned_team_id: nullIfBlank(data.assigned_team_id),
    sort_order: numberOrNull(data.sort_order) ?? 0,
    is_active: checkbox(formData, 'is_active'),
  };
}

function validateType(values: ReturnType<typeof typeValues>): ActionState | null {
  if (values.requires_sla_breach && values.sla_hours == null) {
    return { fieldErrors: { sla_hours: 'Set the SLA hours that must pass before this ticket can be raised.' } };
  }
  if (values.sla_hours != null && values.sla_hours < 0) {
    return { fieldErrors: { sla_hours: 'Must be zero or more.' } };
  }
  if (values.kpi_weight < 0) return { fieldErrors: { kpi_weight: 'Must be zero or more.' } };
  return null;
}

export async function createTicketType(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const session = await requirePermission('tickets.configure');
  const parsed = typeSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { fieldErrors: fieldErrorsFrom(parsed.error) };

  const scope = await resolveCompanyId(session, formData);
  if ('error' in scope) return scope.error;

  const values = typeValues(parsed.data, formData);
  const invalid = validateType(values);
  if (invalid) return invalid;

  const supabase = await createServerSupabase();
  const { error } = await supabase.from('ticket_types').insert({
    ...values,
    company_id: scope.companyId,
    created_by: session.profile.id,
  });

  if (error) return describeDbError(error, { uniqueField: 'code', uniqueMessage: 'This code is already used.' });

  revalidatePath('/tickets/types');
  return { ok: true, message: 'Ticket rule created' };
}

export async function updateTicketType(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const session = await requirePermission('tickets.configure');
  const id = String(formData.get('id') ?? '');
  if (!id) return { error: 'Missing ticket type id.' };

  const parsed = typeSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { fieldErrors: fieldErrorsFrom(parsed.error) };

  const values = typeValues(parsed.data, formData);
  const invalid = validateType(values);
  if (invalid) return invalid;

  const supabase = await createServerSupabase();
  const { error } = await supabase
    .from('ticket_types')
    .update({ ...values, updated_by: session.profile.id })
    .eq('id', id);

  if (error) return describeDbError(error, { uniqueField: 'code', uniqueMessage: 'This code is already used.' });

  revalidatePath('/tickets/types');
  return { ok: true, message: 'Ticket rule updated' };
}

/** Types are never deleted: tickets reference them and keep their history. */
export async function toggleTicketType(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const session = await requirePermission('tickets.configure');
  const id = String(formData.get('id') ?? '');
  const active = formData.get('active') === '1';

  const supabase = await createServerSupabase();
  const { error } = await supabase
    .from('ticket_types')
    .update({ is_active: active, updated_by: session.profile.id })
    .eq('id', id);

  if (error) return describeDbError(error);
  revalidatePath('/tickets/types');
  return { ok: true, message: active ? 'Activated' : 'Deactivated' };
}
