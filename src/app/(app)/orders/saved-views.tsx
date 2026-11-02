'use client';

import { useState, useTransition } from 'react';
import Link from 'next/link';
import type { Route } from 'next';
import { useRouter, useSearchParams } from 'next/navigation';
import { toast } from 'sonner';
import { Bookmark, ChevronDown, Pencil, Save, Share2, Trash2, Users } from 'lucide-react';
import { Badge, Button, Input } from '@/components/ui';
import { Dialog } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { Popover } from './popover';
import { deleteView, renameView, saveView, type ViewInput } from './view-actions';

/**
 * §8 Saved Views.
 *
 * A view is opened by navigating to its URL (filters, range and sort in the
 * query string, `view=<id>` for the columns), so opening one is a link, works
 * with the back button and can be bookmarked. Saving reads the current URL
 * plus the columns on screen and hands both to the server, which re-validates
 * every part against the viewer's permissions before storing it.
 */

export type ClientView = {
  id: string;
  name: string;
  href: string;
  isShared: boolean;
  isMine: boolean;
};

export type ViewLabels = {
  all: string;
  mine: string;
  shared: string;
  save: string;
  saveAsNew: string;
  manage: string;
  name: string;
  namePlaceholder: string;
  share: string;
  shareHint: string;
  sharedBadge: string;
  byOther: string;
  rename: string;
  remove: string;
  removeConfirm: string;
  none: string;
  saved: string;
  removed: string;
  cancel: string;
};

function useCurrentState(): ViewInput['state'] {
  const params = useSearchParams();
  return {
    q: params.get('q') ?? undefined,
    f: params.getAll('f'),
    preset: params.get('preset') ?? undefined,
    from: params.get('from') ?? undefined,
    to: params.get('to') ?? undefined,
    dateField: params.get('dateField') ?? undefined,
    sort: params.get('sort') ?? undefined,
  };
}

