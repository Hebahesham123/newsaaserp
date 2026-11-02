import Link from 'next/link';
import type { Route } from 'next';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { Dictionary } from '@/i18n/dictionaries/en';
import { Card, CardBody, CardHeaderRow, EmptyState, StatTile } from '@/components/ui';
import { RankedBars } from '@/components/ui/charts';
import { cn } from '@/lib/utils';
import {
  CARD_CATEGORIES,
  type CalendarDay,
  type CardFormat,
  type LoadedCard,
} from '@/lib/dashboard-cards';
import { dashboardHref, formatDay, type DashboardFilters } from '@/lib/dashboard-filters';
import { CardControls, type CustomizerLabels } from './dashboard-customizer';

type Labels = Dictionary['dashboardBuilder'];

function formatValue(value: number | null, format: CardFormat, labels: Labels): string {
  if (value === null || Number.isNaN(value)) return '—';
  switch (format) {
    case 'percent':
      return `${value}%`;
    case 'hours':
      return `${value}${labels.hoursSuffix}`;
    case 'days':
      return `${value}${labels.daysSuffix}`;
    case 'decimal':
      return value.toLocaleString('en-GB', { maximumFractionDigits: 1 });
    default:
      return Math.round(value).toLocaleString('en-GB');
  }
}

/**
 * The card grid, grouped by category in catalogue order. Within a category
 * cards follow the person's saved order. In edit mode each card carries its
 * own remove/reorder controls.
 */
