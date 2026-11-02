'use client';

import { useRef, useState, useTransition } from 'react';
import { toast } from 'sonner';
import { useI18n } from '@/i18n/provider';
import { Button, Notice, Textarea } from '@/components/ui';
import { EntityForm, type FieldSpec } from '@/components/form/entity-form';
import { EMPTY_STATE, type ActionState } from '@/lib/forms';
import type { TicketPriority, TicketStatus } from '@/lib/supabase/database.types';
import {
  addTicketComment,
  assignTicket,
  changeTicketPriority,
  changeTicketStatus,
  confirmTicketResponsibility,
} from './actions';

type Option = { id: string; name: string };

const STATUSES: TicketStatus[] = ['open', 'in_progress', 'resolved', 'closed'];
const PRIORITIES: TicketPriority[] = ['low', 'medium', 'high', 'urgent'];

/**
 * The manager's toolbar on a ticket. Each control is shown only when the
 * viewer holds the permission the matching action re-checks on the server.
 */
export function TicketControls({
  ticket,
  teams,
  users,
  can,
}: {
  ticket: {
    id: string;
    status: TicketStatus;
    priority: TicketPriority;
    resolution: string | null;
    assigned_team_id: string | null;
    responsible_user_id: string | null;
    supervisor_id: string | null;
    responsibility_confirmed: boolean;
  };
  teams: Option[];
  users: Option[];
  can: { manage: boolean; resolve: boolean; responsibility: boolean };
}) {
  const { t } = useI18n();
  const userOptions = users.map((user) => ({ value: user.id, label: user.name }));

  const statusOptions = STATUSES.filter(
    (status) => can.resolve || (status !== 'resolved' && status !== 'closed'),
  ).map((status) => ({ value: status, label: t.ticketStatus[status] }));

  const statusFields: FieldSpec[] = [
    { kind: 'hidden', name: 'id', value: ticket.id },
    {
      kind: 'select',
      name: 'status',
      label: t.tickets.status,
      options: statusOptions,
      defaultValue: ticket.status,
      required: true,
      full: true,
    },
    {
      kind: 'textarea',
      name: 'resolution',
      label: t.tickets.resolution,
      hint: t.tickets.resolutionHint,
      defaultValue: ticket.resolution,
    },
  ];

  const priorityFields: FieldSpec[] = [
    { kind: 'hidden', name: 'id', value: ticket.id },
    {
      kind: 'select',
      name: 'priority',
      label: t.tickets.priority,
      options: PRIORITIES.map((priority) => ({ value: priority, label: t.ticketPriority[priority] })),
      defaultValue: ticket.priority,
      required: true,
      full: true,
    },
  ];

  const assignFields: FieldSpec[] = [
    { kind: 'hidden', name: 'id', value: ticket.id },
    {
      kind: 'select',
      name: 'assigned_team_id',
      label: t.tickets.team,
      options: teams.map((team) => ({ value: team.id, label: team.name })),
      defaultValue: ticket.assigned_team_id,
      placeholder: t.tickets.unassigned,
      full: true,
    },
    {
      kind: 'select',
      name: 'responsible_user_id',
      label: t.tickets.responsible,
      options: userOptions,
      defaultValue: ticket.responsible_user_id,
      placeholder: t.tickets.unassigned,
    },
    {
      kind: 'select',
      name: 'supervisor_id',
      label: t.tickets.manager,
      options: userOptions,
      defaultValue: ticket.supervisor_id,
      placeholder: t.tickets.unassigned,
    },
  ];

  const confirmFields: FieldSpec[] = [
    { kind: 'hidden', name: 'id', value: ticket.id },
    { kind: 'textarea', name: 'note', label: t.tickets.decisionNote },
  ];

  const canChangeStatus = can.manage || can.resolve;

  return (
    <div className="flex flex-wrap items-center gap-2">
      {canChangeStatus ? (
        <EntityForm
          action={changeTicketStatus}
          title={t.tickets.changeStatus}
          fields={statusFields}
          trigger={t.tickets.changeStatus}
          triggerIcon="none"
          triggerVariant="primary"
          triggerSize="sm"
          size="sm"
        />
      ) : null}
      {can.manage ? (
        <>
          <EntityForm
            action={assignTicket}
            title={t.tickets.assign}
            fields={assignFields}
            trigger={t.tickets.assign}
            triggerIcon="none"
            triggerVariant="secondary"
            triggerSize="sm"
            size="sm"
          />
          <EntityForm
            action={changeTicketPriority}
            title={t.tickets.changePriority}
            fields={priorityFields}
            trigger={t.tickets.changePriority}
            triggerIcon="none"
            triggerVariant="secondary"
            triggerSize="sm"
            size="sm"
          />
        </>
      ) : null}
      {can.responsibility && !ticket.responsibility_confirmed ? (
        <EntityForm
          action={confirmTicketResponsibility}
          title={t.tickets.confirmResponsibility}
          fields={confirmFields}
          trigger={t.tickets.confirmResponsibility}
          triggerIcon="none"
          triggerVariant="subtle"
          triggerSize="sm"
          size="sm"
          banner={<Notice tone="warning">{t.tickets.confirmHint}</Notice>}
        />
      ) : null}
    </div>
  );
}

/** Odoo-style chatter box: a note, optionally with evidence links. */
export function TicketCommentBox({ ticketId }: { ticketId: string }) {
  const { t } = useI18n();
  const formRef = useRef<HTMLFormElement>(null);
  const [state, setState] = useState<ActionState>(EMPTY_STATE);
  const [showLinks, setShowLinks] = useState(false);
  const [pending, startTransition] = useTransition();

  function submit(formData: FormData) {
    startTransition(async () => {
      const result = await addTicketComment(EMPTY_STATE, formData);
      setState(result);
      if (result.ok) {
        toast.success(result.message ?? t.common.saved);
        formRef.current?.reset();
        setShowLinks(false);
      } else if (result.error) {
        toast.error(result.error);
      }
    });
  }

  return (
    <form ref={formRef} action={submit} className="grid gap-2">
      <input type="hidden" name="id" value={ticketId} />
      <Textarea name="note" rows={2} placeholder={t.tickets.commentPlaceholder} className="min-h-16" required />
      {state.fieldErrors?.note ? <span className="text-xs text-danger">{state.fieldErrors.note}</span> : null}
      {showLinks ? (
        <Textarea
          name="attachments"
          rows={2}
          dir="ltr"
          placeholder={`https://  — ${t.tickets.attachmentsHint}`}
          className="min-h-14"
        />
      ) : null}
      <div className="flex items-center justify-between gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={() => setShowLinks((value) => !value)}>
          {t.tickets.attachmentLinks}
        </Button>
        <Button type="submit" size="sm" disabled={pending}>
          {pending ? t.common.saving : t.tickets.post}
        </Button>
      </div>
    </form>
  );
}
