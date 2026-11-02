import 'server-only';

import { createServerSupabase } from '@/lib/supabase/server';
type Json = string | number | boolean | null | { [k: string]: Json } | Json[];

/**
 * Shared by the New Order screen and the import wizard: both create an order
 * together with its lines, and both must leave the same kind of order behind.
 */

type Supabase = Awaited<ReturnType<typeof createServerSupabase>>;

export type NewOrder = {
  company_id: string;
  merchant_id: string;
  store_id: string | null;
  warehouse_id: string | null;
  customer_id: string | null;
  source: string;
  external_order_number: string | null;
  status: 'pending_review' | 'imported' | 'assigned';
  customer_name: string;
  customer_phone: string;
  customer_alt_phone: string | null;
  customer_email: string | null;
  governorate: string | null;
  city: string | null;
  address: string | null;
  address_notes: string | null;
  payment_method: string;
  payment_status: string;
  currency: string;
  shipping_fees: number;
  notes: string | null;
  internal_notes: string | null;
  affiliate_id: string | null;
  assigned_to: string | null;
};

export type NewOrderItem = {
  product_id: string | null;
  variant_id: string | null;
  sku: string | null;
  name: string;
  variant_name: string | null;
  quantity: number;
  unit_price: number;
  discount: number;
};

/**
 * §4.8 the customer is keyed on (company, phone). An existing customer is
 * reused, a new one created. Only blanks are filled on an existing record, so
 * a correction made on the customer is not undone by a stale order.
 */
export async function upsertCustomer(
  supabase: Supabase,
  companyId: string,
  merchantId: string,
  details: {
    name: string;
    phone: string;
    alt_phone?: string | null;
    email?: string | null;
    governorate?: string | null;
    city?: string | null;
    address?: string | null;
  },
  actorId: string,
): Promise<string | null> {
  const { data: existing } = await supabase
    .from('customers')
    .select('id, alt_phone, email, governorate, city, address')
    .eq('company_id', companyId)
    .eq('phone', details.phone)
    .maybeSingle();

  if (existing) {
    const fill: Record<string, string> = {};
    if (!existing.alt_phone && details.alt_phone) fill.alt_phone = details.alt_phone;
    if (!existing.email && details.email) fill.email = details.email;
    if (!existing.governorate && details.governorate) fill.governorate = details.governorate;
    if (!existing.city && details.city) fill.city = details.city;
    if (!existing.address && details.address) fill.address = details.address;
    await supabase.from('customers').update({ ...fill, updated_by: actorId }).eq('id', existing.id);
    return existing.id;
  }

  const { data: created } = await supabase
    .from('customers')
    .insert({
      company_id: companyId,
      merchant_id: merchantId,
      name: details.name,
      phone: details.phone,
      alt_phone: details.alt_phone ?? null,
      email: details.email ?? null,
      governorate: details.governorate ?? null,
      city: details.city ?? null,
      address: details.address ?? null,
      created_by: actorId,
    })
    .select('id')
    .single();

  return created?.id ?? null;
}

/**
 * An order-level discount has no column of its own: `discount_total` is
 * re-summed from the lines by the totals trigger. So it is spread across the
 * lines in proportion to their value, with the rounding remainder on the last
 * line, and the order's total comes out exactly as entered.
 */
export function spreadOrderDiscount(items: NewOrderItem[], orderDiscount: number): NewOrderItem[] {
  if (!(orderDiscount > 0)) return items;

  const net = items.map((item) => Math.max(item.quantity * item.unit_price - item.discount, 0));
  const base = net.reduce((sum, value) => sum + value, 0);
  if (base <= 0) return items;

  const capped = Math.min(orderDiscount, base);
  let remaining = Math.round(capped * 100);

  return items.map((item, index) => {
    const share =
      index === items.length - 1
        ? remaining
        : Math.min(Math.round((net[index] / base) * capped * 100), remaining);
    remaining -= share;
    return { ...item, discount: Math.round(item.discount * 100 + share) / 100 };
  });
}

export type CreateResult = { id: string } | { error: { code?: string; message: string } };

/**
 * Creates the order and its lines in one transaction (0031). If that migration
 * has not been applied yet, falls back to two inserts so the screen still
 * works -- at the cost of atomicity, which is exactly what 0031 restores.
 */
export async function createOrderWithItems(
  supabase: Supabase,
  order: NewOrder,
  items: NewOrderItem[],
  actorId: string,
): Promise<CreateResult> {
  const { data, error } = await supabase.rpc('create_order_with_items', {
    p_order: order as unknown as Json,
    p_items: items as unknown as Json,
  });

  if (!error && data) return { id: data };

  const missing =
    error && (error.code === 'PGRST202' || error.code === '42883' || /could not find the function/i.test(error.message));
  if (error && !missing) return { error };

  const assigned = order.assigned_to != null;
  const { data: created, error: orderError } = await supabase
    .from('orders')
    .insert({
      ...order,
      order_date: new Date().toISOString(),
      assigned_at: assigned ? new Date().toISOString() : null,
      assigned_by: assigned ? actorId : null,
      assignment_method: assigned ? 'manual' : null,
      created_by: actorId,
    } as never)
    .select('id')
    .single();

  if (orderError || !created) return { error: orderError ?? { message: 'Order was not created.' } };

  const { error: itemsError } = await supabase.from('order_items').insert(
    items.map((item, position) => ({
      ...item,
      order_id: created.id,
      company_id: order.company_id,
      position,
    })) as never,
  );

  if (itemsError) {
    return {
      error: {
        code: itemsError.code,
        message: `The order was created but its products were refused: ${itemsError.message}`,
      },
    };
  }

  return { id: created.id };
}
