import Link from 'next/link';
import type { Route } from 'next';
import { ArrowDown, ArrowUp, Plus, Upload } from 'lucide-react';
import { requirePermission, can } from '@/lib/auth/session';
import { getDictionary, getLocale } from '@/i18n/server';
import { createServerSupabase } from '@/lib/supabase/server';
import {
  Badge,
  ButtonLink,
  Card,
  EmptyState,
  PageHeader,
  StatTile,
  Table,
  Td,
  Th,
  Tr,
} from '@/components/ui';
import {
  DateTime,
  Money,
  OrderSourceLabel,
  OrderStatusBadge,
  RiskBadge,
} from '@/components/status-badge';
import { cn } from '@/lib/utils';
import {
  allowedOrderColumns,
  visibleOrderColumns,
  selectForColumns,
  serializeSort,
  type OrderColumn,
} from '@/lib/orders/columns';
import {
  allowedFilterFields,
  filterEmbeds,
  serializeFilter,
  OPERATORS_BY_TYPE,
  DATE_PRESETS,
} from '@/lib/orders/filters';
import {
  narrowOrders,
  readListState,
  toStoredView,
  viewHref,
  PAGE_SIZE,
} from '@/lib/orders/list-state';
import { loadOrderSummary } from '@/lib/orders/summary';
import { OrderFilterBar, type ClientFilterField, type ClientChip } from './filter-bar';
import { DateRangePicker } from './date-range';
import { ViewsMenu, SaveViewButton, SaveAsNewViewButton, type ClientView } from './saved-views';
import { OrdersMoreMenu } from './more-menu';
import { ExportWizard } from './export-wizard';
import { OrderSelectionForm, CopyOrderNumber, RowCheckbox, type BulkMenu } from './order-selection';
import { RaiseTicketButton } from '../tickets/raise-ticket-dialog';

type Params = {
  q?: string;
  f?: string | string[];
  preset?: string;
  from?: string;
  to?: string;
  dateField?: string;
  sort?: string;
  view?: string;
  page?: string;
  archived?: string;
};

/**
 * §Order Listing Page.
 *
 * Assembled in the order the brief lays out: summary cards, then saved views,
 * search, the filter builder and date range, then selection, then the table.
 * Every decision that depends on who is looking — which cards, columns,
 * filters, views, bulk actions and export columns — is made here on the
 * server, so the browser is never sent a choice the viewer may not make.
 *
 * All list state is in the URL (see `lib/orders/list-state.ts`), which is what
 * lets a saved view be a link and the export reproduce exactly this list.
 */