export function DashboardCards({
  cards,
  layout,
  t,
  currency,
  edit,
  controlLabels,
}: {
  cards: LoadedCard[];
  layout: string[];
  t: Dictionary;
  currency: string;
  edit: boolean;
  controlLabels: Pick<CustomizerLabels, 'remove' | 'moveEarlier' | 'moveLater'>;
}) {
  const labels = t.dashboardBuilder;

  if (cards.length === 0) {
    return (
      <Card>
        <EmptyState title={labels.emptyTitle} hint={labels.emptyBody} />
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      {CARD_CATEGORIES.map((category) => {
        const inCategory = cards.filter((card) => card.category === category);
        if (inCategory.length === 0) return null;
        const siblings = inCategory.map((card) => card.key);

        return (
          <section key={category}>
            <h2 className="mb-3 text-sm font-semibold text-ink">{labels.categories[category]}</h2>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {inCategory.map((card) => {
                const title = labels.cards[card.key as keyof Labels['cards']] ?? card.key;
                const body = renderCard(card, title, labels, currency);
                const wrapped =
                  card.href && !edit ? (
                    <Link href={card.href as Route} className="block h-full rounded-card focus-visible:outline-2 focus-visible:outline-brand">
                      {body}
                    </Link>
                  ) : (
                    body
                  );

                return (
                  <div
                    key={card.key}
                    className={cn('relative', card.wide && 'sm:col-span-2', edit && 'rounded-card outline-1 outline-offset-2 outline-brand/50 outline-dashed')}
                  >
                    {edit ? (
                      <CardControls cardKey={card.key} layout={layout} siblings={siblings} labels={controlLabels} />
                    ) : null}
                    {wrapped}
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
}

function renderCard(card: LoadedCard, title: string, labels: Labels, currency: string) {
  if (card.failed || !card.value) {
    return <StatTile label={title} value="—" hint={labels.cardFailed} tone="neutral" />;
  }

  const value = card.value;

  if (value.kind === 'stat') {
    return (
      <StatTile
        label={title}
        value={formatValue(value.value, value.format, labels)}
        hint={value.format === 'money' ? currency : value.hint}
        tone={card.tone}
      />
    );
  }

  return (
    <Card className="h-full">
      <CardHeaderRow title={title} />
      <CardBody>
        {value.rows.length === 0 || value.rows.every((row) => row.value === 0) ? (
          <p className="text-sm text-ink-subtle">{labels.noData}</p>
        ) : (
          <RankedBars rows={value.rows} unit={value.format === 'money' ? currency : undefined} />
        )}
      </CardBody>
    </Card>
  );
}

/**
 * A month grid of orders per day. Each day links to the cards view narrowed to
 * that one day, keeping every other filter.
 */
export function DashboardCalendar({
  days,
  year,
  month,
  filters,
  company,
  t,
  locale,
  currency,
}: {
  days: CalendarDay[];
  year: number;
  month: number;
  filters: DashboardFilters;
  company: string | null;
  t: Dictionary;
  locale: 'en' | 'ar';
  currency: string;
}) {
  const labels = t.dashboardBuilder.calendar;
  const byDay = new Map(days.map((day) => [day.day, day]));
  const max = Math.max(1, ...days.map((day) => day.orders));

  const first = new Date(year, month, 1);
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const leading = first.getDay();
  const todayKey = formatDay(new Date());

  const monthKey = (y: number, m: number) => {
    const d = new Date(y, m, 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  };

  const monthName = first.toLocaleDateString(locale === 'ar' ? 'ar-EG' : 'en-GB', {
    month: 'long',
    year: 'numeric',
  });

  const totalOrders = days.reduce((sum, day) => sum + day.orders, 0);
  const totalSales = days.reduce((sum, day) => sum + day.sales, 0);

  const cells: (number | null)[] = [
    ...Array.from({ length: leading }, () => null),
    ...Array.from({ length: daysInMonth }, (_, i) => i + 1),
  ];
  while (cells.length % 7 !== 0) cells.push(null);

  const navButton =
    'inline-flex size-8 items-center justify-center rounded-lg border border-border text-ink-muted hover:bg-surface-muted hover:text-ink';

  return (
    <Card>
      <CardHeaderRow title={`${labels.title} — ${monthName}`} hint={labels.hint}>
        <span className="tnum text-sm text-ink-muted">
          {labels.monthTotal}: <span className="font-semibold text-ink">{totalOrders.toLocaleString('en-GB')}</span>{' '}
          {labels.orders} · {Math.round(totalSales).toLocaleString('en-GB')} {currency}
        </span>
        <Link
          className={navButton}
          aria-label={labels.previous}
          title={labels.previous}
          href={dashboardHref(filters, { month: monthKey(year, month - 1) }, company) as Route}
        >
          <ChevronLeft className="size-4 rtl:rotate-180" aria-hidden />
        </Link>
        <Link
          className={navButton}
          aria-label={labels.next}
          title={labels.next}
          href={dashboardHref(filters, { month: monthKey(year, month + 1) }, company) as Route}
        >
          <ChevronRight className="size-4 rtl:rotate-180" aria-hidden />
        </Link>
      </CardHeaderRow>
      <CardBody>
        <div className="grid grid-cols-7 gap-1.5 text-center">
          {t.weekdays.short.map((name) => (
            <div key={name} className="pb-1 text-xs font-medium text-ink-subtle">
              {name}
            </div>
          ))}
          {cells.map((day, index) => {
            if (day === null) return <div key={`blank-${index}`} />;
            const key = formatDay(new Date(year, month, day));
            const entry = byDay.get(key);
            const orders = entry?.orders ?? 0;
            // Five steps of brand tint, so busy days stand out at a glance.
            const level = orders === 0 ? 0 : Math.min(4, Math.ceil((orders / max) * 4));
            const tint = ['', 'bg-brand/10', 'bg-brand/20', 'bg-brand/35', 'bg-brand/50'][level];

            return (
              <Link
                key={key}
                href={
                  dashboardHref(
                    filters,
                    { preset: 'custom', from: key, to: key, view: null, month: null },
                    company,
                  ) as Route
                }
                className={cn(
                  'flex min-h-20 flex-col items-start rounded-lg border border-border p-2 text-start transition-colors hover:border-brand',
                  tint,
                  key === todayKey && 'ring-2 ring-brand',
                )}
              >
                <span className="text-xs text-ink-muted">{day}</span>
                {orders > 0 ? (
                  <>
                    <span className="tnum mt-auto text-lg leading-tight font-semibold text-ink">{orders}</span>
                    <span className="tnum text-[11px] text-ink-subtle">
                      {Math.round(entry?.sales ?? 0).toLocaleString('en-GB')}
                    </span>
                  </>
                ) : null}
              </Link>
            );
          })}
        </div>
      </CardBody>
    </Card>
  );
}
