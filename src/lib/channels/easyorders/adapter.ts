import 'server-only';

import type {
  ChannelAdapter,
  ChannelContext,
  ChannelCredentials,
  ChannelInventoryLevel,
  ChannelOrder,
  ChannelProduct,
  ConnectionCheck,
  FetchOrdersOptions,
  Page,
  WebhookVerification,
} from '../types';
import type { SyncEntity } from '@/lib/supabase/database.types';
import { safeCompare } from '../crypto';
import {
  EASYORDERS_TOPIC_ORDER_CREATED,
  EASYORDERS_TOPIC_STATUS_UPDATE,
  mapEasyOrdersOrder,
  mapEasyOrdersProduct,
  type EasyOrdersOrder,
  type EasyOrdersProduct,
  type EasyOrdersStatus,
} from './mapping';

/**
 * EasyOrders public API adapter (https://public-api-docs.easy-orders.net).
 *
 *  - Base URL:  https://api.easy-orders.net/api/v1/external-apps
 *  - Auth:      `Api-Key: <key>` header. Keys are created in the EasyOrders
 *               dashboard → Public API, and carry scoped permissions
 *               (orders:read, orders:update, products:read …).
 *  - Webhooks:  POSTed JSON with a plain `secret` header equal to the secret
 *               EasyOrders generated when the webhook was created.
 *  - Limit:     40 requests / minute, 429 when exceeded.
 *  - Querying:  nestjsx/crud syntax — `filter=field||op||value`, `sort=f,DESC`,
 *               `page`, `limit`, `join`.
 *
 * The credential lives in `store_credentials.api_key_enc`; the webhook secret
 * in `webhook_secret_enc`. Both are encrypted at rest.
 */
const BASE_URL = 'https://api.easy-orders.net/api/v1/external-apps';

/** Order numbers fetched per sync run: under the 40 req/min limit with headroom. */
const ORDERS_PER_RUN = 35;
/** Consecutive missing numbers that mean "no newer orders". */
const MAX_CONSECUTIVE_MISSES = 5;

/** Local status → EasyOrders status, used to keep the storefront in step (§2.4.4). */
export const LOCAL_TO_EASYORDERS_STATUS: Partial<Record<string, EasyOrdersStatus>> = {
  confirmed: 'confirmed',
  ready_for_warehouse: 'processing',
  cancelled: 'canceled',
};

export class EasyOrdersChannelAdapter implements ChannelAdapter {
  readonly id = 'easyorders' as const;

  readonly supports: ReadonlySet<SyncEntity> = new Set<SyncEntity>([
    'orders',
    'customers',
    'products',
    'variants',
    'prices',
    'cancellations',
    'payment_status',
    'fulfillment_status',
    'addresses',
  ]);

  private async request<T>(
    ctx: ChannelContext,
    path: string,
    init: { method?: string; body?: unknown; query?: URLSearchParams } = {},
    attempt = 0,
  ): Promise<T> {
    const apiKey = ctx.credentials.apiKey ?? ctx.credentials.accessToken;
    if (!apiKey) {
      throw new Error(`Store ${ctx.storeId} has no EasyOrders API key. Open the store and connect it first.`);
    }

    const url = `${BASE_URL}${path}${init.query && [...init.query].length ? `?${init.query}` : ''}`;
    const response = await fetch(url, {
      method: init.method ?? 'GET',
      headers: {
        'Api-Key': apiKey,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      cache: 'no-store',
    });

    // 40 req/min: the window resets each minute, so wait it out rather than
    // hammering. Server errors get a short exponential backoff.
    if (response.status === 429 || response.status >= 500) {
      if (attempt >= 3) {
        throw new Error(`EasyOrders request failed after ${attempt + 1} attempts (HTTP ${response.status}).`);
      }
      const retryAfter = Number(response.headers.get('retry-after'));
      const waitMs =
        response.status === 429 ? (Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 60) * 1000 : 2 ** attempt * 1000;
      await sleep(waitMs);
      return this.request<T>(ctx, path, init, attempt + 1);
    }

    if (response.status === 401 || response.status === 403) {
      throw new Error(
        'EasyOrders rejected the API key (HTTP ' +
          response.status +
          '). Check the key and that it has the orders:read / orders:update permissions.',
      );
    }

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`EasyOrders ${init.method ?? 'GET'} ${path} failed (HTTP ${response.status}): ${text.slice(0, 300)}`);
    }

