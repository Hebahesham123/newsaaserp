'use client';

import { useState, useTransition } from 'react';
import { ArrowLeft, ArrowRight, Check, Plus, RotateCcw, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui';
import { Dialog } from '@/components/ui/dialog';
import { resetDashboardLayout, saveDashboardLayout } from './dashboard-actions';

export type OfferedCard = { key: string; label: string; category: string };
export type OfferedCategory = { key: string; label: string };

export type CustomizerLabels = {
  addCard: string;
  addCardTitle: string;
  addCardHint: string;
  onDashboard: string;
  add: string;
  reset: string;
  remove: string;
  moveEarlier: string;
  moveLater: string;
};

async function persist(keys: string[]) {
  const result = await saveDashboardLayout(keys);
  if (result.error) toast.error(result.error);
}

/** "Add card" and "Reset" — shown while customizing. */
export function DashboardCustomizer({
  layout,
  offered,
  categories,
  labels,
}: {
  layout: string[];
  offered: OfferedCard[];
  categories: OfferedCategory[];
  labels: CustomizerLabels;
}) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const onDashboard = new Set(layout);

  const add = (key: string) =>
    startTransition(async () => {
      await persist([...layout, key]);
    });

  const reset = () =>
    startTransition(async () => {
      const result = await resetDashboardLayout();
      if (result.error) toast.error(result.error);
    });

  return (
    <>
      <Button type="button" variant="primary" onClick={() => setOpen(true)}>
        <Plus className="size-4" aria-hidden />
        {labels.addCard}
      </Button>
      <Button type="button" variant="ghost" onClick={reset} disabled={pending}>
        <RotateCcw className="size-4" aria-hidden />
        {labels.reset}
      </Button>

      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title={labels.addCardTitle}
        description={labels.addCardHint}
        size="lg"
      >
        <div className="space-y-5">
          {categories.map((category) => {
            const cards = offered.filter((card) => card.category === category.key);
            if (cards.length === 0) return null;
            return (
              <section key={category.key}>
                <h3 className="mb-2 text-xs font-semibold tracking-wide text-ink-muted uppercase">
                  {category.label}
                </h3>
                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {cards.map((card) => {
                    const added = onDashboard.has(card.key);
                    return (
                      <div
                        key={card.key}
                        className="flex items-center justify-between gap-2 rounded-lg border border-border px-3 py-2"
                      >
                        <span className="min-w-0 truncate text-sm text-ink">{card.label}</span>
                        {added ? (
                          <span className="inline-flex shrink-0 items-center gap-1 text-xs text-success">
                            <Check className="size-3.5" aria-hidden />
                            {labels.onDashboard}
                          </span>
                        ) : (
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            disabled={pending}
                            onClick={() => add(card.key)}
                          >
                            <Plus className="size-3.5" aria-hidden />
                            {labels.add}
                          </Button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>
      </Dialog>
    </>
  );
}

/** Per-card remove and reorder buttons, overlaid on the card while customizing. */
export function CardControls({
  cardKey,
  layout,
  siblings,
  labels,
}: {
  cardKey: string;
  layout: string[];
  /** Keys of the cards in the same category, in display order. */
  siblings: string[];
  labels: Pick<CustomizerLabels, 'remove' | 'moveEarlier' | 'moveLater'>;
}) {
  const [pending, startTransition] = useTransition();
  const position = siblings.indexOf(cardKey);

  const run = (next: string[]) => startTransition(() => persist(next));

  // Reordering swaps with the neighbouring card of the same category, since
  // that is the order the person sees on screen.
  const swapWith = (other: string | undefined) => {
    if (!other) return;
    const next = [...layout];
    const a = next.indexOf(cardKey);
    const b = next.indexOf(other);
    if (a < 0 || b < 0) return;
    [next[a], next[b]] = [next[b], next[a]];
    run(next);
  };

  const button =
    'inline-flex size-7 items-center justify-center rounded-md border border-border bg-surface text-ink-muted shadow-sm transition-colors hover:bg-surface-muted hover:text-ink disabled:opacity-40';

  return (
    <div className="absolute end-2 top-2 z-10 flex gap-1">
      <button
        type="button"
        className={button}
        title={labels.moveEarlier}
        aria-label={labels.moveEarlier}
        disabled={pending || position <= 0}
        onClick={() => swapWith(siblings[position - 1])}
      >
        <ArrowLeft className="size-3.5 rtl:rotate-180" aria-hidden />
      </button>
      <button
        type="button"
        className={button}
        title={labels.moveLater}
        aria-label={labels.moveLater}
        disabled={pending || position >= siblings.length - 1}
        onClick={() => swapWith(siblings[position + 1])}
      >
        <ArrowRight className="size-3.5 rtl:rotate-180" aria-hidden />
      </button>
      <button
        type="button"
        className={`${button} hover:border-danger hover:text-danger`}
        title={labels.remove}
        aria-label={labels.remove}
        disabled={pending}
        onClick={() => run(layout.filter((key) => key !== cardKey))}
      >
        <X className="size-3.5" aria-hidden />
      </button>
    </div>
  );
}
