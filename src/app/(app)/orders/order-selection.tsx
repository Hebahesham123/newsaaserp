'use client';

import { useMemo, useRef, useState, useTransition, type ReactNode } from 'react';
import { toast } from 'sonner';
import {
  Archive,
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  Inbox,
  RefreshCw,
  Tag,
  UserPlus,
} from 'lucide-react';
import { Button, Input, Select } from '@/components/ui';
import { EMPTY_STATE, type ActionState } from '@/lib/forms';
import { MenuItem, Popover } from './popover';
import { requestExport } from './export-wizard';
import { runBulkAction } from './bulk-actions';

/**
 * §1 Order Selection & Bulk Actions.
 *
 * The table inside this form is rendered on the server — badges, money, links
 * and every permission decision stay there. This component owns only the
 * selection, which is the one thing that genuinely needs the browser.
 *
 * Selection is read from the DOM rather than mirrored into React state. The
 * checkboxes are already the source of truth; the count is recomputed from the
 * form on every change, and the ids are submitted by the form itself.
 *
 * The menu mirrors the brief: Assign to user ›, Change status ›, Move to
 * queue ›, Add tag, Export, Archive. Entries arrive pre-filtered by the server,
 * so an action the role forbids is never rendered.
 */

export type BulkMenu = {
  canAssign: boolean;
  statuses: { value: string; label: string; danger?: boolean }[];
  queues: { value: string; label: string }[];
  canTag: boolean;
  canExport: boolean;
  canArchive: boolean;
};

type Step = null | 'assign' | 'status' | 'queue' | 'tag' | 'cancel';

