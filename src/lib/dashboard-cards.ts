import 'server-only';

import type { Dictionary } from '@/i18n/dictionaries/en';
import type { Tone } from '@/components/ui';
import { createServerSupabase } from '@/lib/supabase/server';
import { can, type Session } from '@/lib/auth/session';
import { loadActiveModules, type ActiveModules } from '@/lib/dashboard';
import {
  resolveRange,
  type DashboardFilters,
  type DimensionKey,
  type ResolvedRange,
} from '@/lib/dashboard-filters';

/**
 * §Dashboard — the card catalogue.
 *
 * Every number the dashboard can show is one entry here: a key, a category,
 * the module and permission that gate it, the date that dates it, and a loader.
 * The person picks which of the cards they are allowed to see actually appear,
 * and only those cards' loaders run — a dashboard of six cards costs six cards'
 * worth of queries, not the whole catalogue.
 *
 * Dates. Each card names its own status date: Confirmed is dated by
 * `confirmed_at`, Delivered by the shipment's `delivered_at`, and so on. Under
 * the default `status` basis that is the date used — "orders that reached this
 * status in the range". Picking another basis (created, confirmed, shipped,
 * delivered) instead dates every card by that one shared date, which is how
 * you ask "of the orders created last month, how many are delivered by now".
 *
 * Filters. Order-level dimensions (store, merchant, source, …) live on
 * `orders`; the courier lives on `shipments`. A card on another table reaches
 * them through an inner embed, so "returns for store X" is the same filter as
 * "orders for store X" without each card re-implementing it.
 */

export const CARD_CATEGORIES = [
  'orders',
  'confirmation',
  'sales',
  'warehouse',
  'shipping',
  'returns',
  'cod',
  'customers',
  'products',
  'tickets',
  'alerts',
] as const;

export type CardCategory = (typeof CARD_CATEGORIES)[number];

export type CardFormat = 'count' | 'money' | 'percent' | 'hours' | 'days' | 'decimal';

export type CardValue =
  | { kind: 'stat'; value: number | null; format: CardFormat; hint?: string }
  | { kind: 'bars'; rows: { label: string; value: number }[]; format: CardFormat };

/* -------------------------------------------------------------------------- */
/* Query plumbing                                                             */
/* -------------------------------------------------------------------------- */

// PostgREST's builder types each method against one table's columns; a helper
// that targets several tables cannot satisfy that statically. Every column
// name below comes from this file, never from the request.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Q = any;

/** Tables that relate to orders (and through them to shipments). */
type LinkedTable = 'orders' | 'shipments' | 'returns' | 'cod_collections' | 'tickets' | 'order_items';

/** Tables with no order link: scoped by company and their own columns only. */
type PlainTable =
  | 'warehouse_tasks'
  | 'stock_on_hand'
  | 'delayed_shipments'
  | 'customers'
  | 'approval_requests'
  | 'sync_log'
  | 'unmapped_products'
  | 'stores';

/** Where a date lives, relative to the order/shipment pair. */
type DateTarget = { on: 'order' | 'shipment' | 'self'; column: string };

const O = (column: string): DateTarget => ({ on: 'order', column });
const S = (column: string): DateTarget => ({ on: 'shipment', column });
const SELF = (column: string): DateTarget => ({ on: 'self', column });

/** Order columns behind each dimension filter. */
const ORDER_DIMENSIONS: Partial<Record<DimensionKey, string>> = {
  merchant: 'merchant_id',
  store: 'store_id',
  source: 'source',
  warehouse: 'warehouse_id',
  assignee: 'assigned_to',
  payment: 'payment_method',
  payment_status: 'payment_status',
};

/** Own columns that plain tables can honour. */
const PLAIN_DIMENSIONS: Record<PlainTable, Partial<Record<DimensionKey, string>>> = {
  warehouse_tasks: { warehouse: 'warehouse_id' },
  stock_on_hand: { warehouse: 'warehouse_id', merchant: 'merchant_id' },
  delayed_shipments: { courier: 'courier_id', merchant: 'merchant_id' },
  customers: { merchant: 'merchant_id' },
  approval_requests: {},
  sync_log: { store: 'store_id' },
  unmapped_products: {},
  stores: { merchant: 'merchant_id' },
};

const BASIS_TARGET: Record<Exclude<DashboardFilters['basis'], 'status'>, DateTarget> = {
  created: O('order_date'),
  confirmed: O('confirmed_at'),
  shipped: S('handed_over_at'),
  delivered: S('delivered_at'),
};

const PAGE = 1000;
/** Upper bound on rows read for a sum or breakdown. */
const MAX_ROWS = 20_000;

export type CardContext = {
  supabase: Q;
  companyId: string;
  filters: DashboardFilters;
  range: ResolvedRange;
  /** Spellings that count as the chosen governorate on the free-text column. */
  governorateValues: string[] | null;
  t: Dictionary;
  locale: 'en' | 'ar';
  can: (code: string) => boolean;
};

type CallOptions = {
  /** Overrides the card's status date for this one query. `'none'` = undated. */
  date?: DateTarget | 'none';
};

/**
 * A query builder for one card. Applies company scope, the dimension filters
 * and the right date, then hands the builder to the card to add its own
 * conditions.
 */
class Scope {
  constructor(
    private ctx: CardContext,
    private statusDate: DateTarget | null,
  ) {}

  private dateFor(options?: CallOptions): DateTarget | null {
    if (options?.date === 'none') return null;
    const own = options?.date ?? this.statusDate;
    if (!own) return null;
    if (this.ctx.filters.basis === 'status') return own;
    // A basis pins every order-linked card to the one shared date. (Plain
    // tables never come through here; they always keep their own date.)
    return BASIS_TARGET[this.ctx.filters.basis];
  }

  private applyRange(query: Q, column: string): Q {
    let q = query;
    if (this.ctx.range.from) q = q.gte(column, this.ctx.range.from);
    if (this.ctx.range.to) q = q.lt(column, this.ctx.range.to);
    return q;
  }

