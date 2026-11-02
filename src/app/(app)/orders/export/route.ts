import { NextResponse, type NextRequest } from 'next/server';
import { requirePermission } from '@/lib/auth/session';
import { getDictionary, getLocale } from '@/i18n/server';
import { createServerSupabase } from '@/lib/supabase/server';
import type { Dictionary } from '@/i18n/dictionaries/en';
import {
  allowedOrderColumns,
  visibleOrderColumns,
  selectForColumns,
  type OrderColumn,
} from '@/lib/orders/columns';
import { filterEmbeds } from '@/lib/orders/filters';
import { listInputFromSearch, narrowOrders, readListState, PAGE_SIZE } from '@/lib/orders/list-state';

/**
 * §12 Export Orders.
 *
 * The brief's requirement is that an export can never contain something the
 * person could not have seen on screen. That is met by construction: the
 * requested columns are intersected with `allowedOrderColumns`, the same list
 * Customize Columns offers, and the filters come from the same parser the
 * table uses — which has already dropped any clause the role forbids. There
 * is no second definition of "what you may export" to drift out of step.
 *
 * Three scopes, from the wizard:
 *   scope=current   the page on screen (filters, sort, page)
 *   scope=all       everything matching the filters, across all pages
 *   scope=selected  the ticked ids, still narrowed by company and RLS
 *
 * Formats: xlsx (exceljs) or csv. Every export is written to the activity log.
 */

/** Generous enough for a month of orders, bounded enough not to exhaust memory. */
const MAX_ROWS = 10_000;

export async function GET(request: NextRequest) {
  const session = await requirePermission('orders.export');
  const t = await getDictionary();
  const locale = await getLocale();
  const supabase = await createServerSupabase();

  const params = request.nextUrl.searchParams;
  const scope = params.get('scope') ?? 'all';
  const format = params.get('format') === 'xlsx' ? 'xlsx' : 'csv';
  const withHeaders = params.get('headers') !== '0';

  /* --- columns: requested ∩ permitted, else what is on screen ------------- */

  const allowed = allowedOrderColumns(session);
  const requested = (params.get('cols') ?? '').split(',').filter(Boolean);

  let columns: OrderColumn[];
  if (requested.length > 0) {
    columns = requested
      .map((key) => allowed.find((column) => column.key === key))
      .filter((column): column is OrderColumn => column !== undefined);
  } else {
    const { data: preference } = await supabase
      .from('user_table_preferences')
      .select('columns')
      .eq('user_id', session.profile.id)
      .eq('screen', 'orders')
      .maybeSingle();
    columns = visibleOrderColumns(session, preference?.columns as string[] | undefined);
  }

  if (columns.length === 0) {
    return NextResponse.json({ error: 'No exportable columns were requested.' }, { status: 400 });
  }

  /* --- rows ---------------------------------------------------------------- */

  const state = readListState(listInputFromSearch(params), session);
  const select = [selectForColumns(columns), ...filterEmbeds(state.effective)].join(', ');

  let query = supabase.from('orders').select(select);

  const ids = (params.get('ids') ?? '').split(',').filter(Boolean);

  if (scope === 'selected') {
    if (ids.length === 0) {
      return NextResponse.json({ error: 'No orders were selected.' }, { status: 400 });
    }
    query = query.in('id', ids.slice(0, MAX_ROWS)).order('order_date', { ascending: false });
    if (session.profile.company_id) query = query.eq('company_id', session.profile.company_id);
  } else {
    query = narrowOrders(query, state, session.profile.company_id);
    if (scope === 'current') {
      const page = Math.max(Number(params.get('page') ?? 1) || 1, 1);
      const offset = (page - 1) * PAGE_SIZE;
      query = query.range(offset, offset + PAGE_SIZE - 1);
    } else {
      query = query.limit(MAX_ROWS);
    }
  }

  const { data, error } = await query;

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }

  const rows = (data ?? []) as unknown as Record<string, unknown>[];

  const header = columns.map((column) => column.label(t));
  const body = rows.map((order) => columns.map((column) => cellValue(column, order, t, locale)));

  // §12 an export is a sensitive read: who, when, how many, which columns.
  await supabase.rpc('log_order_bulk_action', {
    p_action: 'export',
    p_order_ids: rows.map((row) => String(row.id)).slice(0, 1000),
    p_summary: `Exported ${rows.length} order(s) as ${format.toUpperCase()}`,
    p_detail: { scope, format, rows: rows.length, columns: columns.map((column) => column.key) } as never,
  });

  const stamp = new Date().toISOString().slice(0, 10);

  if (format === 'xlsx') {
    const ExcelJS = (await import('exceljs')).default;
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'Green ERP';
    workbook.created = new Date();

    const sheet = workbook.addWorksheet(t.orders.title, {
      views: [{ state: 'frozen', ySplit: withHeaders ? 1 : 0, rightToLeft: locale === 'ar' }],
    });

    if (withHeaders) {
      const headerRow = sheet.addRow(header);
      headerRow.font = { bold: true };
      headerRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8F5EE' } };
    }
    for (const line of body) sheet.addRow(line);

    // Width from the longest value, within sane bounds.
    columns.forEach((_, index) => {
      const longest = Math.max(
        withHeaders ? header[index].length : 0,
        ...body.slice(0, 500).map((line) => String(line[index] ?? '').length),
      );
      sheet.getColumn(index + 1).width = Math.min(Math.max(longest + 2, 10), 50);
    });

    const buffer = await workbook.xlsx.writeBuffer();

    return new NextResponse(new Uint8Array(buffer as ArrayBuffer), {
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="orders-${stamp}.xlsx"`,
        'Cache-Control': 'no-store',
      },
    });
  }

  const lines = withHeaders ? [header, ...body] : body;
  const csv = lines.map((line) => line.map((value) => escapeCsv(String(value ?? ''))).join(',')).join('\r\n');

  return new NextResponse(
    // Excel reads a UTF-8 CSV as the system codepage unless the file opens with
    // a BOM, which turns every Arabic customer name into mojibake.
    '﻿' + csv,
    {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="orders-${stamp}.csv"`,
        'Cache-Control': 'no-store',
      },
    },
  );
}