export function OrderSelectionForm({
  children,
  menu,
  assignees,
  cancelReasons,
  labels,
}: {
  children: ReactNode;
  menu: BulkMenu;
  assignees: { id: string; name: string }[];
  cancelReasons: { id: string; name: string }[];
  labels: {
    selected: string;
    bulkActions: string;
    assign: string;
    changeStatus: string;
    moveToQueue: string;
    addTag: string;
    exportSelected: string;
    archive: string;
    chooseUser: string;
    tag: string;
    reason: string;
    archiveConfirm: string;
    cancelConfirm: string;
    apply: string;
    back: string;
  };
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const [count, setCount] = useState(0);
  const [allChecked, setAllChecked] = useState(false);
  const [step, setStep] = useState<Step>(null);
  const [userQuery, setUserQuery] = useState('');
  const [tag, setTag] = useState('');
  const [reason, setReason] = useState('');
  const [pending, startTransition] = useTransition();

  const recount = () => {
    const form = formRef.current;
    if (!form) return;
    const checked = form.querySelectorAll<HTMLInputElement>('input[name="orderId"]:checked').length;
    const total = form.querySelectorAll<HTMLInputElement>('input[name="orderId"]').length;
    setCount(checked);
    setAllChecked(total > 0 && checked === total);
  };

  const toggleAll = (checked: boolean) => {
    const form = formRef.current;
    if (!form) return;
    form.querySelectorAll<HTMLInputElement>('input[name="orderId"]').forEach((box) => {
      box.checked = checked;
    });
    recount();
  };

  const run = (op: string, extra: Record<string, string>, close: () => void) => {
    const form = formRef.current;
    if (!form) return;

    const formData = new FormData(form);
    formData.set('op', op);
    for (const [key, value] of Object.entries(extra)) formData.set(key, value);

    close();
    setStep(null);

    startTransition(async () => {
      const result: ActionState = await runBulkAction(EMPTY_STATE, formData);
      // A bulk result is usually partial, so the message carries both halves
      // and a refusal is information rather than a failure.
      if (result.error) toast.error(result.error);
      else if (result.message) toast.success(result.message);
      toggleAll(false);
      setTag('');
      setReason('');
    });
  };

  const users = useMemo(() => {
    const term = userQuery.trim().toLowerCase();
    return term ? assignees.filter((user) => user.name.toLowerCase().includes(term)) : assignees;
  }, [assignees, userQuery]);

  const submenuArrow = <ChevronRight className="size-3.5 text-ink-subtle rtl:rotate-180" aria-hidden />;

  const backRow = (
    <button
      type="button"
      onClick={() => setStep(null)}
      className="mb-1 flex w-full items-center gap-1.5 rounded-lg px-2 py-1 text-xs text-ink-subtle hover:bg-surface-muted"
    >
      <ArrowLeft className="size-3.5 rtl:rotate-180" aria-hidden />
      {labels.back}
    </button>
  );

  return (
    <form ref={formRef} onChange={recount} onSubmit={(event) => event.preventDefault()}>
      <div className="mb-3 flex min-h-8 flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 text-sm text-ink-muted">
          <input
            type="checkbox"
            className="size-4 rounded border-border"
            checked={allChecked}
            onChange={(event) => toggleAll(event.currentTarget.checked)}
            aria-label={labels.bulkActions}
          />
          <span className="tnum">
            {count} {labels.selected}
          </span>
        </label>

        {count > 0 ? (
          <Popover
            panelClassName="w-64 p-1.5"
            onOpenChange={(next) => {
              if (!next) setStep(null);
            }}
            trigger={({ toggle }) => (
              <Button type="button" variant="secondary" size="sm" onClick={toggle} disabled={pending}>
                {labels.bulkActions}
                <ChevronDown className="ms-1.5 size-3.5" aria-hidden />
              </Button>
            )}
          >
            {(close) => {
              if (step === 'assign') {
                return (
                  <div>
                    {backRow}
                    <Input
                      value={userQuery}
                      onChange={(event) => setUserQuery(event.currentTarget.value)}
                      placeholder={labels.chooseUser}
                      className="mb-1 text-xs"
                      autoFocus
                    />
                    <div className="max-h-56 overflow-y-auto">
                      {users.map((user) => (
                        <MenuItem key={user.id} onClick={() => run('assign', { assigned_to: user.id }, close)}>
                          {user.name}
                        </MenuItem>
                      ))}
                    </div>
                  </div>
                );
              }

              if (step === 'status') {
                return (
                  <div>
                    {backRow}
                    {menu.statuses.map((status) => (
                      <MenuItem
                        key={status.value}
                        danger={status.danger}
                        onClick={() =>
                          status.value === 'cancelled' ? setStep('cancel') : run(status.value, {}, close)
                        }
                      >
                        {status.label}
                      </MenuItem>
                    ))}
                  </div>
                );
              }

              if (step === 'cancel') {
                return (
                  <div className="space-y-2 p-1">
                    {backRow}
                    <p className="text-xs text-ink-muted">{labels.cancelConfirm}</p>
                    <Select value={reason} onChange={(event) => setReason(event.currentTarget.value)} className="text-xs">
                      <option value="">{labels.reason}</option>
                      {cancelReasons.map((option) => (
                        <option key={option.id} value={option.id}>
                          {option.name}
                        </option>
                      ))}
                    </Select>
                    <Button
                      type="button"
                      variant="danger"
                      size="sm"
                      className="w-full"
                      disabled={!reason}
                      onClick={() => run('cancelled', { cancellation_reason_id: reason }, close)}
                    >
                      {labels.apply}
                    </Button>
                  </div>
                );
              }

              if (step === 'queue') {
                return (
                  <div>
                    {backRow}
                    {menu.queues.map((queue) => (
                      <MenuItem key={queue.value} onClick={() => run('queue', { queue: queue.value }, close)}>
                        {queue.label}
                      </MenuItem>
                    ))}
                  </div>
                );
              }

              if (step === 'tag') {
                return (
                  <div className="space-y-2 p-1">
                    {backRow}
                    <Input
                      value={tag}
                      onChange={(event) => setTag(event.currentTarget.value)}
                      placeholder={labels.tag}
                      className="text-xs"
                      autoFocus
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' && tag.trim()) {
                          event.preventDefault();
                          run('tag', { tag: tag.trim() }, close);
                        }
                      }}
                    />
                    <Button
                      type="button"
                      size="sm"
                      className="w-full"
                      disabled={!tag.trim()}
                      onClick={() => run('tag', { tag: tag.trim() }, close)}
                    >
                      {labels.apply}
                    </Button>
                  </div>
                );
              }

              return (
                <>
                  {menu.canAssign ? (
                    <MenuItem icon={<UserPlus />} onClick={() => setStep('assign')} trailing={submenuArrow}>
                      {labels.assign}
                    </MenuItem>
                  ) : null}
                  {menu.statuses.length > 0 ? (
                    <MenuItem icon={<RefreshCw />} onClick={() => setStep('status')} trailing={submenuArrow}>
                      {labels.changeStatus}
                    </MenuItem>
                  ) : null}
                  {menu.queues.length > 0 ? (
                    <MenuItem icon={<Inbox />} onClick={() => setStep('queue')} trailing={submenuArrow}>
                      {labels.moveToQueue}
                    </MenuItem>
                  ) : null}
                  {menu.canTag ? (
                    <MenuItem icon={<Tag />} onClick={() => setStep('tag')}>
                      {labels.addTag}
                    </MenuItem>
                  ) : null}
                  {menu.canExport ? (
                    <MenuItem
                      icon={<Download />}
                      onClick={() => {
                        close();
                        requestExport('selected');
                      }}
                    >
                      {labels.exportSelected}
                    </MenuItem>
                  ) : null}
                  {menu.canArchive ? (
                    <MenuItem
                      icon={<Archive />}
                      danger
                      onClick={() => {
                        if (window.confirm(labels.archiveConfirm)) run('archive', {}, close);
                      }}
                    >
                      {labels.archive}
                    </MenuItem>
                  ) : null}
                </>
              );
            }}
          </Popover>
        ) : null}
      </div>

      {children}
    </form>
  );
}

/**
 * §2 Quick Actions — copy the order number.
 *
 * Copying is the commonest thing anyone does with an order number, and
 * selecting the text by hand is a small tax paid hundreds of times a day.
 */
export function CopyOrderNumber({
  value,
  label,
  copiedLabel,
}: {
  value: string;
  label: string;
  copiedLabel?: string;
}) {
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      toast.success(copiedLabel ?? label, { description: value });
      // Long enough to notice, short enough that the row does not stay marked.
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error('Could not reach the clipboard.');
    }
  };

  return (
    <button
      type="button"
      onClick={copy}
      title={label}
      aria-label={label}
      className="rounded p-1 text-ink-subtle transition-colors hover:bg-surface-muted hover:text-ink"
    >
      {copied ? <Check className="size-3.5 text-success" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}
    </button>
  );
}

/** One row's checkbox. Plain, named, and submitted by the surrounding form. */
export function RowCheckbox({ id, label }: { id: string; label: string }) {
  return (
    <input
      type="checkbox"
      name="orderId"
      value={id}
      aria-label={label}
      className="size-4 rounded border-border"
    />
  );
}