export default async function OrdersPage({ searchParams }: { searchParams: Promise<Params> }) {
  const session = await requirePermission('orders.view');
  const canRaiseTicket = can(session, 'tickets.create');
  const params = await searchParams;
  const t = await getDictionary();
  const locale = await getLocale();
  const supabase = await createServerSupabase();

  const companyId = session.profile.company_id;
  const scoped = <T,>(query: T): T =>
    companyId ? ((query as unknown as { eq: (c: string, v: string) => T }).eq('company_id', companyId)) : query;

  /* --- preference and saved views (§6, §8) -------------------------------- */

  const [{ data: preference }, { data: viewRows }] = await Promise.all([
    supabase
      .from('user_table_preferences')
      .select('columns, density')
      .eq('user_id', session.profile.id)
      .eq('screen', 'orders')
      .maybeSingle(),
    supabase
      .from('saved_filters')
      .select('id, name, user_id, is_shared, filters, columns, sort, date_range')
      .eq('scope', 'orders')
      .order('name'),
  ]);

  const views = (viewRows ?? []).map(toStoredView);
  const activeView = params.view ? (views.find((view) => view.id === params.view) ?? null) : null;

  const allowedColumns = allowedOrderColumns(session);
  // An open view brings its own columns; otherwise the person's own layout.
  const columns = visibleOrderColumns(
    session,
    activeView && activeView.columns.length > 0
      ? activeView.columns
      : (preference?.columns as string[] | undefined),
  );
  const density = preference?.density === 'compact' ? 'compact' : 'comfortable';

  /* --- filters (§7), date range (§11), sort ------------------------------- */

  const state = readListState(params, session);

  /* --- the query ---------------------------------------------------------- */

  const page = Math.max(Number(params.page ?? 1) || 1, 1);
  const offset = (page - 1) * PAGE_SIZE;

  const select = [selectForColumns(columns), ...filterEmbeds(state.effective)].join(', ');
  const query = narrowOrders(
    supabase.from('orders').select(select, { count: 'exact' }),
    state,
    companyId,
  ).range(offset, offset + PAGE_SIZE - 1);

  const fieldAllowed = new Set(allowedFilterFields(session).map((field) => field.key));

  const [
    { data: orders, count },
    summary,
    { data: assignees },
    { data: stores },
    { data: merchants },
    { data: warehouses },
    { data: affiliates },
    { data: couriers },
    { data: reasons },
  ] = await Promise.all([
    query,
    loadOrderSummary(session, companyId),
    scoped(
      supabase
        .from('app_users')
        .select('id, full_name')
        .eq('status', 'active')
        .is('archived_at', null)
        .order('full_name')
        .limit(300),
    ),
    scoped(supabase.from('stores').select('id, name').is('archived_at', null).order('name').limit(300)),
    fieldAllowed.has('merchant')
      ? scoped(supabase.from('merchants').select('id, name').is('archived_at', null).order('name').limit(300))
      : Promise.resolve({ data: [] as { id: string; name: string }[] }),
    fieldAllowed.has('warehouse')
      ? scoped(supabase.from('warehouses').select('id, name').is('archived_at', null).order('name').limit(300))
      : Promise.resolve({ data: [] as { id: string; name: string }[] }),
    fieldAllowed.has('affiliate')
      ? scoped(supabase.from('affiliates').select('id, name').order('name').limit(300))
      : Promise.resolve({ data: [] as { id: string; name: string }[] }),
    fieldAllowed.has('shipping_company')
      ? scoped(supabase.from('couriers').select('id, name').is('archived_at', null).order('name').limit(100))
      : Promise.resolve({ data: [] as { id: string; name: string }[] }),
    can(session, 'orders.cancel')
      ? scoped(
          supabase
            .from('cancellation_reasons')
            .select('id, name_en, name_ar, requires_note')
            .eq('is_active', true)
            .order('sort_order'),
        )
      : Promise.resolve({ data: [] as { id: string; name_en: string; name_ar: string; requires_note: boolean }[] }),
  ]);

  const rows = (orders ?? []) as unknown as Record<string, unknown>[];

  /* --- what to hand the client components -------------------------------- */

  // Options for fields whose values are this company's records.
  const named = (list: { id: string; name: string }[] | null) =>
    (list ?? []).map((row) => ({ value: row.id, label: row.name }));
  const dynamicOptions: Record<string, { value: string; label: string }[]> = {
    store: named(stores),
    merchant: named(merchants),
    warehouse: named(warehouses),
    affiliate: named(affiliates),
    shipping_company: named(couriers),
    assigned_to: (assignees ?? []).map((user) => ({ value: user.id, label: user.full_name })),
  };

  const clientFields: ClientFilterField[] = allowedFilterFields(session).map((field) => ({
    key: field.key,
    label: field.label(t),
    type: field.type,
    isDateField: field.isDateField,
    operators: OPERATORS_BY_TYPE[field.type].map((operator) => ({
      value: operator,
      label: t.filterOperator[operator],
    })),
    options: field.dynamic
      ? dynamicOptions[field.key]
      : field.options?.map((value) => ({
          value,
          label: field.optionLabel ? field.optionLabel(value, t) : value,
        })),
  }));

  const optionLabel = (fieldKey: string, value: string) =>
    clientFields.find((field) => field.key === fieldKey)?.options?.find((option) => option.value === value)
      ?.label ?? value;

  // The date range has its own control, so it is not repeated as a chip.
  const chips: ClientChip[] = state.filters.map((filter) => ({
    raw: serializeFilter(filter),
    fieldKey: filter.field.key,
    label: `${filter.field.label(t)} ${t.filterOperator[filter.operator]} ${
      filter.values.map((value) => optionLabel(filter.field.key, value)).join(filter.operator === 'between' ? ' – ' : ', ') ||
      ''
    }`.trim(),
  }));

  const clientViews: ClientView[] = views.map((view) => ({
    id: view.id,
    name: view.name,
    href: viewHref(view),
    isShared: view.isShared,
    isMine: view.userId === session.profile.id,
  }));
  const activeClientView = clientViews.find((view) => view.id === activeView?.id) ?? null;
  const canShareViews = can(session, 'orders.views.share');
  const canSaveViews = Boolean(companyId);
  const columnKeys = columns.map((column) => column.key as string);

  const bulkMenu: BulkMenu = {
    canAssign: can(session, 'orders.assign'),
    statuses: [
      ...(can(session, 'orders.confirm') ? [{ value: 'confirmed', label: t.orderStatus.confirmed }] : []),
      ...(can(session, 'orders.release')
        ? [{ value: 'ready_for_warehouse', label: t.orderStatus.ready_for_warehouse }]
        : []),
      ...(can(session, 'orders.cancel')
        ? [{ value: 'cancelled', label: t.orderStatus.cancelled, danger: true }]
        : []),
    ],
    queues: can(session, 'orders.assign')
      ? (['pending_review', 'pending_assignment', 'callback'] as const).map((value) => ({
          value,
          label: t.orderStatus[value],
        }))
      : [],
    canTag: can(session, 'orders.edit'),
    canExport: can(session, 'orders.export'),
    canArchive: can(session, 'orders.archive'),
  };

  const cardHref = (cardFilters: string[]) => {
    const search = new URLSearchParams();
    for (const entry of cardFilters) search.append('f', entry);
    return `/orders${search.toString() ? `?${search}` : ''}` as Route;
  };

  /** The current URL with some keys changed — paging and sorting keep everything else. */
  const hrefWith = (changes: Record<string, string | null>) => {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (Array.isArray(value)) for (const entry of value) search.append(key, entry);
      else if (typeof value === 'string' && value) search.set(key, value);
    }
    for (const [key, value] of Object.entries(changes)) {
      if (value === null) search.delete(key);
      else search.set(key, value);
    }
    return `/orders${search.toString() ? `?${search}` : ''}` as Route;
  };

  const sortHref = (column: OrderColumn) => {
    const ascending = state.sort.key === column.key ? !state.sort.ascending : false;
    return hrefWith({
      sort: serializeSort({ key: column.key, column: column.sortBy!, ascending }),
      page: null,
    });
  };

  const totalPages = Math.max(Math.ceil((count ?? 0) / PAGE_SIZE), 1);
  const pageHref = (target: number) => hrefWith({ page: target > 1 ? String(target) : null });

  const L = t.ordersList;

  return (
    <>
      <PageHeader
        title={t.orders.title}
        subtitle={t.orders.subtitle}
        actions={
          <>
            <ButtonLink href="/confirmation" variant="secondary">
              {t.orders.confirmationTitle}
            </ButtonLink>

            {can(session, 'orders.import') ? (
              <ButtonLink href="/orders/import" variant="secondary">
                <Upload className="size-4" />
                {t.orderImport.title}
              </ButtonLink>
            ) : null}
            {can(session, 'orders.create') ? (
              <ButtonLink href="/orders/new" variant="primary">
                <Plus className="size-4" />
                {t.orderEntry.title}
              </ButtonLink>
            ) : null}
          </>
        }
      />

      {/* §9 Role-based operational summary — what needs action now. */}
      {summary.length > 0 ? (
        <div className="mb-5 grid gap-3 sm:grid-cols-3 xl:grid-cols-6">
          {summary.map((card) => {
            const tile = (
              <StatTile
                label={card.label(t)}
                value={
                  card.isMoney
                    ? card.value.toLocaleString(locale === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB')
                    : card.value
                }
                hint={card.isMoney ? (session.company?.base_currency ?? 'EGP') : undefined}
                tone={card.tone}
              />
            );

            // A card whose number cannot be reached by clicking is a number
            // nobody can act on — but only the ones backed by a filter can.
            return card.filters.length > 0 ? (
              <Link key={card.key} href={cardHref(card.filters)} className="block">
                {tile}
              </Link>
            ) : (
              <div key={card.key}>{tile}</div>
            );
          })}
        </div>
      ) : null}

      <OrderFilterBar
        fields={clientFields}
        chips={chips}
        searchValue={params.q ?? ''}
        labels={{
          addFilter: t.orders.addFilter,
          searchFilters: L.filter.searchFields,
          apply: L.filter.apply,
          clearAll: t.orders.clearAll,
          search: `${t.orders.orderNumber} / ${t.orders.customer} / ${t.orders.phone}`,
          value: L.filter.value,
          searchValues: L.filter.searchValues,
          noValues: L.filter.noValues,
          pickField: L.filter.pickField,
          remove: L.filter.remove,
        }}
        leading={
          canSaveViews ? (
            <ViewsMenu
              views={clientViews}
              activeId={activeView?.id ?? null}
              canShare={canShareViews}
              labels={L.views}
            />
          ) : null
        }
        trailing={
          <>
            <DateRangePicker
              presets={DATE_PRESETS.map((preset) => ({ value: preset, label: t.datePreset[preset] }))}
              dateFields={clientFields
                .filter((field) => field.isDateField)
                .map((field) => ({ value: field.key, label: field.label }))}
              current={state.range}
              locale={locale}
              labels={L.dates}
            />
            {canSaveViews ? (
              <SaveViewButton
                activeView={activeClientView}
                columns={columnKeys}
                canShare={canShareViews}
                labels={L.views}
              />
            ) : null}
            <OrdersMoreMenu
              canExport={can(session, 'orders.export')}
              canImport={can(session, 'orders.import')}
              density={density}
              columnPicker={{
                // Visible columns first, in their order; the rest after.
                columns: [
                  ...columns.map((column) => ({ key: column.key, label: column.label(t), checked: true })),
                  ...allowedColumns
                    .filter((column) => !columns.some((visible) => visible.key === column.key))
                    .map((column) => ({ key: column.key, label: column.label(t), checked: false })),
                ],
                activeView: activeClientView
                  ? { id: activeClientView.id, isMine: activeClientView.isMine }
                  : null,
                labels: {
                  customizeColumns: t.orders.customizeColumns,
                  columnsHint: `${t.orders.columnsHint} ${L.columns.saved}`,
                  apply: t.orders.apply,
                  resetToDefault: t.orders.resetToDefault,
                  search: L.columns.search,
                  drag: L.columns.drag,
                },
              }}
              labels={L.more}
            />
          </>
        }
        chipsTrailing={
          canSaveViews && (chips.length > 0 || state.range || state.term) ? (
            <SaveAsNewViewButton columns={columnKeys} canShare={canShareViews} labels={L.views} />
          ) : null
        }
      />

      {can(session, 'orders.export') ? (
        <ExportWizard
          pageCount={rows.length}
          matchingCount={count ?? 0}
          page={page}
          columns={allowedColumns.map((column) => ({
            key: column.key,
            label: column.label(t),
            visible: columns.some((visible) => visible.key === column.key),
          }))}
          locale={locale}
          labels={L.export}
        />
      ) : null}

      <OrderSelectionForm
        menu={bulkMenu}
        assignees={(assignees ?? []).map((user) => ({ id: user.id, name: user.full_name }))}
        cancelReasons={(reasons ?? [])
          .filter((reason) => !reason.requires_note)
          .map((reason) => ({ id: reason.id, name: locale === 'ar' ? reason.name_ar : reason.name_en }))}
        labels={{ selected: t.orders.selected, bulkActions: t.orders.bulkActions, ...L.bulk }}
      >
        <Card
          className={cn(
            density === 'compact' && '[&_td]:py-1.5 [&_th]:py-2 [&_td]:text-xs',
          )}
        >
          {rows.length === 0 ? (
            <EmptyState title={t.orders.noOrders} hint={t.orders.subtitle} />
          ) : (
            <Table>
              <thead>
                <tr>
                  <Th className="w-10" />
                  <Th className="w-16" />
                  {columns.map((column) => (
                    <Th key={column.key} className={column.align === 'end' ? 'text-end' : undefined}>
                      {column.sortBy ? (
                        <Link
                          href={sortHref(column)}
                          className="inline-flex items-center gap-1 hover:text-ink"
                          title={L.sortBy}
                        >
                          {column.label(t)}
                          {state.sort.key === column.key ? (
                            state.sort.ascending ? (
                              <ArrowUp className="size-3" aria-label={L.ascending} />
                            ) : (
                              <ArrowDown className="size-3" aria-label={L.descending} />
                            )
                          ) : null}
                        </Link>
                      ) : (
                        column.label(t)
                      )}
                    </Th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((order) => (
                  <Tr key={String(order.id)}>
                    <Td>
                      <RowCheckbox id={String(order.id)} label={String(order.order_number)} />
                    </Td>
                    <Td>
                      <div className="flex items-center gap-0.5">
                        <CopyOrderNumber
                          value={String(order.order_number)}
                          label={t.orders.copyOrderNumber}
                          copiedLabel={L.copied}
                        />
                        {canRaiseTicket ? (
                          <RaiseTicketButton
                            orderId={String(order.id)}
                            orderNumber={String(order.order_number)}
                          />
                        ) : null}
                      </div>
                    </Td>
                    {columns.map((column) => (
                      <Td
                        key={column.key}
                        className={column.align === 'end' ? 'text-end' : undefined}
                      >
                        {renderCell(column, order, t, locale)}
                      </Td>
                    ))}
                  </Tr>
                ))}
              </tbody>
            </Table>
          )}
        </Card>
      </OrderSelectionForm>

      {rows.length > 0 ? (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-xs text-ink-subtle">
          <span>
            {t.common.showing} {offset + 1}–{offset + rows.length} {t.common.of} {count ?? 0}
          </span>

          {totalPages > 1 ? (
            <div className="flex items-center gap-1">
              {page > 1 ? (
                <Link href={pageHref(page - 1)} className="rounded border border-border px-2 py-1 hover:bg-surface-muted">
                  ‹
                </Link>
              ) : null}
              <span className="px-2 tnum">
                {page} / {totalPages}
              </span>
              {page < totalPages ? (
                <Link href={pageHref(page + 1)} className="rounded border border-border px-2 py-1 hover:bg-surface-muted">
                  ›
                </Link>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

/**
 * One cell.
 *
 * Kept as a switch rather than a renderer per column: the set is closed, every
 * branch is two lines, and a table of render functions would be more machinery
 * than the problem has.
 */
function renderCell(
  column: OrderColumn,
  order: Record<string, unknown>,
  t: Awaited<ReturnType<typeof getDictionary>>,
  locale: string,
) {
  const embedded = <T,>(key: string): T | null => (order[key] as T) ?? null;

  switch (column.key) {
    case 'order_number':
      return (
        <span className="tnum font-medium" dir="ltr">
          <Link href={`/orders/${String(order.id)}` as Route} className="text-brand hover:underline">
            {String(order.order_number)}
          </Link>
          {order.is_duplicate ? (
            <Badge tone="warning" className="ms-2 text-[10px]">
              {t.orders.duplicate}
            </Badge>
          ) : null}
        </span>
      );

    case 'order_date':
      return <DateTime value={String(order.order_date)} />;

    case 'customer':
      return String(order.customer_name ?? '—');

    case 'phone':
      return (
        <span dir="ltr" className="tnum">
          {String(order.customer_phone ?? '—')}
        </span>
      );

    case 'company': {
      const company = embedded<{ name_en: string; name_ar: string }>('companies');
      return company ? (locale === 'ar' ? company.name_ar : company.name_en) : '—';
    }

    case 'merchant':
      return embedded<{ name: string }>('merchants')?.name ?? '—';

    case 'store':
      return embedded<{ name: string }>('stores')?.name ?? '—';

    case 'source':
      return <OrderSourceLabel source={order.source as never} />;

    case 'channel_order_number':
      return (
        <span dir="ltr" className="tnum text-ink-muted">
          {String(order.external_order_number ?? '—')}
        </span>
      );

    case 'governorate':
      return String(order.governorate ?? '—');

    case 'city':
      return String(order.city ?? '—');

    case 'items': {
      const items = order.order_items as { count: number }[] | null;
      return <span className="tnum">{items?.[0]?.count ?? 0}</span>;
    }

    case 'total':
      return <Money amount={order.total as number} currency={order.currency as string} />;

    case 'payment_method':
      return t.paymentMethod[order.payment_method as keyof typeof t.paymentMethod] ?? '—';

    case 'payment_status':
      return order.payment_status ? (
        <Badge tone={order.payment_status === 'paid' ? 'success' : order.payment_status === 'pending' ? 'warning' : 'neutral'}>
          {t.paymentStatus[order.payment_status as keyof typeof t.paymentStatus] ?? String(order.payment_status)}
        </Badge>
      ) : (
        '—'
      );

    case 'status':
      return <OrderStatusBadge status={order.status as never} />;

    case 'stage':
      return t.orderStage[order.stage as keyof typeof t.orderStage] ?? '—';

    case 'fulfillment': {
      const shipments = order.shipments as { status: string }[] | null;
      return shipments?.length ? (
        <Badge tone="success">{t.ordersList.fulfillment.fulfilled}</Badge>
      ) : (
        <Badge tone="warning">{t.ordersList.fulfillment.unfulfilled}</Badge>
      );
    }

    case 'delivery_status': {
      const shipments = order.shipments as { status: string }[] | null;
      const status = shipments?.[0]?.status;
      return status ? (
        <Badge tone="info">{t.shipmentStatus[status as keyof typeof t.shipmentStatus] ?? status}</Badge>
      ) : (
        <span className="text-ink-subtle">—</span>
      );
    }

    case 'shipping_company': {
      const shipments = order.shipments as { couriers: { name: string } | null }[] | null;
      return shipments?.[0]?.couriers?.name ?? '—';
    }

    case 'tracking_number': {
      const shipments = order.shipments as { awb: string | null }[] | null;
      return (
        <span dir="ltr" className="tnum text-ink-muted">
          {shipments?.[0]?.awb ?? '—'}
        </span>
      );
    }

    case 'warehouse':
      return embedded<{ name: string }>('warehouses')?.name ?? '—';

    case 'assigned_to':
      return (
        embedded<{ full_name: string }>('app_users')?.full_name ?? (
          <span className="text-ink-subtle">{t.orders.unassigned}</span>
        )
      );

    case 'affiliate':
      return embedded<{ name: string }>('affiliates')?.name ?? '—';

    case 'calls':
      return <span className="tnum">{Number(order.call_attempts ?? 0)}</span>;

    case 'risk_score':
      return <RiskBadge score={order.risk_score as number} />;

    case 'last_action':
      return <DateTime value={String(order.updated_at)} />;

    case 'tags': {
      const tags = (order.tags ?? []) as string[];
      return tags.length > 0 ? (
        <div className="flex flex-wrap gap-1">
          {tags.slice(0, 3).map((tag) => (
            <Badge key={tag} tone="neutral" className="text-[10px]">
              {tag}
            </Badge>
          ))}
        </div>
      ) : (
        <span className="text-ink-subtle">—</span>
      );
    }
  }
}