/** A field that opens with =, +, - or @ is executed by Excel on open. */
function escapeCsv(value: string): string {
  const safe = /^[=+\-@]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

/**
 * One cell, as text or a number. Enum values are translated, because an
 * export is read by people, not parsed back in — the import has its own template.
 */
function cellValue(
  column: OrderColumn,
  order: Record<string, unknown>,
  t: Dictionary,
  locale: string,
): string | number {
  const text = (value: unknown) => (value === null || value === undefined ? '' : String(value));
  const num = (value: unknown) => (value === null || value === undefined || value === '' ? '' : Number(value));
  const embedded = <T,>(key: string): T | null => (order[key] as T) ?? null;
  const shipment = (order.shipments as { status: string; awb: string | null; couriers: { name: string } | null }[] | null)?.[0];
  const label = <K extends string>(map: Record<K, string>, value: unknown) =>
    value ? (map[value as K] ?? String(value)) : '';

  switch (column.key) {
    case 'order_number':
      return text(order.order_number);
    case 'order_date':
      return order.order_date ? new Date(String(order.order_date)).toISOString().replace('T', ' ').slice(0, 16) : '';
    case 'customer':
      return text(order.customer_name);
    case 'phone':
      return text(order.customer_phone);
    case 'company': {
      const company = embedded<{ name_en: string; name_ar: string }>('companies');
      return company ? (locale === 'ar' ? company.name_ar : company.name_en) : '';
    }
    case 'merchant':
      return embedded<{ name: string }>('merchants')?.name ?? '';
    case 'store':
      return embedded<{ name: string }>('stores')?.name ?? '';
    case 'source':
      return label(t.orderSource, order.source);
    case 'channel_order_number':
      return text(order.external_order_number);
    case 'governorate':
      return text(order.governorate);
    case 'city':
      return text(order.city);
    case 'items': {
      const items = order.order_items as { count: number }[] | null;
      return items?.[0]?.count ?? 0;
    }
    case 'total':
      return num(order.total);
    case 'payment_method':
      return label(t.paymentMethod, order.payment_method);
    case 'payment_status':
      return label(t.paymentStatus, order.payment_status);
    case 'status':
      return label(t.orderStatus, order.status);
    case 'stage':
      return label(t.orderStage, order.stage);
    case 'fulfillment':
      return shipment ? t.ordersList.fulfillment.fulfilled : t.ordersList.fulfillment.unfulfilled;
    case 'delivery_status':
      return shipment ? label(t.shipmentStatus, shipment.status) : '';
    case 'shipping_company':
      return shipment?.couriers?.name ?? '';
    case 'tracking_number':
      return shipment?.awb ?? '';
    case 'warehouse':
      return embedded<{ name: string }>('warehouses')?.name ?? '';
    case 'assigned_to':
      return embedded<{ full_name: string }>('app_users')?.full_name ?? '';
    case 'affiliate':
      return embedded<{ name: string }>('affiliates')?.name ?? '';
    case 'calls':
      return num(order.call_attempts);
    case 'risk_score':
      return num(order.risk_score);
    case 'last_action':
      return order.updated_at ? new Date(String(order.updated_at)).toISOString().replace('T', ' ').slice(0, 16) : '';
    case 'tags':
      return ((order.tags ?? []) as string[]).join(' | ');
  }
}
