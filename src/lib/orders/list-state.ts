import type { Session } from '@/lib/auth/session';
import { searchTerm } from '@/lib/filters';
import {
  applyFilters,
  dateRangeFilter,
  isDatePreset,
  parseFilters,
  readDateRange,
  type ActiveFilter,
  type DatePreset,
} from '@/lib/orders/filters';
import { parseSort, type OrderSort } from '@/lib/orders/columns';

/**
 * The state of the orders list, read from the URL in exactly one place.
 *
 * The page, the export route and saved views all need the same answer to
 * "which orders is this person looking at". Before this module the page and
 * the export each parsed the URL themselves, and the export silently ignored
 * the date range — so "export current view" exported a different set of rows
 * than the screen showed. Now both call `readListState` and `narrowOrders`.
 */

/** Rows per page — shared so "export current view" exports exactly the page on screen. */
export const PAGE_SIZE = 25;

export type ListInput = {
  q?: string | null;
  f?: string | string[] | null;
  preset?: string | null;
  from?: string | null;
  to?: string | null;
  dateField?: string | null;
  sort?: string | null;
  archived?: string | null;
};

export type ListState = {
  term: string | null;
  /** The builder's clauses, without the date range. */
  filters: ActiveFilter[];
  /** What the query applies: filters plus the date range as one more clause. */
  effective: ActiveFilter[];
  range: { field: string; preset: DatePreset | null; from: string; to: string } | null;
  sort: OrderSort;
  archived: boolean;
};

export function readListState(input: ListInput, session: Session): ListState {
  const filters = parseFilters(input.f ?? undefined, session);
  const range = readDateRange(input);
  const rangeFilter = range ? dateRangeFilter(range.field, range.from, range.to) : null;

  return {
    term: searchTerm(input.q ?? undefined) || null,
    filters,
    effective: rangeFilter ? [...filters, rangeFilter] : filters,
    range,
    sort: parseSort(input.sort, session),
    archived: Boolean(input.archived),
  };
}

/** Reads a `URLSearchParams` (route handlers) into the same input shape. */
export function listInputFromSearch(params: URLSearchParams): ListInput {
  return {
    q: params.get('q'),
    f: params.getAll('f'),
    preset: params.get('preset'),
    from: params.get('from'),
    to: params.get('to'),
    dateField: params.get('dateField'),
    sort: params.get('sort'),
    archived: params.get('archived'),
  };
}

type Narrowable = {
  eq: (column: string, value: unknown) => Narrowable;
  is: (column: string, value: unknown) => Narrowable;
  not: (column: string, operator: string, value: unknown) => Narrowable;
  or: (filters: string) => Narrowable;
  order: (column: string, options: { ascending: boolean; nullsFirst?: boolean }) => Narrowable;
};

/**
 * Company, search, archive state, filters and sort — everything except paging
 * and the select list, which differ between the screen and the export.
 */
export function narrowOrders<T>(query: T, state: ListState, companyId: string | null): T {
  let result = query as unknown as Narrowable;

  if (companyId) result = result.eq('company_id', companyId);

  if (state.term) {
    const term = state.term;
    result = result.or(
      `order_number.ilike.%${term}%,customer_name.ilike.%${term}%,customer_phone.ilike.%${term}%,external_order_number.ilike.%${term}%`,
    );
  }

  result = state.archived ? result.not('archived_at', 'is', null) : result.is('archived_at', null);
  result = applyFilters(result, state.effective);
  result = result.order(state.sort.column, { ascending: state.sort.ascending });

  // A stable tiebreak, so paging never shows the same row twice.
  if (state.sort.column !== 'order_date') result = result.order('order_date', { ascending: false });

  return result as unknown as T;
}

/* -------------------------------------------------------------------------- */
/* §8 Saved views                                                              */
/* -------------------------------------------------------------------------- */

/** How a view's definition is stored in `saved_filters`. */
export type StoredView = {
  id: string;
  name: string;
  userId: string;
  isShared: boolean;
  filters: { f?: string[]; q?: string };
  columns: string[];
  sort: { value?: string };
  dateRange: { preset?: string; field?: string; from?: string; to?: string };
};

export function toStoredView(row: {
  id: string;
  name: string;
  user_id: string;
  is_shared: boolean | null;
  filters: unknown;
  columns: unknown;
  sort: unknown;
  date_range: unknown;
}): StoredView {
  const asObject = (value: unknown) =>
    value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const filters = asObject(row.filters);
  const sort = asObject(row.sort);
  const range = asObject(row.date_range);
  const str = (value: unknown) => (typeof value === 'string' && value ? value : undefined);

  return {
    id: row.id,
    name: row.name,
    userId: row.user_id,
    isShared: Boolean(row.is_shared),
    filters: {
      f: Array.isArray(filters.f) ? filters.f.filter((v): v is string => typeof v === 'string') : [],
      q: str(filters.q),
    },
    columns: Array.isArray(row.columns)
      ? row.columns.filter((v): v is string => typeof v === 'string')
      : [],
    sort: { value: str(sort.value) },
    dateRange: {
      preset: isDatePreset(range.preset) ? range.preset : undefined,
      field: str(range.field),
      from: str(range.from),
      to: str(range.to),
    },
  };
}

/** The URL that opens a view. Columns travel by view id, not in the URL. */
export function viewHref(view: StoredView): string {
  const search = new URLSearchParams();
  search.set('view', view.id);
  if (view.filters.q) search.set('q', view.filters.q);
  for (const entry of view.filters.f ?? []) search.append('f', entry);
  if (view.dateRange.field) search.set('dateField', view.dateRange.field);
  if (view.dateRange.preset) search.set('preset', view.dateRange.preset);
  else if (view.dateRange.from && view.dateRange.to) {
    search.set('from', view.dateRange.from);
    search.set('to', view.dateRange.to);
  }
  if (view.sort.value) search.set('sort', view.sort.value);
  return `/orders?${search}`;
}