  /** Builds a linked-table query. Returns a fresh builder each call. */
  linked(table: LinkedTable, select: string, options?: CallOptions & { head?: boolean }): Q {
    const { filters, companyId, governorateValues } = this.ctx;
    const date = this.dateFor(options);

    const orderDims = Object.entries(ORDER_DIMENSIONS).filter(([key]) => filters.dims[key as DimensionKey]);
    const needCourier = Boolean(filters.dims.courier);
    const needGov = Boolean(governorateValues && governorateValues.length > 0);

    // A self date on orders/shipments is the same as the order/shipment date.
    let target = date;
    if (target?.on === 'self' && table === 'orders') target = O(target.column);
    if (target?.on === 'self' && table === 'shipments') target = S(target.column);

    const needShip = needCourier || target?.on === 'shipment';
    const needOrder =
      table !== 'orders' && (orderDims.length > 0 || needGov || target?.on === 'order');

    // Prefixes for order and shipment columns, and the embeds that make them reachable.
    let orderPrefix = '';
    let shipPrefix = '';
    const embeds: string[] = [];

    switch (table) {
      case 'orders':
        if (needShip) {
          // The dates ride along so the calendar can read them back.
          embeds.push('shipments!inner(id, handed_over_at, delivered_at)');
          shipPrefix = 'shipments.';
        }
        break;
      case 'shipments':
        if (needOrder) {
          embeds.push('orders!inner(id)');
          orderPrefix = 'orders.';
        }
        break;
      case 'returns':
      case 'cod_collections':
        if (needOrder) {
          embeds.push('orders!inner(id)');
          orderPrefix = 'orders.';
        }
        if (needShip) {
          embeds.push('shipments!inner(id)');
          shipPrefix = 'shipments.';
        }
        break;
      case 'tickets':
      case 'order_items':
        orderPrefix = 'orders.';
        if (needShip) {
          embeds.push('orders!inner(id, shipments!inner(id))');
          shipPrefix = 'orders.shipments.';
        } else if (needOrder) {
          embeds.push('orders!inner(id)');
        }
        break;
    }

    const fullSelect = [select, ...embeds].filter(Boolean).join(', ');
    let q: Q = this.ctx.supabase
      .from(table)
      .select(fullSelect, options?.head ? { count: 'exact', head: true } : undefined)
      .eq('company_id', companyId);

    if (table === 'orders') q = q.is('archived_at', null);

    for (const [key, column] of orderDims) {
      q = q.eq(`${orderPrefix}${column}`, filters.dims[key as DimensionKey]);
    }
    if (needGov) q = q.in(`${orderPrefix}governorate`, governorateValues);
    if (needCourier) q = q.eq(`${shipPrefix}courier_id`, filters.dims.courier);

    if (target) {
      const prefix = target.on === 'order' ? orderPrefix : target.on === 'shipment' ? shipPrefix : '';
      q = this.applyRange(q, `${prefix}${target.column}`);
    }

    return q;
  }

  /** Builds a plain-table query. Only its own date and columns apply. */
  plain(table: PlainTable, select: string, options?: CallOptions & { head?: boolean }): Q {
    const { filters, companyId } = this.ctx;
    let q: Q = this.ctx.supabase
      .from(table)
      .select(select, options?.head ? { count: 'exact', head: true } : undefined)
      .eq('company_id', companyId);

    for (const [key, column] of Object.entries(PLAIN_DIMENSIONS[table])) {
      const value = filters.dims[key as DimensionKey];
      if (value && column) q = q.eq(column, value);
    }

    const date = options?.date === 'none' ? null : (options?.date ?? this.statusDate);
    if (date && date.on === 'self') q = this.applyRange(q, date.column);

    return q;
  }

  async count(build: () => Q): Promise<number> {
    const { count, error } = await build();
    if (error) throw error;
    return count ?? 0;
  }

  /** Reads every matching row, a page at a time, up to MAX_ROWS. */
  async rows<T>(build: () => Q): Promise<T[]> {
    const out: T[] = [];
    for (let offset = 0; offset < MAX_ROWS; offset += PAGE) {
      const { data, error } = await build().range(offset, offset + PAGE - 1);
      if (error) throw error;
      const page = (data ?? []) as T[];
      out.push(...page);
      if (page.length < PAGE) break;
    }
    return out;
  }
}

/* -------------------------------------------------------------------------- */
/* Small helpers                                                              */
/* -------------------------------------------------------------------------- */

const stat = (value: number | null, format: CardFormat = 'count', hint?: string): CardValue => ({
  kind: 'stat',
  value,
  format,
  hint,
});

const pct = (part: number, whole: number): number | null =>
  whole > 0 ? Math.round((part / whole) * 1000) / 10 : null;

const sumOf = <T>(rows: T[], pick: (row: T) => number | string | null | undefined) =>
  rows.reduce((total, row) => total + Number(pick(row) ?? 0), 0);

const avg = (values: number[]): number | null =>
  values.length > 0 ? Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 10) / 10 : null;

function hoursBetween(from: string | null | undefined, to: string | null | undefined): number | null {
  if (!from || !to) return null;
  const hours = (new Date(to).getTime() - new Date(from).getTime()) / 3_600_000;
  return hours >= 0 ? hours : null;
}

function topBars(counts: Map<string, number>, limit = 8): CardValue {
  return {
    kind: 'bars',
    format: 'count',
    rows: [...counts.entries()]
      .map(([label, value]) => ({ label, value }))
      .sort((a, b) => b.value - a.value)
      .slice(0, limit),
  };
}

function tally<T>(rows: T[], key: (row: T) => string, weight: (row: T) => number = () => 1) {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const k = key(row);
    counts.set(k, (counts.get(k) ?? 0) + weight(row));
  }
  return counts;
}

const PENDING_CONFIRMATION = [
  'pending_assignment', 'assigned', 'first_call', 'second_call', 'third_call',
  'whatsapp_confirmation', 'callback',
];
const IN_TRANSIT = ['handed_to_courier', 'in_transit', 'out_for_delivery'];
const FAILED = ['delivery_failed', 'second_attempt', 'third_attempt'];
const RTO = ['returned_to_warehouse', 'return_inspection', 'inventory_updated'];
const OPEN_TASK = ['pending', 'assigned', 'in_progress'];

/* -------------------------------------------------------------------------- */
/* The catalogue                                                              */
/* -------------------------------------------------------------------------- */

export type CardDef = {
  key: string;
  category: CardCategory;
  /** Any one of these permissions reveals the card. */
  permissions: string[];
  /** Only when this module is active. Omitted = any operational module. */
  module?: keyof ActiveModules;
  tone: Tone;
  /** Bars take two grid columns. */
  wide?: boolean;
  href?: string;
  /** The date this card is measured by under the `status` basis. */
  statusDate: DateTarget | null;
  load: (scope: Scope, ctx: CardContext) => Promise<CardValue>;
};

