'use client';

import { useState, useTransition } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import type { Route } from 'next';
import { toast } from 'sonner';
import { TicketPlus } from 'lucide-react';
import { useI18n } from '@/i18n/provider';
import { Badge, Button, Field, Notice, Select, Textarea } from '@/components/ui';
import { Dialog } from '@/components/ui/dialog';
import { EMPTY_STATE, type ActionState } from '@/lib/forms';
import { priorityTone } from './shared';
import { loadRaiseTicketContext, raiseTicket, type RaiseTicketContext } from './actions';

/**
 * §2 Quick Actions — Raise Ticket.
 *
 * The button is cheap to render once per table row: nothing is fetched until
 * the dialog opens. The reporter chooses a type and explains; everything else
 * (number, routing, priority, SLA verdict) is decided by the database, which
 * also refuses a ticket raised before its SLA has actually been breached.
 */
export function RaiseTicketButton({
  orderId,
  orderNumber,
  iconOnly = true,
}: {
  orderId: string;
  orderNumber: string;
  iconOnly?: boolean;
}) {
  const { t, locale } = useI18n();
  const [open, setOpen] = useState(false);
  const [context, setContext] = useState<RaiseTicketContext | null>(null);
  const [typeId, setTypeId] = useState('');
  const [state, setState] = useState<ActionState>(EMPTY_STATE);
  const [loading, startLoading] = useTransition();
  const [pending, startSubmit] = useTransition();

  function openDialog() {
    setState(EMPTY_STATE);
    setTypeId('');
    setOpen(true);
    startLoading(async () => {
      setContext(await loadRaiseTicketContext(orderId));
    });
  }

  function submit(formData: FormData) {
    startSubmit(async () => {
      const result = await raiseTicket(EMPTY_STATE, formData);
      setState(result);
      if (result.ok) {
        toast.success(result.message ?? t.common.saved);
        setOpen(false);
      } else if (result.error) {
        toast.error(result.error);
      }
    });
  }

  const name = (row: { name_en: string; name_ar: string }) => (locale === 'ar' ? row.name_ar : row.name_en);
  const selected = context?.types.find((type) => type.id === typeId);

  return (
    <>
      <Button
        type="button"
        variant={iconOnly ? 'ghost' : 'secondary'}
        size="sm"
        onClick={openDialog}
        title={iconOnly ? `${t.tickets.raise} · ${orderNumber}` : undefined}
        aria-label={iconOnly ? `${t.tickets.raise} · ${orderNumber}` : undefined}
      >
        <TicketPlus className="size-4" aria-hidden />
        {iconOnly ? null : t.tickets.raise}
      </Button>

      {/*
        Portalled: on the orders list this button sits inside the bulk-selection
        <form>, and a form nested in a form would submit the wrong one.
      */}
      {open ? createPortal(
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title={t.tickets.raise}
        description={t.tickets.raiseSubtitle}
        size="md"
      >
        {loading || !context ? (
          <p className="py-6 text-center text-sm text-ink-subtle">{t.tickets.loading}</p>
        ) : context.error ? (
          <Notice tone="danger">{context.error}</Notice>
        ) : (
          <form action={submit}>
            <input type="hidden" name="order_id" value={orderId} />

            {state.error ? (
              <div className="mb-4">
                <Notice tone="danger">{state.error}</Notice>
              </div>
            ) : null}

            <dl className="mb-4 grid grid-cols-2 gap-3 rounded-lg border border-border bg-surface-muted/50 p-3 text-sm sm:grid-cols-4">
              <Summary label={t.tickets.order} value={context.order?.order_number} ltr />
              <Summary label={t.tickets.customer} value={context.order?.customer_name} />
              <Summary label={t.tickets.phone} value={context.order?.customer_phone} ltr />
              <Summary label={t.tickets.store} value={context.order?.store_name} />
            </dl>

            {context.openTickets.length > 0 ? (
              <div className="mb-4">
                <Notice tone="warning">
                  {t.tickets.openOnOrder}:{' '}
                  {context.openTickets.map((ticket, index) => (
                    <span key={ticket.id}>
                      {index > 0 ? ', ' : ''}
                      <Link href={`/tickets?ticket=${ticket.id}` as Route} className="font-medium underline">
                        {ticket.ticket_number}
                      </Link>{' '}
                      ({name({ name_en: ticket.type_name_en, name_ar: ticket.type_name_ar })})
                    </span>
                  ))}
                </Notice>
              </div>
            ) : null}

            <div className="grid gap-y-1">
              <Field label={t.tickets.issueType} required error={state.fieldErrors?.ticket_type_id}>
                <Select
                  name="ticket_type_id"
                  required
                  value={typeId}
                  onChange={(event) => setTypeId(event.target.value)}
                >
                  <option value="">{t.tickets.selectIssueType}</option>
                  {context.types.map((type) => (
                    <option key={type.id} value={type.id}>
                      {name(type)}
                    </option>
                  ))}
                </Select>
              </Field>

              {selected ? (
                <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-ink-muted">
                  <Badge tone={priorityTone(selected.default_priority)}>
                    {t.tickets.severity}: {t.ticketPriority[selected.default_priority]}
                  </Badge>
                  <span>
                    {t.tickets.slaRule}:{' '}
                    {selected.requires_sla_breach && selected.sla_clock !== 'none' && selected.sla_hours != null
                      ? t.tickets.slaMustBreach
                          .replace('{hours}', String(selected.sla_hours))
                          .replace('{clock}', t.slaClock[selected.sla_clock])
                      : t.tickets.slaImmediate}
                  </span>
                  {selected.description ? <span className="w-full">{selected.description}</span> : null}
                </div>
              ) : null}

              <Field label={t.tickets.description} required error={state.fieldErrors?.description}>
                <Textarea
                  name="description"
                  required
                  rows={4}
                  placeholder={t.tickets.descriptionPlaceholder}
                />
              </Field>

              <Field label={t.tickets.attachmentLinks} hint={t.tickets.attachmentsHint}>
                <Textarea name="attachments" rows={2} dir="ltr" placeholder="https://" className="min-h-16" />
              </Field>
            </div>

            <div className="sticky bottom-0 -mx-5 -mb-4 mt-5 flex flex-wrap items-center justify-end gap-2 border-t border-border bg-surface px-5 py-3">
              <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
                {t.common.cancel}
              </Button>
              <Button type="submit" disabled={pending || context.types.length === 0}>
                {pending ? t.common.saving : t.tickets.create}
              </Button>
            </div>
          </form>
        )}
      </Dialog>,
      document.body,
      ) : null}
    </>
  );
}

function Summary({ label, value, ltr }: { label: string; value: string | null | undefined; ltr?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-ink-subtle">{label}</dt>
      <dd className="truncate font-medium text-ink" dir={ltr ? 'ltr' : undefined}>
        {value || '—'}
      </dd>
    </div>
  );
}
