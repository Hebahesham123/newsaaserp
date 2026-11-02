/**
 * Dashboard filters — the date range, the date basis and the dimension filters.
 *
 * Kept free of server imports so the filter bar can share the same option
 * lists and parsing as the loader. Everything lives in the URL, like the
 * orders list, so a filtered dashboard can be bookmarked or sent to someone.
 *
 *   /?preset=last_month&basis=shipped&store=…&courier=…
 */

export const DATE_PRESETS = [
  'today',
  'yesterday',
  'last_7_days',
  'last_30_days',
  'this_month',
  'last_month',
  'all',
  'custom',
] as const;

export type DatePreset = (typeof DATE_PRESETS)[number];

/**
 * Which date a card's figure is measured against.
 *
 * `status` is the "final status, dated by when it was reached" rule: a
 * Delivered card counts deliveries that happened in the range, a Cancelled
 * card counts cancellations in the range, whatever day the order came in.
 * The other bases pin every card to one shared date instead.
 */
export const DATE_BASES = ['status', 'created', 'confirmed', 'shipped', 'delivered'] as const;

export type DateBasis = (typeof DATE_BASES)[number];

/** Single-value dimension filters. Each maps onto a column in the loader. */
export const DIMENSION_KEYS = [
  'merchant',
  'store',
  'source',
  'warehouse',
  'courier',
  'governorate',
  'assignee',
  'payment',
  'payment_status',
] as const;

export type DimensionKey = (typeof DIMENSION_KEYS)[number];

export const ORDER_SOURCES = [
  'shopify', 'woocommerce', 'amazon', 'noon', 'custom_api', 'mobile_app',
  'pos', 'excel_import', 'manual', 'social_commerce', 'whatsapp', 'call_center',
] as const;

export const PAYMENT_METHODS = [
  'cod', 'card', 'wallet', 'bank_transfer', 'payment_link', 'installment', 'other',
] as const;

export const PAYMENT_STATUSES = [
  'pending', 'authorized', 'paid', 'partially_paid', 'refunded', 'voided', 'failed',
] as const;

export type DashboardFilters = {
  preset: DatePreset;
  /** yyyy-mm-dd, only meaningful for `custom`. */
  from: string | null;
  to: string | null;
  basis: DateBasis;
  dims: Partial<Record<DimensionKey, string>>;
  /** Cards or calendar. */
  view: 'cards' | 'calendar';
  /** yyyy-mm for the calendar. */
  month: string | null;
  /** Shows the remove / reorder controls on each card. */
  edit: boolean;
};

export type ResolvedRange = {
  /** Inclusive ISO timestamp, or null for open. */
  from: string | null;
  /** Exclusive ISO timestamp, or null for open. */
  to: string | null;
};

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_RE = /^\d{4}-\d{2}$/;
const ID_RE = /^[\w.-]{1,64}$/;

type RawParams = Record<string, string | string[] | undefined>;

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export function parseDashboardFilters(params: RawParams): DashboardFilters {
  const presetRaw = first(params.preset);
  const basisRaw = first(params.basis);
  const fromRaw = first(params.from);
  const toRaw = first(params.to);
  const monthRaw = first(params.month);

  const from = fromRaw && DAY_RE.test(fromRaw) ? fromRaw : null;
  const to = toRaw && DAY_RE.test(toRaw) ? toRaw : null;

  let preset: DatePreset = DATE_PRESETS.includes(presetRaw as DatePreset)
    ? (presetRaw as DatePreset)
    : 'this_month';
  // A custom range with no dates is no range at all.
  if (preset === 'custom' && !from && !to) preset = 'this_month';

  const dims: Partial<Record<DimensionKey, string>> = {};
  for (const key of DIMENSION_KEYS) {
    const value = first(params[key]);
    // Values only ever reach PostgREST as filter arguments; reject anything
    // that is not a plain identifier rather than trying to escape it.
    if (value && ID_RE.test(value)) dims[key] = value;
  }

  return {
    preset,
    from: preset === 'custom' ? from : null,
    to: preset === 'custom' ? to : null,
    basis: DATE_BASES.includes(basisRaw as DateBasis) ? (basisRaw as DateBasis) : 'status',
    dims,
    view: first(params.view) === 'calendar' ? 'calendar' : 'cards',
    month: monthRaw && MONTH_RE.test(monthRaw) ? monthRaw : null,
    edit: first(params.edit) === '1',
  };
}

function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function addDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

function parseDay(day: string): Date {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function formatDay(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Turns a preset into concrete bounds. `now` is passed in so tests and callers agree. */
export function resolveRange(filters: DashboardFilters, now: Date = new Date()): ResolvedRange {
  const today = startOfDay(now);

  switch (filters.preset) {
    case 'today':
      return { from: today.toISOString(), to: addDays(today, 1).toISOString() };
    case 'yesterday':
      return { from: addDays(today, -1).toISOString(), to: today.toISOString() };
    case 'last_7_days':
      return { from: addDays(today, -6).toISOString(), to: addDays(today, 1).toISOString() };
    case 'last_30_days':
      return { from: addDays(today, -29).toISOString(), to: addDays(today, 1).toISOString() };
    case 'this_month':
      return {
        from: new Date(today.getFullYear(), today.getMonth(), 1).toISOString(),
        to: new Date(today.getFullYear(), today.getMonth() + 1, 1).toISOString(),
      };
    case 'last_month':
      return {
        from: new Date(today.getFullYear(), today.getMonth() - 1, 1).toISOString(),
        to: new Date(today.getFullYear(), today.getMonth(), 1).toISOString(),
      };
    case 'custom':
      return {
        from: filters.from ? parseDay(filters.from).toISOString() : null,
        to: filters.to ? addDays(parseDay(filters.to), 1).toISOString() : null,
      };
    case 'all':
    default:
      return { from: null, to: null };
  }
}

/** The month the calendar opens on: the explicit one, else the range's start, else now. */
export function calendarMonth(filters: DashboardFilters, now: Date = new Date()): { year: number; month: number } {
  if (filters.month) {
    const [y, m] = filters.month.split('-').map(Number);
    return { year: y, month: m - 1 };
  }
  const range = resolveRange(filters, now);
  const anchor = range.from ? new Date(range.from) : now;
  return { year: anchor.getFullYear(), month: anchor.getMonth() };
}

/** Rebuilds a query string, overriding some keys. `null` removes a key. */
export function dashboardHref(
  filters: DashboardFilters,
  overrides: Record<string, string | null> = {},
  company?: string | null,
): string {
  const params = new URLSearchParams();
  if (company) params.set('company', company);
  if (filters.preset !== 'this_month') params.set('preset', filters.preset);
  if (filters.preset === 'custom') {
    if (filters.from) params.set('from', filters.from);
    if (filters.to) params.set('to', filters.to);
  }
  if (filters.basis !== 'status') params.set('basis', filters.basis);
  for (const [key, value] of Object.entries(filters.dims)) {
    if (value) params.set(key, value);
  }
  if (filters.view !== 'cards') params.set('view', filters.view);
  if (filters.month) params.set('month', filters.month);
  if (filters.edit) params.set('edit', '1');

  for (const [key, value] of Object.entries(overrides)) {
    if (value === null) params.delete(key);
    else params.set(key, value);
  }

  const query = params.toString();
  return query ? `/?${query}` : '/';
}