const ORDERS = ['orders.view'];
const SHIPPING = ['shipping.view'];
const RETURNS = ['returns.view'];
const COD = ['collections.view'];

export const CARDS: CardDef[] = [
  /* ---------------------------- Orders ---------------------------------- */
  {
    key: 'orders_total', category: 'orders', permissions: ORDERS, tone: 'brand', href: '/orders',
    statusDate: O('order_date'),
    load: async (s) => stat(await s.count(() => s.linked('orders', 'id', { head: true }))),
  },
  {
    key: 'orders_new', category: 'orders', permissions: ORDERS, tone: 'info', href: '/orders?f=stage:is:intake',
    statusDate: O('order_date'),
    load: async (s) => stat(await s.count(() =>
      s.linked('orders', 'id', { head: true }).in('status', ['new', 'imported', 'pending_review']))),
  },
  {
    key: 'orders_verification', category: 'orders', permissions: ORDERS, tone: 'info',
    statusDate: O('order_date'),
    load: async (s) => stat(await s.count(() =>
      s.linked('orders', 'id', { head: true }).in('status', ['duplicate_check', 'fraud_check', 'customer_history_review']))),
  },
  {
    key: 'orders_ready_warehouse', category: 'orders', permissions: ORDERS, tone: 'info',
    href: '/orders?f=status:is:ready_for_warehouse', statusDate: O('ready_at'),
    load: async (s) => stat(await s.count(() =>
      s.linked('orders', 'id', { head: true }).eq('status', 'ready_for_warehouse'))),
  },
  {
    key: 'orders_cancelled', category: 'orders', permissions: ORDERS, tone: 'danger',
    href: '/orders?f=status:is:cancelled', statusDate: O('cancelled_at'),
    load: async (s) => stat(await s.count(() =>
      s.linked('orders', 'id', { head: true }).eq('status', 'cancelled'))),
  },
  {
    key: 'orders_duplicates', category: 'orders', permissions: ORDERS, tone: 'warning', href: '/duplicates',
    statusDate: O('order_date'),
    load: async (s) => stat(await s.count(() =>
      s.linked('orders', 'id', { head: true }).eq('is_duplicate', true))),
  },
  {
    key: 'orders_high_risk', category: 'orders', permissions: ORDERS, tone: 'danger',
    statusDate: O('order_date'),
    load: async (s) => stat(await s.count(() =>
      s.linked('orders', 'id', { head: true }).gte('risk_score', 70))),
  },
  {
    key: 'orders_by_status', category: 'orders', permissions: ORDERS, tone: 'brand', wide: true,
    statusDate: O('order_date'),
    load: async (s, ctx) => {
      const rows = await s.rows<{ status: string }>(() => s.linked('orders', 'status'));
      return topBars(tally(rows, (r) => ctx.t.orderStatus[r.status as keyof Dictionary['orderStatus']] ?? r.status), 10);
    },
  },
  {
    key: 'orders_by_source', category: 'orders', permissions: ORDERS, tone: 'brand', wide: true,
    statusDate: O('order_date'),
    load: async (s, ctx) => {
      const rows = await s.rows<{ source: string }>(() => s.linked('orders', 'source'));
      return topBars(tally(rows, (r) => ctx.t.orderSource[r.source as keyof Dictionary['orderSource']] ?? r.source));
    },
  },
  {
    key: 'orders_by_store', category: 'orders', permissions: ORDERS, tone: 'brand', wide: true,
    statusDate: O('order_date'),
    load: async (s) => {
      const rows = await s.rows<{ stores: { name: string } | null }>(() => s.linked('orders', 'stores(name)'));
      return topBars(tally(rows, (r) => r.stores?.name ?? '—'));
    },
  },
  {
    key: 'orders_by_governorate', category: 'orders', permissions: ORDERS, tone: 'brand', wide: true,
    statusDate: O('order_date'),
    load: async (s) => {
      const rows = await s.rows<{ governorate: string | null }>(() => s.linked('orders', 'governorate'));
      return topBars(tally(rows, (r) => r.governorate ?? '—'));
    },
  },
  {
    key: 'orders_funnel', category: 'orders', permissions: ORDERS, tone: 'brand', wide: true,
    statusDate: O('order_date'),
    load: async (s, ctx) => {
      const canShip = ctx.can('shipping.view');
      const [received, confirmed, ready, shipped, delivered, returned] = await Promise.all([
        s.count(() => s.linked('orders', 'id', { head: true })),
        s.count(() => s.linked('orders', 'id', { head: true, date: O('confirmed_at') }).not('confirmed_at', 'is', null)),
        s.count(() => s.linked('orders', 'id', { head: true, date: O('ready_at') }).eq('status', 'ready_for_warehouse')),
        canShip ? s.count(() => s.linked('shipments', 'id', { head: true, date: S('handed_over_at') }).not('handed_over_at', 'is', null)) : 0,
        canShip ? s.count(() => s.linked('shipments', 'id', { head: true, date: S('delivered_at') }).eq('status', 'delivered')) : 0,
        canShip && ctx.can('returns.view')
          ? s.count(() => s.linked('returns', 'id', { head: true, date: SELF('requested_at') }))
          : 0,
      ]);
      const f = ctx.t.dashboard.funnel;
      return {
        kind: 'bars',
        format: 'count',
        rows: [
          { label: f.received, value: received },
          { label: f.confirmed, value: confirmed },
          { label: f.fulfilled, value: ready },
          { label: f.shipped, value: shipped },
          { label: f.delivered, value: delivered },
          { label: f.returned, value: returned },
        ],
      };
    },
  },

  /* ---------------------------- Confirmation ---------------------------- */
  {
    key: 'conf_pending', category: 'confirmation', permissions: ORDERS, tone: 'warning', href: '/confirmation',
    statusDate: O('order_date'),
    load: async (s) => stat(await s.count(() =>
      s.linked('orders', 'id', { head: true }).in('status', PENDING_CONFIRMATION))),
  },
  {
    key: 'conf_confirmed', category: 'confirmation', permissions: ORDERS, tone: 'success',
    href: '/orders?f=status:is:confirmed', statusDate: O('confirmed_at'),
    load: async (s) => stat(await s.count(() =>
      s.linked('orders', 'id', { head: true }).not('confirmed_at', 'is', null))),
  },
  {
    key: 'conf_unassigned', category: 'confirmation', permissions: ORDERS, tone: 'warning',
    statusDate: O('order_date'),
    load: async (s) => stat(await s.count(() =>
      s.linked('orders', 'id', { head: true }).is('assigned_to', null).eq('stage', 'confirmation'))),
  },
  {
    key: 'conf_callbacks_due', category: 'confirmation', permissions: ORDERS, tone: 'danger',
    statusDate: null,
    load: async (s) => stat(await s.count(() =>
      s.linked('orders', 'id', { head: true, date: 'none' })
        .eq('status', 'callback')
        .lte('next_callback_at', new Date().toISOString()))),
  },
  {
    key: 'conf_rate', category: 'confirmation', permissions: ORDERS, tone: 'success',
    statusDate: O('confirmed_at'),
    load: async (s) => {
      const [confirmed, cancelled] = await Promise.all([
        s.count(() => s.linked('orders', 'id', { head: true, date: O('confirmed_at') }).not('confirmed_at', 'is', null)),
        s.count(() => s.linked('orders', 'id', { head: true, date: O('cancelled_at') }).eq('status', 'cancelled')),
      ]);
      return stat(pct(confirmed, confirmed + cancelled), 'percent');
    },
  },
  {
    key: 'conf_cancel_rate', category: 'confirmation', permissions: ORDERS, tone: 'danger',
    statusDate: O('cancelled_at'),
    load: async (s) => {
      const [confirmed, cancelled] = await Promise.all([
        s.count(() => s.linked('orders', 'id', { head: true, date: O('confirmed_at') }).not('confirmed_at', 'is', null)),
        s.count(() => s.linked('orders', 'id', { head: true, date: O('cancelled_at') }).eq('status', 'cancelled')),
      ]);
      return stat(pct(cancelled, confirmed + cancelled), 'percent');
    },
  },
  {
    key: 'conf_avg_hours', category: 'confirmation', permissions: ORDERS, tone: 'info',
    statusDate: O('confirmed_at'),
    load: async (s) => {
      const rows = await s.rows<{ order_date: string; confirmed_at: string }>(() =>
        s.linked('orders', 'order_date, confirmed_at').not('confirmed_at', 'is', null));
      return stat(avg(rows.map((r) => hoursBetween(r.order_date, r.confirmed_at)).filter((h): h is number => h !== null)), 'hours');
    },
  },
  {
    key: 'conf_avg_calls', category: 'confirmation', permissions: ORDERS, tone: 'info',
    statusDate: O('confirmed_at'),
    load: async (s) => {
      const rows = await s.rows<{ call_attempts: number }>(() =>
        s.linked('orders', 'call_attempts').not('confirmed_at', 'is', null));
      return stat(avg(rows.map((r) => Number(r.call_attempts))), 'decimal');
    },
  },
  {
    key: 'conf_by_agent', category: 'confirmation', permissions: ORDERS, tone: 'brand', wide: true,
    statusDate: O('confirmed_at'),
    load: async (s) => {
      const rows = await s.rows<{ assignee: { full_name: string } | null }>(() =>
        s.linked('orders', 'assignee:app_users!orders_assigned_to_fkey(full_name)').not('confirmed_at', 'is', null));
      return topBars(tally(rows, (r) => r.assignee?.full_name ?? '—'));
    },
  },

  /* ---------------------------- Sales ----------------------------------- */
  {
    key: 'sales_total', category: 'sales', permissions: ORDERS, tone: 'success',
    statusDate: O('order_date'),
    load: async (s) => {
      const rows = await s.rows<{ total: number }>(() => s.linked('orders', 'total').neq('status', 'cancelled'));
      return stat(Math.round(sumOf(rows, (r) => r.total)), 'money');
    },
  },
  {
    key: 'sales_aov', category: 'sales', permissions: ORDERS, tone: 'info',
    statusDate: O('order_date'),
    load: async (s) => {
      const rows = await s.rows<{ total: number }>(() => s.linked('orders', 'total').neq('status', 'cancelled'));
      return stat(rows.length > 0 ? Math.round(sumOf(rows, (r) => r.total) / rows.length) : null, 'money');
    },
  },
  {
    key: 'sales_confirmed_value', category: 'sales', permissions: ORDERS, tone: 'success',
    statusDate: O('confirmed_at'),
    load: async (s) => {
      const rows = await s.rows<{ total: number }>(() =>
        s.linked('orders', 'total').not('confirmed_at', 'is', null).neq('status', 'cancelled'));
      return stat(Math.round(sumOf(rows, (r) => r.total)), 'money');
    },
  },
  {
    key: 'sales_cod_value', category: 'sales', permissions: ORDERS, tone: 'warning',
    statusDate: O('order_date'),
    load: async (s) => {
      const rows = await s.rows<{ cod_amount: number | null; total: number }>(() =>
        s.linked('orders', 'cod_amount, total').eq('payment_method', 'cod').neq('status', 'cancelled'));
      return stat(Math.round(sumOf(rows, (r) => r.cod_amount ?? r.total)), 'money');
    },
  },
  {
    key: 'sales_paid', category: 'sales', permissions: ORDERS, tone: 'success',
    statusDate: O('order_date'),
    load: async (s) => stat(await s.count(() =>
      s.linked('orders', 'id', { head: true }).eq('payment_status', 'paid'))),
  },
  {
    key: 'sales_discounts', category: 'sales', permissions: ORDERS, tone: 'neutral',
    statusDate: O('order_date'),
    load: async (s) => {
      const rows = await s.rows<{ discount_total: number }>(() =>
        s.linked('orders', 'discount_total').neq('status', 'cancelled'));
      return stat(Math.round(sumOf(rows, (r) => r.discount_total)), 'money');
    },
  },
  {
    key: 'sales_shipping_fees', category: 'sales', permissions: ORDERS, tone: 'neutral',
    statusDate: O('order_date'),
    load: async (s) => {
      const rows = await s.rows<{ shipping_fees: number }>(() =>
        s.linked('orders', 'shipping_fees').neq('status', 'cancelled'));
      return stat(Math.round(sumOf(rows, (r) => r.shipping_fees)), 'money');
    },
  },
  {
    key: 'sales_by_store', category: 'sales', permissions: ORDERS, tone: 'brand', wide: true,
    statusDate: O('order_date'),
    load: async (s) => {
      const rows = await s.rows<{ total: number; stores: { name: string } | null }>(() =>
        s.linked('orders', 'total, stores(name)').neq('status', 'cancelled'));
      const bars = topBars(tally(rows, (r) => r.stores?.name ?? '—', (r) => Number(r.total)));
      return bars.kind === 'bars'
        ? { ...bars, format: 'money', rows: bars.rows.map((r) => ({ ...r, value: Math.round(r.value) })) }
        : bars;
    },
  },
  {
    key: 'sales_by_payment', category: 'sales', permissions: ORDERS, tone: 'brand', wide: true,
    statusDate: O('order_date'),
    load: async (s, ctx) => {
      const rows = await s.rows<{ payment_method: string }>(() =>
        s.linked('orders', 'payment_method').neq('status', 'cancelled'));
      return topBars(tally(rows, (r) => ctx.t.paymentMethod[r.payment_method as keyof Dictionary['paymentMethod']] ?? r.payment_method));
    },
  },

  /* ---------------------------- Warehouse ------------------------------- */
  {
    key: 'wh_picking', category: 'warehouse', module: 'fulfillment', permissions: ['warehouse.tasks.view'],
    tone: 'info', href: '/warehouse-tasks', statusDate: null,
    load: async (s) => stat(await s.count(() =>
      s.plain('warehouse_tasks', 'id', { head: true }).eq('task_type', 'picking').in('status', OPEN_TASK))),
  },
  {
    key: 'wh_packing', category: 'warehouse', module: 'fulfillment', permissions: ['warehouse.tasks.view'],
    tone: 'info', href: '/warehouse-tasks', statusDate: null,
    load: async (s) => stat(await s.count(() =>
      s.plain('warehouse_tasks', 'id', { head: true }).eq('task_type', 'packing').in('status', OPEN_TASK))),
  },
  {
    key: 'wh_receiving', category: 'warehouse', module: 'fulfillment', permissions: ['warehouse.tasks.view'],
    tone: 'neutral', href: '/warehouse-tasks', statusDate: null,
    load: async (s) => stat(await s.count(() =>
      s.plain('warehouse_tasks', 'id', { head: true }).in('task_type', ['receiving', 'put_away']).in('status', OPEN_TASK))),
  },
  {
    key: 'wh_avg_processing', category: 'warehouse', module: 'fulfillment', permissions: SHIPPING,
    tone: 'info', statusDate: S('handed_over_at'),
    load: async (s) => {
      const rows = await s.rows<{ handed_over_at: string; orders: { confirmed_at: string | null } | null }>(() =>
        s.linked('shipments', 'handed_over_at, orders(confirmed_at)').not('handed_over_at', 'is', null));
      return stat(avg(rows.map((r) => hoursBetween(r.orders?.confirmed_at, r.handed_over_at)).filter((h): h is number => h !== null)), 'hours');
    },
  },
  {
    key: 'wh_low_stock', category: 'warehouse', permissions: ['inventory.view'], tone: 'warning',
    href: '/inventory?reorder=1', statusDate: null,
    load: async (s) => stat(await s.count(() =>
      s.plain('stock_on_hand', 'variant_id', { head: true }).eq('needs_reorder', true).gt('available', 0))),
  },
  {
    key: 'wh_out_of_stock', category: 'warehouse', permissions: ['inventory.view'], tone: 'danger',
    href: '/inventory', statusDate: null,
    load: async (s) => stat(await s.count(() =>
      s.plain('stock_on_hand', 'variant_id', { head: true }).lte('available', 0))),
  },
  {
    key: 'wh_units_available', category: 'warehouse', permissions: ['inventory.view'], tone: 'success',
    href: '/inventory', statusDate: null,
    load: async (s) => {
      const rows = await s.rows<{ available: number }>(() => s.plain('stock_on_hand', 'available'));
      return stat(Math.round(sumOf(rows, (r) => r.available)));
    },
  },

  /* ---------------------------- Shipping -------------------------------- */
  {
    key: 'ship_ready', category: 'shipping', permissions: SHIPPING, tone: 'info', href: '/shipments',
    statusDate: SELF('created_at'),
    load: async (s) => stat(await s.count(() =>
      s.linked('shipments', 'id', { head: true }).eq('status', 'ready_to_ship'))),
  },
  {
    key: 'ship_shipped', category: 'shipping', permissions: SHIPPING, tone: 'brand', href: '/shipments',
    statusDate: S('handed_over_at'),
    load: async (s) => stat(await s.count(() =>
      s.linked('shipments', 'id', { head: true }).not('handed_over_at', 'is', null))),
  },
  {
    key: 'ship_in_transit', category: 'shipping', permissions: SHIPPING, tone: 'info',
    statusDate: S('handed_over_at'),
    load: async (s) => stat(await s.count(() =>
      s.linked('shipments', 'id', { head: true }).in('status', IN_TRANSIT))),
  },
  {
    key: 'ship_delivered', category: 'shipping', permissions: SHIPPING, tone: 'success',
    statusDate: S('delivered_at'),
    load: async (s) => stat(await s.count(() =>
      s.linked('shipments', 'id', { head: true }).eq('status', 'delivered'))),
  },
  {
    key: 'ship_failed', category: 'shipping', permissions: SHIPPING, tone: 'warning',
    statusDate: S('last_update_at'),
    load: async (s) => stat(await s.count(() =>
      s.linked('shipments', 'id', { head: true }).in('status', FAILED))),
  },
  {
    key: 'ship_rto', category: 'shipping', permissions: SHIPPING, tone: 'danger',
    statusDate: S('returned_at'),
    load: async (s) => stat(await s.count(() =>
      s.linked('shipments', 'id', { head: true }).in('status', RTO))),
  },
  {
    key: 'ship_lost', category: 'shipping', permissions: SHIPPING, tone: 'danger',
    statusDate: S('last_update_at'),
    load: async (s) => stat(await s.count(() =>
      s.linked('shipments', 'id', { head: true }).eq('status', 'lost'))),
  },
  {
    key: 'ship_delayed', category: 'shipping', permissions: SHIPPING, tone: 'danger',
    href: '/shipments?delayed=1', statusDate: null,
    load: async (s) => stat(await s.count(() => s.plain('delayed_shipments', 'shipment_id', { head: true }))),
  },
  {
    key: 'ship_delivery_rate', category: 'shipping', permissions: SHIPPING, tone: 'success',
    statusDate: S('handed_over_at'),
    load: async (s) => {
      // Of what was handed over in the range, how much has been delivered.
      const rows = await s.rows<{ status: string }>(() =>
        s.linked('shipments', 'status').not('handed_over_at', 'is', null));
      return stat(pct(rows.filter((r) => r.status === 'delivered').length, rows.length), 'percent');
    },
  },
  {
    key: 'ship_avg_delivery_days', category: 'shipping', permissions: SHIPPING, tone: 'info',
    statusDate: S('delivered_at'),
    load: async (s) => {
      const rows = await s.rows<{ handed_over_at: string | null; delivered_at: string | null }>(() =>
        s.linked('shipments', 'handed_over_at, delivered_at').not('delivered_at', 'is', null));
      const hours = rows.map((r) => hoursBetween(r.handed_over_at, r.delivered_at)).filter((h): h is number => h !== null);
      const mean = avg(hours);
      return stat(mean !== null ? Math.round((mean / 24) * 10) / 10 : null, 'days');
    },
  },
  {
    key: 'ship_fees', category: 'shipping', permissions: SHIPPING, tone: 'neutral',
    statusDate: S('handed_over_at'),
    load: async (s) => {
      const rows = await s.rows<{ shipping_fee: number }>(() =>
        s.linked('shipments', 'shipping_fee').not('handed_over_at', 'is', null));
      return stat(Math.round(sumOf(rows, (r) => r.shipping_fee)), 'money');
    },
  },
  {
    key: 'ship_by_courier', category: 'shipping', permissions: SHIPPING, tone: 'brand', wide: true,
    statusDate: S('handed_over_at'),
    load: async (s) => {
      const rows = await s.rows<{ couriers: { name: string } | null }>(() =>
        s.linked('shipments', 'couriers(name)').not('handed_over_at', 'is', null));
      return topBars(tally(rows, (r) => r.couriers?.name ?? '—'));
    },
  },
  {
    key: 'ship_by_status', category: 'shipping', permissions: SHIPPING, tone: 'brand', wide: true,
    statusDate: SELF('created_at'),
    load: async (s, ctx) => {
      const rows = await s.rows<{ status: string }>(() => s.linked('shipments', 'status'));
      return topBars(tally(rows, (r) => ctx.t.shipmentStatus[r.status as keyof Dictionary['shipmentStatus']] ?? r.status), 10);
    },
  },

  /* ---------------------------- Returns --------------------------------- */
  {
    key: 'ret_total', category: 'returns', permissions: RETURNS, tone: 'danger', href: '/returns',
    statusDate: SELF('requested_at'),
    load: async (s) => stat(await s.count(() => s.linked('returns', 'id', { head: true }))),
  },
  {
    key: 'ret_rto', category: 'returns', permissions: RETURNS, tone: 'danger',
    statusDate: SELF('requested_at'),
    load: async (s) => stat(await s.count(() => s.linked('returns', 'id', { head: true }).eq('is_rto', true))),
  },
  {
    key: 'ret_customer', category: 'returns', permissions: RETURNS, tone: 'warning',
    statusDate: SELF('requested_at'),
    load: async (s) => stat(await s.count(() => s.linked('returns', 'id', { head: true }).eq('is_rto', false))),
  },
  {
    key: 'ret_pending_inspection', category: 'returns', permissions: RETURNS, tone: 'warning',
    statusDate: SELF('received_at'),
    load: async (s) => stat(await s.count(() =>
      s.linked('returns', 'id', { head: true }).in('status', ['returned_to_warehouse', 'quality_inspection', 'inventory_decision']))),
  },
  {
    key: 'ret_closed', category: 'returns', permissions: RETURNS, tone: 'success',
    statusDate: SELF('closed_at'),
    load: async (s) => stat(await s.count(() => s.linked('returns', 'id', { head: true }).eq('status', 'closed'))),
  },
  {
    key: 'ret_rate', category: 'returns', permissions: [...RETURNS, ...SHIPPING], tone: 'danger',
    statusDate: SELF('requested_at'),
    load: async (s) => {
      const [returns, shipped] = await Promise.all([
        s.count(() => s.linked('returns', 'id', { head: true })),
        s.count(() => s.linked('shipments', 'id', { head: true, date: S('handed_over_at') }).not('handed_over_at', 'is', null)),
      ]);
      return stat(pct(returns, shipped), 'percent');
    },
  },
  {
    key: 'ret_refunds', category: 'returns', permissions: RETURNS, tone: 'neutral',
    statusDate: SELF('requested_at'),
    load: async (s) => {
      const rows = await s.rows<{ refund_amount: number | null }>(() =>
        s.linked('returns', 'refund_amount').not('refund_amount', 'is', null));
      return stat(Math.round(sumOf(rows, (r) => r.refund_amount)), 'money');
    },
  },
  {
    key: 'ret_by_reason', category: 'returns', permissions: RETURNS, tone: 'brand', wide: true,
    statusDate: SELF('requested_at'),
    load: async (s, ctx) => {
      const rows = await s.rows<{ return_reasons: { name_en: string; name_ar: string } | null }>(() =>
        s.linked('returns', 'return_reasons(name_en, name_ar)'));
      return topBars(tally(rows, (r) =>
        r.return_reasons ? (ctx.locale === 'ar' ? r.return_reasons.name_ar : r.return_reasons.name_en) : '—'));
    },
  },

  /* ---------------------------- COD ------------------------------------- */
  {
    key: 'cod_expected', category: 'cod', permissions: COD, tone: 'info', href: '/collections',
    statusDate: SELF('created_at'),
    load: async (s) => {
      const rows = await s.rows<{ expected_amount: number }>(() => s.linked('cod_collections', 'expected_amount'));
      return stat(Math.round(sumOf(rows, (r) => r.expected_amount)), 'money');
    },
  },
  {
    key: 'cod_collected', category: 'cod', permissions: COD, tone: 'success', href: '/collections',
    statusDate: SELF('collected_at'),
    load: async (s) => {
      const rows = await s.rows<{ collected_amount: number | null }>(() =>
        s.linked('cod_collections', 'collected_amount').not('collected_amount', 'is', null));
      return stat(Math.round(sumOf(rows, (r) => r.collected_amount)), 'money');
    },
  },
  {
    key: 'cod_pending', category: 'cod', permissions: COD, tone: 'warning', href: '/collections',
    statusDate: SELF('created_at'),
    load: async (s) => {
      const rows = await s.rows<{ expected_amount: number }>(() =>
        s.linked('cod_collections', 'expected_amount').in('status', ['pending', 'collected', 'in_transfer']));
      return stat(Math.round(sumOf(rows, (r) => r.expected_amount)), 'money', String(rows.length));
    },
  },
  {
    key: 'cod_settled', category: 'cod', permissions: COD, tone: 'success',
    statusDate: SELF('transferred_at'),
    load: async (s) => {
      const rows = await s.rows<{ net_amount: number }>(() =>
        s.linked('cod_collections', 'net_amount').eq('status', 'settled'));
      return stat(Math.round(sumOf(rows, (r) => r.net_amount)), 'money');
    },
  },
  {
    key: 'cod_overdue', category: 'cod', permissions: COD, tone: 'danger',
    statusDate: null,
    load: async (s) => stat(await s.count(() =>
      s.linked('cod_collections', 'id', { head: true, date: 'none' })
        .in('status', ['pending', 'collected', 'in_transfer'])
        .lt('due_at', new Date().toISOString()))),
  },
  {
    key: 'cod_variances', category: 'cod', permissions: COD, tone: 'danger',
    statusDate: SELF('created_at'),
    load: async (s) => stat(await s.count(() =>
      s.linked('cod_collections', 'id', { head: true }).in('status', ['short', 'over', 'missing']))),
  },
  {
    key: 'cod_courier_fees', category: 'cod', permissions: COD, tone: 'neutral',
    statusDate: SELF('created_at'),
    load: async (s) => {
      const rows = await s.rows<{ courier_fee: number }>(() => s.linked('cod_collections', 'courier_fee'));
      return stat(Math.round(sumOf(rows, (r) => r.courier_fee)), 'money');
    },
  },

  /* ---------------------------- Customers ------------------------------- */
  {
    key: 'cust_new', category: 'customers', permissions: ['orders.customer.view'], tone: 'brand',
    href: '/customers', statusDate: SELF('created_at'),
    load: async (s) => stat(await s.count(() => s.plain('customers', 'id', { head: true }))),
  },
  {
    key: 'cust_unique_buyers', category: 'customers', permissions: ORDERS, tone: 'info',
    statusDate: O('order_date'),
    load: async (s) => {
      const rows = await s.rows<{ customer_phone: string }>(() => s.linked('orders', 'customer_phone'));
      return stat(new Set(rows.map((r) => r.customer_phone)).size);
    },
  },
  {
    key: 'cust_repeat_buyers', category: 'customers', permissions: ORDERS, tone: 'success',
    statusDate: O('order_date'),
    load: async (s) => {
      const rows = await s.rows<{ customer_phone: string }>(() => s.linked('orders', 'customer_phone'));
      const counts = tally(rows, (r) => r.customer_phone);
      return stat([...counts.values()].filter((n) => n > 1).length);
    },
  },
  {
    key: 'cust_blacklisted', category: 'customers', permissions: ['orders.customer.view'], tone: 'danger',
    href: '/blacklist', statusDate: null,
    load: async (s) => stat(await s.count(() =>
      s.plain('customers', 'id', { head: true }).eq('is_blacklisted', true))),
  },
  {
    key: 'cust_top', category: 'customers', permissions: ORDERS, tone: 'brand', wide: true,
    statusDate: O('order_date'),
    load: async (s) => {
      const rows = await s.rows<{ customer_name: string }>(() =>
        s.linked('orders', 'customer_name').neq('status', 'cancelled'));
      return topBars(tally(rows, (r) => r.customer_name));
    },
  },

  /* ---------------------------- Products -------------------------------- */
  {
    key: 'prod_units_sold', category: 'products', permissions: ORDERS, tone: 'success',
    statusDate: O('order_date'),
    load: async (s) => {
      const rows = await s.rows<{ quantity: number }>(() => s.linked('order_items', 'quantity'));
      return stat(Math.round(sumOf(rows, (r) => r.quantity)));
    },
  },
  {
    key: 'prod_top', category: 'products', permissions: ['products.view'], tone: 'brand', wide: true,
    statusDate: O('order_date'),
    load: async (s) => {
      const rows = await s.rows<{ sku: string | null; name: string; quantity: number }>(() =>
        s.linked('order_items', 'sku, name, quantity'));
      return topBars(tally(rows, (r) => r.sku ?? r.name, (r) => Number(r.quantity)));
    },
  },
  {
    key: 'prod_unmapped', category: 'products', permissions: ['products.view'], tone: 'warning',
    href: '/products/unmapped', statusDate: null,
    load: async (s) => stat(await s.count(() => s.plain('unmapped_products', '*', { head: true }))),
  },

  /* ---------------------------- Tickets --------------------------------- */
  {
    key: 'tix_open', category: 'tickets', permissions: ['tickets.view'], tone: 'warning',
    statusDate: SELF('opened_at'),
    load: async (s) => stat(await s.count(() =>
      s.linked('tickets', 'id', { head: true }).in('status', ['open', 'in_progress']))),
  },
  {
    key: 'tix_breached', category: 'tickets', permissions: ['tickets.view'], tone: 'danger',
    statusDate: SELF('opened_at'),
    load: async (s) => stat(await s.count(() =>
      s.linked('tickets', 'id', { head: true }).eq('sla_breached', true))),
  },
  {
    key: 'tix_resolved', category: 'tickets', permissions: ['tickets.view'], tone: 'success',
    statusDate: SELF('resolved_at'),
    load: async (s) => stat(await s.count(() =>
      s.linked('tickets', 'id', { head: true }).in('status', ['resolved', 'closed']))),
  },
  {
    key: 'tix_by_type', category: 'tickets', permissions: ['tickets.view'], tone: 'brand', wide: true,
    statusDate: SELF('opened_at'),
    load: async (s, ctx) => {
      const rows = await s.rows<{ ticket_types: { name_en: string; name_ar: string } | null }>(() =>
        s.linked('tickets', 'ticket_types(name_en, name_ar)'));
      return topBars(tally(rows, (r) =>
        r.ticket_types ? (ctx.locale === 'ar' ? r.ticket_types.name_ar : r.ticket_types.name_en) : '—'));
    },
  },

  /* ---------------------------- Alerts ---------------------------------- */
  {
    key: 'alert_approvals', category: 'alerts', permissions: ['approvals.view'], tone: 'warning',
    href: '/approvals', statusDate: null,
    load: async (s) => stat(await s.count(() =>
      s.plain('approval_requests', 'id', { head: true }).eq('status', 'pending'))),
  },
  {
    key: 'alert_sync_errors', category: 'alerts', permissions: ['stores.sync.view'], tone: 'danger',
    href: '/sync-log', statusDate: SELF('started_at'),
    load: async (s) => stat(await s.count(() =>
      s.plain('sync_log', 'id', { head: true }).eq('status', 'failed'))),
  },
  {
    key: 'alert_stores_connected', category: 'alerts', permissions: ['stores.view'], tone: 'success',
    href: '/stores', statusDate: null,
    load: async (s) => {
      const rows = await s.rows<{ status: string; last_sync_status: string | null }>(() =>
        s.plain('stores', 'status, last_sync_status').is('archived_at', null));
      const errors = rows.filter((r) => r.status === 'connection_error' || r.last_sync_status === 'failed').length;
      return stat(rows.filter((r) => r.status === 'active').length, 'count', errors > 0 ? String(errors) : undefined);
    },
  },
];