/** The dropdown left of the search box: All orders, my views, shared views. */
export function ViewsMenu({
  views,
  activeId,
  canShare,
  labels,
}: {
  views: ClientView[];
  activeId: string | null;
  canShare: boolean;
  labels: ViewLabels;
}) {
  const [editing, setEditing] = useState<ClientView | null>(null);
  const active = views.find((view) => view.id === activeId);
  const mine = views.filter((view) => view.isMine);
  const shared = views.filter((view) => !view.isMine);

  return (
    <>
      <Popover
        panelClassName="w-72 p-1.5"
        trigger={({ toggle, open }) => (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={toggle}
            className={cn('max-w-[14rem]', (open || active) && 'border-brand text-brand')}
          >
            <Bookmark className="me-1.5 size-4 shrink-0" aria-hidden />
            <span className="truncate">{active?.name ?? labels.all}</span>
            <ChevronDown className="ms-1.5 size-3.5 shrink-0" aria-hidden />
          </Button>
        )}
      >
        {(close) => (
          <div className="max-h-[60vh] overflow-y-auto">
            <ViewLink href="/orders" active={!active} onClick={close}>
              {labels.all}
            </ViewLink>

            <SectionTitle>{labels.mine}</SectionTitle>
            {mine.length === 0 ? (
              <p className="px-2.5 py-1.5 text-xs text-ink-subtle">{labels.none}</p>
            ) : (
              mine.map((view) => (
                <div key={view.id} className="group flex items-center">
                  <ViewLink href={view.href} active={view.id === activeId} onClick={close}>
                    {view.name}
                    {view.isShared ? (
                      <Badge tone="info" className="ms-2 text-[10px]">
                        {labels.sharedBadge}
                      </Badge>
                    ) : null}
                  </ViewLink>
                  <button
                    type="button"
                    onClick={() => {
                      close();
                      setEditing(view);
                    }}
                    className="rounded p-1.5 text-ink-subtle opacity-60 hover:bg-surface-muted hover:text-ink group-hover:opacity-100"
                    aria-label={labels.manage}
                    title={labels.manage}
                  >
                    <Pencil className="size-3.5" aria-hidden />
                  </button>
                </div>
              ))
            )}

            {shared.length > 0 ? (
              <>
                <SectionTitle>{labels.shared}</SectionTitle>
                {shared.map((view) => (
                  <ViewLink key={view.id} href={view.href} active={view.id === activeId} onClick={close}>
                    <Users className="me-1.5 inline size-3.5 text-ink-subtle" aria-hidden />
                    {view.name}
                  </ViewLink>
                ))}
              </>
            ) : null}
          </div>
        )}
      </Popover>

      {editing ? (
        <ManageViewDialog
          view={editing}
          canShare={canShare}
          labels={labels}
          isActive={editing.id === activeId}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </>
  );
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <p className="mt-2 border-t border-border px-2.5 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-wide text-ink-subtle">
      {children}
    </p>
  );
}

function ViewLink({
  href,
  active,
  onClick,
  children,
}: {
  href: string;
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <Link
      href={href as Route}
      onClick={onClick}
      className={cn(
        'block flex-1 truncate rounded-lg px-2.5 py-1.5 text-sm transition-colors',
        active ? 'bg-brand/10 font-medium text-brand' : 'text-ink hover:bg-surface-muted',
      )}
    >
      {children}
    </Link>
  );
}

/**
 * "Save view": updates the open view if it is the viewer's own; otherwise
 * there is nothing to update, so it behaves as "Save as new view".
 */
export function SaveViewButton({
  activeView,
  columns,
  canShare,
  labels,
}: {
  activeView: ClientView | null;
  columns: string[];
  canShare: boolean;
  labels: ViewLabels;
}) {
  const state = useCurrentState();
  const [pending, startTransition] = useTransition();
  const [creating, setCreating] = useState(false);

  const save = () => {
    if (!activeView?.isMine) {
      setCreating(true);
      return;
    }
    startTransition(async () => {
      const result = await saveView({ id: activeView.id, state, columns });
      if (result.error) toast.error(result.error);
      else toast.success(labels.saved);
    });
  };

  return (
    <>
      <Button type="button" variant="secondary" size="sm" onClick={save} disabled={pending}>
        <Save className="me-1.5 size-4" aria-hidden />
        {labels.save}
      </Button>
      {creating ? (
        <CreateViewDialog columns={columns} canShare={canShare} labels={labels} onClose={() => setCreating(false)} />
      ) : null}
    </>
  );
}

export function SaveAsNewViewButton({
  columns,
  canShare,
  labels,
}: {
  columns: string[];
  canShare: boolean;
  labels: ViewLabels;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" variant="secondary" size="sm" onClick={() => setOpen(true)}>
        {labels.saveAsNew}
      </Button>
      {open ? (
        <CreateViewDialog columns={columns} canShare={canShare} labels={labels} onClose={() => setOpen(false)} />
      ) : null}
    </>
  );
}

function CreateViewDialog({
  columns,
  canShare,
  labels,
  onClose,
}: {
  columns: string[];
  canShare: boolean;
  labels: ViewLabels;
  onClose: () => void;
}) {
  const state = useCurrentState();
  const router = useRouter();
  const params = useSearchParams();
  const [name, setName] = useState('');
  const [shared, setShared] = useState(false);
  const [pending, startTransition] = useTransition();

  const submit = () => {
    startTransition(async () => {
      const result = await saveView({ name, shared, state, columns });
      if (result.error) {
        toast.error(result.error);
        return;
      }
      toast.success(labels.saved);
      onClose();
      // Open the new view, so "Save view" afterwards updates it.
      if (result.id) {
        const next = new URLSearchParams(params.toString());
        next.set('view', result.id);
        router.push(`/orders?${next}`);
      }
    });
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={labels.saveAsNew}
      size="sm"
      footer={
        <>
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>
            {labels.cancel}
          </Button>
          <Button type="button" size="sm" onClick={submit} disabled={pending || !name.trim()}>
            {labels.save}
          </Button>
        </>
      }
    >
      <form
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <label className="block">
          <span className="mb-1.5 block text-sm font-medium text-ink">{labels.name}</span>
          <Input
            value={name}
            onChange={(event) => setName(event.currentTarget.value)}
            placeholder={labels.namePlaceholder}
            maxLength={80}
          />
        </label>
        {canShare ? <ShareToggle checked={shared} onChange={setShared} labels={labels} /> : null}
      </form>
    </Dialog>
  );
}

function ManageViewDialog({
  view,
  canShare,
  isActive,
  labels,
  onClose,
}: {
  view: ClientView;
  canShare: boolean;
  isActive: boolean;
  labels: ViewLabels;
  onClose: () => void;
}) {
  const router = useRouter();
  const [name, setName] = useState(view.name);
  const [shared, setShared] = useState(view.isShared);
  const [pending, startTransition] = useTransition();

  const save = () => {
    startTransition(async () => {
      const result = await renameView(view.id, name, shared);
      if (result.error) toast.error(result.error);
      else {
        toast.success(labels.saved);
        onClose();
      }
    });
  };

  const remove = () => {
    if (!window.confirm(labels.removeConfirm)) return;
    startTransition(async () => {
      const result = await deleteView(view.id);
      if (result.error) toast.error(result.error);
      else {
        toast.success(labels.removed);
        onClose();
        if (isActive) router.push('/orders');
      }
    });
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={labels.manage}
      size="sm"
      footer={
        <>
          <Button type="button" variant="danger" size="sm" onClick={remove} disabled={pending} className="me-auto">
            <Trash2 className="me-1.5 size-3.5" aria-hidden />
            {labels.remove}
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>
            {labels.cancel}
          </Button>
          <Button type="button" size="sm" onClick={save} disabled={pending || !name.trim()}>
            {labels.rename}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <label className="block">
          <span className="mb-1.5 block text-sm font-medium text-ink">{labels.name}</span>
          <Input value={name} onChange={(event) => setName(event.currentTarget.value)} maxLength={80} />
        </label>
        {canShare ? <ShareToggle checked={shared} onChange={setShared} labels={labels} /> : null}
      </div>
    </Dialog>
  );
}

function ShareToggle({
  checked,
  onChange,
  labels,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  labels: ViewLabels;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border p-3">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.currentTarget.checked)}
        className="mt-0.5 size-4 rounded border-border"
      />
      <span>
        <span className="flex items-center gap-1.5 text-sm font-medium text-ink">
          <Share2 className="size-3.5" aria-hidden />
          {labels.share}
        </span>
        <span className="mt-0.5 block text-xs text-ink-subtle">{labels.shareHint}</span>
      </span>
    </label>
  );
}
