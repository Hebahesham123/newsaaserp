import Link from 'next/link';
import type { Route } from 'next';
import { CalendarDays, LayoutGrid, Pencil, Check } from 'lucide-react';
import type { Dictionary } from '@/i18n/dictionaries/en';
import type { Session } from '@/lib/auth/session';
import { createServerSupabase } from '@/lib/supabase/server';
import { cn } from '@/lib/utils';
import {
  CARD_CATEGORIES,
  allowedCards,
  buildCardContext,
  effectiveLayout,
  loadActiveModules,
  loadCalendar,
  loadCards,
} from '@/lib/dashboard-cards';
import {
  ORDER_SOURCES,
  PAYMENT_METHODS,
  PAYMENT_STATUSES,
  calendarMonth,
  dashboardHref,
  type DashboardFilters,
} from '@/lib/dashboard-filters';
import { DashboardFilterBar, type DimensionOption } from './dashboard-filter-bar';
import { DashboardCustomizer, type CustomizerLabels } from './dashboard-customizer';
import { DashboardCalendar, DashboardCards } from './dashboard-view';

/**
 * §Dashboard — the client view, assembled from the card catalogue.
 *
 * Gates, in order: the company's active modules and the viewer's permissions
 * decide which cards may be offered; the person's saved layout decides which
 * of those appear; the URL decides the date range, date basis and filters
 * every card is computed under. Only the cards on screen are queried.
 */
export async function CompanyDashboard({
  session,
  companyId,
  filters,
  companyParam,
  t,
  locale,
  currency,
}: {
  session: Session;
  companyId: string;
  filters: DashboardFilters;
  /** Set when a platform admin is viewing a client, so links keep it. */
  companyParam: string | null;
  t: Dictionary;
  locale: 'en' | 'ar';
  currency: string;
}) {
  const supabase = await createServerSupabase();
  const labels = t.dashboardBuilder;

  const [modules, { data: preference }, dimensions] = await Promise.all([
    loadActiveModules(companyId),
    supabase
      .from('user_table_preferences')
      .select('columns')
      .eq('user_id', session.profile.id)
      .eq('screen', 'dashboard')
      .maybeSingle(),
    loadDimensionOptions(companyId, t, locale),
  ]);

  const allowed = allowedCards(session, modules);
  const stored = preference ? ((preference.columns as unknown as string[] | null) ?? []) : null;
  const layoutCards = effectiveLayout(stored, allowed);
  const layout = layoutCards.map((card) => card.key);

  const ctx = await buildCardContext(session, companyId, filters, t, locale);

  const offered = allowed.map((card) => ({
    key: card.key,
    category: card.category,
    label: labels.cards[card.key as keyof Dictionary['dashboardBuilder']['cards']] ?? card.key,
  }));
  const categories = CARD_CATEGORIES.map((key) => ({ key, label: labels.categories[key] }));

  const customizerLabels: CustomizerLabels = {
    addCard: labels.addCard,
    addCardTitle: labels.addCardTitle,
    addCardHint: labels.addCardHint,
    onDashboard: labels.onDashboard,
    add: labels.add,
    reset: labels.reset,
    remove: labels.remove,
    moveEarlier: labels.moveEarlier,
    moveLater: labels.moveLater,
  };

  const tab = (active: boolean) =>
    cn(
      'inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm transition-colors',
      active ? 'bg-surface font-medium text-ink shadow-sm' : 'text-ink-muted hover:text-ink',
    );

  let content;
  if (filters.view === 'calendar') {
    const { year, month } = calendarMonth(filters);
    const days = await loadCalendar(ctx, year, month);
    content = (
      <DashboardCalendar
        days={days}
        year={year}
        month={month}
        filters={filters}
        company={companyParam}
        t={t}
        locale={locale}
        currency={currency}
      />
    );
  } else {
    const cards = await loadCards(ctx, layoutCards);
    content = (
      <DashboardCards
        cards={cards}
        layout={layout}
        t={t}
        currency={currency}
        edit={filters.edit}
        controlLabels={customizerLabels}
      />
    );
  }

  return (
    <>
      <DashboardFilterBar
        filters={filters}
        dimensions={dimensions}
        company={companyParam}
        labels={{
          dateRange: labels.dateRange,
          from: labels.from,
          to: labels.to,
          basis: labels.basis,
          basisHint: labels.basisHint,
          filters: labels.filters,
          apply: labels.apply,
          clear: labels.clear,
          all: labels.all,
          presets: labels.presets,
          bases: labels.bases,
        }}
      />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-lg bg-surface-muted p-1">
          <Link
            href={dashboardHref(filters, { view: null }, companyParam) as Route}
            className={tab(filters.view === 'cards')}
          >
            <LayoutGrid className="size-4" aria-hidden />
            {labels.views.cards}
          </Link>
          <Link
            href={dashboardHref(filters, { view: 'calendar', edit: null }, companyParam) as Route}
            className={tab(filters.view === 'calendar')}
          >
            <CalendarDays className="size-4" aria-hidden />
            {labels.views.calendar}
          </Link>
        </div>

        {filters.view === 'cards' ? (
          <div className="ms-auto flex flex-wrap items-center gap-2">
            {filters.edit ? (
              <DashboardCustomizer
                layout={layout}
                offered={offered}
                categories={categories}
                labels={customizerLabels}
              />
            ) : null}
            <Link
              href={dashboardHref(filters, { edit: filters.edit ? null : '1' }, companyParam) as Route}
              className="inline-flex items-center gap-2 rounded-lg border border-border px-3.5 py-2 text-sm font-medium text-ink transition-colors hover:bg-surface-muted"
            >
              {filters.edit ? <Check className="size-4" aria-hidden /> : <Pencil className="size-4" aria-hidden />}
              {filters.edit ? labels.doneCustomizing : labels.customize}
            </Link>
          </div>
        ) : null}
      </div>

      {content}
    </>
  );
}