const CARD_BY_KEY = new Map(CARDS.map((card) => [card.key, card]));

/** What a new user sees before they customise anything. */
export const DEFAULT_LAYOUT = [
  'orders_total',
  'conf_pending',
  'conf_confirmed',
  'orders_cancelled',
  'ship_shipped',
  'ship_delivered',
  'ret_total',
  'ship_delayed',
  'sales_total',
  'sales_aov',
  'cod_pending',
  'wh_low_stock',
  'orders_funnel',
  'orders_by_store',
];

/* -------------------------------------------------------------------------- */
/* Public API                                                                 */
/* -------------------------------------------------------------------------- */

/** Cards this viewer may add for this company: permission and module gates. */
export function allowedCards(session: Session, modules: ActiveModules): CardDef[] {
  return CARDS.filter(
    (card) =>
      card.permissions.some((code) => can(session, code)) &&
      (!card.module || modules[card.module]),
  );
}

/**
 * Intersects a stored layout with what is allowed. `null` (never customised)
 * means the default; an empty saved list means the person removed everything.
 */
export function effectiveLayout(stored: string[] | null, allowed: CardDef[]): CardDef[] {
  const allowedKeys = new Map(allowed.map((card) => [card.key, card]));
  const keys = stored ?? DEFAULT_LAYOUT;
  const seen = new Set<string>();
  const out: CardDef[] = [];
  for (const key of keys) {
    const card = allowedKeys.get(key);
    if (card && !seen.has(key)) {
      seen.add(key);
      out.push(card);
    }
  }
  return out;
}