    if (response.status === 204) return undefined as T;
    const text = await response.text();
    return (text ? JSON.parse(text) : undefined) as T;
  }

  async checkConnection(ctx: ChannelContext): Promise<ConnectionCheck> {
    // EasyOrders has no "list orders" endpoint. Order #1 is a cheap probe: a
    // 404 still proves the key was accepted (a bad key answers 401/403).
    try {
      await this.request<unknown>(ctx, '/orders/short/1');
      return { ok: true, shopName: 'EasyOrders', message: 'API key accepted.' };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Connection failed.';
      if (message.includes('HTTP 404')) return { ok: true, shopName: 'EasyOrders', message: 'API key accepted.' };
      return { ok: false, message };
    }
  }

  /**
   * EasyOrders' public API cannot list orders — only fetch one by UUID or by
   * its numeric order number (`short_id`). History is therefore imported by
   * walking order numbers upward from the highest one already stored for this
   * store. Each run fetches at most ORDERS_PER_RUN numbers so it stays under
   * the 40 requests/minute limit and inside a serverless time budget; the next
   * run (Sync now or the scheduled job) resumes where this one stopped.
   * New orders arrive by webhook regardless.
   */
  async fetchOrders(ctx: ChannelContext, options: FetchOrdersOptions): Promise<Page<ChannelOrder>> {
    const start = options.cursor ? Number.parseInt(options.cursor, 10) : (await this.highestImportedNumber(ctx)) + 1;
    const items: ChannelOrder[] = [];
    let misses = 0;
    let n = Number.isFinite(start) && start > 0 ? start : 1;

    for (let i = 0; i < ORDERS_PER_RUN; i += 1, n += 1) {
      const order = await this.fetchOrderByNumber(ctx, n);
      if (order) {
        items.push(order);
        misses = 0;
      } else {
        // Deleted orders leave gaps; several misses in a row means we are past
        // the newest order.
        misses += 1;
        if (misses >= MAX_CONSECUTIVE_MISSES) break;
      }
    }

    return { items, nextCursor: null };
  }

  /** GET /orders/short/:n — null when that number does not exist. */
  async fetchOrderByNumber(ctx: ChannelContext, shortId: number): Promise<ChannelOrder | null> {
    try {
      const order = await this.request<EasyOrdersOrder>(ctx, `/orders/short/${shortId}`);
      return order && order.id ? mapEasyOrdersOrder(order) : null;
    } catch (error) {
      if (error instanceof Error && /HTTP (404|400)/.test(error.message)) return null;
      throw error;
    }
  }

  private async highestImportedNumber(ctx: ChannelContext): Promise<number> {
    const { createAdminSupabase } = await import('@/lib/supabase/server');
    const { data } = await createAdminSupabase()
      .from('orders')
      .select('external_order_number')
      .eq('store_id', ctx.storeId)
      .not('external_order_number', 'is', null)
      .order('order_date', { ascending: false })
      .limit(500);
    let max = 0;
    for (const row of data ?? []) {
      const value = Number.parseInt(String(row.external_order_number ?? ''), 10);
      if (Number.isFinite(value) && value > max) max = value;
    }
    return max;
  }

  async fetchOrder(ctx: ChannelContext, externalId: string): Promise<ChannelOrder | null> {
    try {
      const order = await this.request<EasyOrdersOrder>(ctx, `/orders/${encodeURIComponent(externalId)}`);
      return order ? mapEasyOrdersOrder(order) : null;
    } catch (error) {
      if (error instanceof Error && error.message.includes('HTTP 404')) return null;
      throw error;
    }
  }

  async fetchProducts(ctx: ChannelContext, options: FetchOrdersOptions): Promise<Page<ChannelProduct>> {
    const limit = Math.min(options.limit ?? 50, 100);
    const page = options.cursor ? Number.parseInt(options.cursor, 10) || 1 : 1;
    const query = new URLSearchParams({ limit: String(limit), page: String(page), join: 'variations' });
    if (options.updatedSince) query.append('filter', `updated_at||gte||${options.updatedSince}`);

    const body = await this.request<unknown>(ctx, '/products', { query });
    const { rows, pageCount } = unwrapList<EasyOrdersProduct>(body);
    const hasMore = pageCount != null ? page < pageCount : rows.length === limit;
    return { items: rows.map(mapEasyOrdersProduct), nextCursor: hasMore ? String(page + 1) : null };
  }

  async fetchInventoryLevels(): Promise<Page<ChannelInventoryLevel>> {
    // Stock is carried on variants; there is no separate inventory endpoint.
    return { items: [], nextCursor: null };
  }

  async pushInventoryLevel(): Promise<void> {
    throw new Error('EasyOrders does not expose an inventory update endpoint in its public API.');
  }

  async pushFulfillment(
    ctx: ChannelContext,
    externalOrderId: string,
    trackingNumber: string,
    courierName: string,
  ): Promise<void> {
    await this.pushOrderStatus(ctx, externalOrderId, 'in_delivery');
    await this.addNote(ctx, externalOrderId, `Shipped with ${courierName} — tracking ${trackingNumber}`, 'public');
  }

  /** PATCH /orders/:id/status — requires orders:update. */
  async pushOrderStatus(ctx: ChannelContext, externalOrderId: string, status: EasyOrdersStatus): Promise<void> {
    await this.request<unknown>(ctx, `/orders/${encodeURIComponent(externalOrderId)}/status`, {
      method: 'PATCH',
      body: { status },
    });
  }

  async pushLocalStatus(ctx: ChannelContext, externalOrderId: string, localStatus: string): Promise<void> {
    const target = LOCAL_TO_EASYORDERS_STATUS[localStatus];
    if (target) await this.pushOrderStatus(ctx, externalOrderId, target);
  }

  /** POST /order-notes — requires orders:update. `private` notes stay internal. */
  async addNote(
    ctx: ChannelContext,
    externalOrderId: string,
    note: string,
    type: 'public' | 'private' = 'private',
  ): Promise<void> {
    const storeId = ctx.credentials.shopDomain; // EasyOrders store UUID, captured from the first order
    await this.request<unknown>(ctx, '/order-notes', {
      method: 'POST',
      body: { order_id: externalOrderId, note, type, ...(storeId ? { store_id: storeId } : {}) },
    });
  }

  /**
   * EasyOrders signs nothing; it sends the generated secret verbatim in a
   * `secret` header. Compared in constant time. With no secret stored the
   * webhook is refused — an open endpoint would let anyone inject orders.
   */
  verifyWebhook(rawBody: string, headers: Headers, credentials: ChannelCredentials): WebhookVerification {
    const expected = credentials.webhookSecret;
    if (!expected) return { valid: false, reason: 'No webhook secret is stored for this store.' };

    const provided = headers.get('secret') ?? headers.get('x-webhook-secret') ?? '';
    if (!provided || !safeCompare(provided.trim(), expected.trim())) {
      return { valid: false, reason: 'Webhook secret does not match.' };
    }

    let payload: unknown;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return { valid: false, reason: 'Body is not valid JSON.' };
    }

    const record = (payload ?? {}) as Record<string, unknown>;
    const topic =
      record.event_type === 'order-status-update'
        ? EASYORDERS_TOPIC_STATUS_UPDATE
        : EASYORDERS_TOPIC_ORDER_CREATED;

    return { valid: true, topic, payload };
  }

  parseOrderWebhook(payload: unknown): ChannelOrder | null {
    const record = payload as Partial<EasyOrdersOrder> | null;
    if (!record || typeof record !== 'object' || !record.id || !Array.isArray(record.cart_items)) return null;
    return mapEasyOrdersOrder(record as EasyOrdersOrder);
  }

  /** The status-change webhook carries only an id; the caller re-fetches the order. */
  orderIdFromWebhook(payload: unknown): string | null {
    const record = payload as { order_id?: unknown; id?: unknown } | null;
    if (!record) return null;
    if (typeof record.order_id === 'string') return record.order_id;
    if (typeof record.id === 'string') return record.id;
    return null;
  }
}

/** Lists come back either as a bare array or as `{ data, page, pageCount }`. */
function unwrapList<T>(body: unknown): { rows: T[]; pageCount: number | null } {
  if (Array.isArray(body)) return { rows: body as T[], pageCount: null };
  if (body && typeof body === 'object') {
    const record = body as { data?: unknown; pageCount?: unknown; page_count?: unknown; items?: unknown };
    const rows = Array.isArray(record.data) ? record.data : Array.isArray(record.items) ? record.items : [];
    const pageCount = Number(record.pageCount ?? record.page_count);
    return { rows: rows as T[], pageCount: Number.isFinite(pageCount) ? pageCount : null };
  }
  return { rows: [], pageCount: null };
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