/** Choices for each dimension filter, scoped to the company being viewed. */
async function loadDimensionOptions(
  companyId: string,
  t: Dictionary,
  locale: 'en' | 'ar',
): Promise<DimensionOption[]> {
  const supabase = await createServerSupabase();
  const labels = t.dashboardBuilder.dims;

  const [merchants, stores, warehouses, couriers, governorates, users] = await Promise.all([
    supabase.from('merchants').select('id, name').eq('company_id', companyId).is('archived_at', null).order('name'),
    supabase.from('stores').select('id, name').eq('company_id', companyId).is('archived_at', null).order('name'),
    supabase.from('warehouses').select('id, name').eq('company_id', companyId).is('archived_at', null).order('name'),
    supabase.from('couriers').select('id, name').eq('company_id', companyId).is('archived_at', null).order('name'),
    supabase
      .from('governorates')
      .select('code, name_en, name_ar, sort_order')
      .or(`company_id.is.null,company_id.eq.${companyId}`)
      .eq('is_active', true)
      .order('sort_order'),
    supabase
      .from('app_users')
      .select('id, full_name')
      .eq('company_id', companyId)
      .is('archived_at', null)
      .order('full_name')
      .limit(300),
  ]);

  const rows = (result: { data: unknown }) => (result.data ?? []) as { id: string; name: string }[];

  const all: DimensionOption[] = [
    { key: 'merchant', label: labels.merchant, options: rows(merchants).map((r) => ({ value: r.id, label: r.name })) },
    { key: 'store', label: labels.store, options: rows(stores).map((r) => ({ value: r.id, label: r.name })) },
    {
      key: 'source',
      label: labels.source,
      options: ORDER_SOURCES.map((value) => ({ value, label: t.orderSource[value] ?? value })),
    },
    { key: 'warehouse', label: labels.warehouse, options: rows(warehouses).map((r) => ({ value: r.id, label: r.name })) },
    { key: 'courier', label: labels.courier, options: rows(couriers).map((r) => ({ value: r.id, label: r.name })) },
    {
      key: 'governorate',
      label: labels.governorate,
      options: ((governorates.data ?? []) as { code: string; name_en: string; name_ar: string }[]).map((r) => ({
        value: r.code,
        label: locale === 'ar' ? r.name_ar : r.name_en,
      })),
    },
    {
      key: 'assignee',
      label: labels.assignee,
      options: ((users.data ?? []) as { id: string; full_name: string }[]).map((r) => ({ value: r.id, label: r.full_name })),
    },
    {
      key: 'payment',
      label: labels.payment,
      options: PAYMENT_METHODS.map((value) => ({ value, label: t.paymentMethod[value] ?? value })),
    },
    {
      key: 'payment_status',
      label: labels.payment_status,
      options: PAYMENT_STATUSES.map((value) => ({ value, label: t.paymentStatus[value] ?? value })),
    },
  ];

  // A filter with nothing to choose (no couriers set up, no read access) is noise.
  return all.filter((dimension) => dimension.options.length > 0);
}