export function isCardKey(key: string): boolean {
  return CARD_BY_KEY.has(key);
}

export type LoadedCard = {
  key: string;
  category: CardCategory;
  tone: Tone;
  wide: boolean;
  href?: string;
  value: CardValue | null;
  /** Set when the query failed — the card shows a dash rather than sinking the page. */
  failed: boolean;
};

export async function buildCardContext(
  session: Session,
  companyId: string,
  filters: DashboardFilters,
  t: Dictionary,
  locale: 'en' | 'ar',
): Promise<CardContext> {
  const supabase = await createServerSupabase();

  // orders.governorate is free text; match any spelling of the chosen one.
  let governorateValues: string[] | null = null;
  if (filters.dims.governorate) {
    const { data } = await supabase
      .from('governorates')
      .select('code, name_en, name_ar')
      .eq('code', filters.dims.governorate)
      .limit(1);
    const row = data?.[0];
    governorateValues = row ? [row.code, row.name_en, row.name_ar] : [filters.dims.governorate];
  }

  return {
    supabase,
    companyId,
    filters,
    range: resolveRange(filters),
    governorateValues,
    t,
    locale,
    can: (code) => can(session, code),
  };
}

export async function loadCards(ctx: CardContext, cards: CardDef[]): Promise<LoadedCard[]> {
  return Promise.all(
    cards.map(async (card) => {
      try {
        const value = await card.load(new Scope(ctx, card.statusDate), ctx);
        return { key: card.key, category: card.category, tone: card.tone, wide: Boolean(card.wide), href: card.href, value, failed: false };
      } catch (error) {
        console.error(`[dashboard] card ${card.key} failed`, error);
        return { key: card.key, category: card.category, tone: card.tone, wide: Boolean(card.wide), href: card.href, value: null, failed: true };
      }
    }),
  );
}

/* -------------------------------------------------------------------------- */
/* Calendar                                                                   */
/* -------------------------------------------------------------------------- */

export type CalendarDay = { day: string; orders: number; sales: number };

/**
 * Orders per day for one month, under the current filters. Dated by the chosen
 * basis; `status` falls back to the order date, since a calendar needs one date
 * per order.
 */
export async function loadCalendar(
  ctx: CardContext,
  year: number,
  month: number,
): Promise<CalendarDay[]> {
  const from = new Date(year, month, 1);
  const to = new Date(year, month + 1, 1);
  const monthCtx: CardContext = {
    ...ctx,
    range: { from: from.toISOString(), to: to.toISOString() },
  };

  const basis = ctx.filters.basis;
  const target =
    basis === 'confirmed' ? O('confirmed_at')
    : basis === 'shipped' ? S('handed_over_at')
    : basis === 'delivered' ? S('delivered_at')
    : O('order_date');

  const scope = new Scope({ ...monthCtx, filters: { ...ctx.filters, basis: 'status' } }, target);

  type Row = { total: number; status: string; shipments?: Record<string, string | null>[] } & Record<string, unknown>;

  // When the date lives on the shipment, the scope adds that embed itself
  // (dates included), so only the order's own columns are asked for here.
  const rows = await scope.rows<Row>(() =>
    scope.linked('orders', target.on === 'shipment' ? 'total, status' : `total, status, ${target.column}`),
  );

  const byDay = new Map<string, CalendarDay>();
  for (const row of rows) {
    const raw =
      target.on === 'shipment'
        ? row.shipments?.map((s) => s[target.column]).find(Boolean)
        : (row[target.column] as string | null);
    if (!raw) continue;
    const date = new Date(raw);
    const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    const entry = byDay.get(key) ?? { day: key, orders: 0, sales: 0 };
    entry.orders += 1;
    if (row.status !== 'cancelled') entry.sales += Number(row.total);
    byDay.set(key, entry);
  }

  return [...byDay.values()];
}

export { loadActiveModules };
