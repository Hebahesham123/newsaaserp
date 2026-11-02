'use server';

import { z } from 'zod';
import { revalidatePath } from 'next/cache';
import { requirePermission } from '@/lib/auth/session';
import { createServerSupabase } from '@/lib/supabase/server';
import { describeDbError, fieldErrorsFrom, type ActionState } from '@/lib/forms';
import { searchTerm } from '@/lib/filters';
import {
  createOrderWithItems,
  spreadOrderDiscount,
  upsertCustomer,
  type NewOrderItem,
} from '@/lib/orders/entry';
import {
  firstImage,
  normalizePhone,
  ORDER_SOURCES,
  PAYMENT_METHODS,
  PAYMENT_STATUSES,
  type CommissionRule,
} from '@/lib/orders/entry-shared';

/**
 * §4.4 manual order creation — the sectioned New Order screen.
 *
 * The tenant comes from the merchant, never from the payload (§2.13), and the
 * commission is never accepted from the client: the 0027 trigger computes it.
 */

export type VariantHit = {
  variant_id: string;
  product_id: string;
  sku: string;
  barcode: string | null;
  name_en: string;
  name_ar: string;
  variant_name: string | null;
  image: string | null;
  price: number;
  /** Available at the chosen warehouse; null when no warehouse is chosen. */
  stock: number | null;
  rules: CommissionRule[];
};

const RULE_COLUMNS =
  'id, product_id, variant_id, bundle_quantity, model, selling_price, commission_value, system_price, min_selling_price, max_selling_price';

export async function searchProducts(input: {
  companyId: string;
  merchantId: string | null;
  warehouseId: string | null;
  query: string;
}): Promise<VariantHit[]> {
  await requirePermission('orders.create');
  const term = searchTerm(input.query);
  if (!term || !input.companyId) return [];

  const supabase = await createServerSupabase();
  const like = `%${term}%`;

  // Two lookups because PostgREST cannot OR across a joined table: variants by
  // their own SKU/barcode/name, and variants of products matching by name.
  let productQuery = supabase
    .from('products')
    .select('id')
    .eq('company_id', input.companyId)
    .is('archived_at', null)
    .or(`name_en.ilike.${like},name_ar.ilike.${like},sku.ilike.${like},barcode.ilike.${like}`)
    .limit(20);
  if (input.merchantId) productQuery = productQuery.eq('merchant_id', input.merchantId);
  const { data: products } = await productQuery;

  const productIds = (products ?? []).map((row) => row.id);

  let variantQuery = supabase
    .from('product_variants')
    .select('id, product_id, sku, barcode, name, price, image_url, products!inner(name_en, name_ar, images, base_price, merchant_id)')
    .eq('company_id', input.companyId)
    .eq('is_active', true)
    .is('archived_at', null)
    .limit(20);
  if (input.merchantId) variantQuery = variantQuery.eq('merchant_id', input.merchantId);

  const filters = [`sku.ilike.${like}`, `barcode.ilike.${like}`, `name.ilike.${like}`];
  if (productIds.length > 0) filters.push(`product_id.in.(${productIds.join(',')})`);
  variantQuery = variantQuery.or(filters.join(','));

  const { data: variants } = await variantQuery;
  const rows = (variants ?? []) as unknown as {
    id: string;
    product_id: string;
    sku: string;
    barcode: string | null;
    name: string | null;
    price: number | null;
    image_url: string | null;
    products: { name_en: string; name_ar: string; images: unknown; base_price: number | null };
  }[];

  if (rows.length === 0) return [];

  const variantIds = rows.map((row) => row.id);
  const touchedProducts = [...new Set(rows.map((row) => row.product_id))];

  const [{ data: stock }, { data: rules }] = await Promise.all([
    input.warehouseId
      ? supabase
          .from('inventory_levels')
          .select('variant_id, available')
          .eq('warehouse_id', input.warehouseId)
          .in('variant_id', variantIds)
      : Promise.resolve({ data: [] as { variant_id: string; available: number }[] }),
    supabase
      .from('product_commissions')
      .select(RULE_COLUMNS)
      .eq('is_active', true)
      .in('product_id', touchedProducts),
  ]);

  const stockByVariant = new Map<string, number>();
  for (const level of stock ?? []) {
    stockByVariant.set(level.variant_id, (stockByVariant.get(level.variant_id) ?? 0) + Number(level.available));
  }

  return rows.map((row) => ({
    variant_id: row.id,
    product_id: row.product_id,
    sku: row.sku,
    barcode: row.barcode,
    name_en: row.products.name_en,
    name_ar: row.products.name_ar,
    variant_name: row.name,
    image: row.image_url ?? firstImage(row.products.images),
    price: Number(row.price ?? row.products.base_price ?? 0),
    stock: input.warehouseId ? (stockByVariant.get(row.id) ?? 0) : null,
    rules: ((rules ?? []) as CommissionRule[]).filter((rule) => rule.product_id === row.product_id),
  }));
}

export type CustomerHit = {
  id: string;
  name: string;
  phone: string;
  alt_phone: string | null;
  email: string | null;
  governorate: string | null;
  city: string | null;
  address: string | null;
  orders_count: number;
};

export async function findCustomer(input: { companyId: string; phone: string }): Promise<CustomerHit | null> {
  await requirePermission('orders.create');
  const phone = normalizePhone(input.phone ?? '');
  if (!input.companyId || phone.length < 6) return null;

  const supabase = await createServerSupabase();
  const { data } = await supabase
    .from('customers')
    .select('id, name, phone, alt_phone, email, governorate, city, address, orders_count')
    .eq('company_id', input.companyId)
    .or(`phone.eq.${phone},alt_phone.eq.${phone}`)
    .limit(1)
    .maybeSingle();

  return data ?? null;
}

const lineSchema = z.object({
  product_id: z.string().uuid(),
  variant_id: z.string().uuid(),
  sku: z.string().max(64).nullable(),
  name: z.string().min(1).max(300),
  variant_name: z.string().max(200).nullable(),
  quantity: z.number().positive('Quantity must be greater than zero'),
  unit_price: z.number().min(0, 'Enter a non-negative price'),
  discount: z.number().min(0),
});

const newOrderSchema = z.object({
  merchant_id: z.string().uuid('Select a merchant'),
  store_id: z.string().uuid('Select a store'),
  warehouse_id: z.string().uuid('Select a warehouse'),
  source: z.enum(ORDER_SOURCES),
  external_order_number: z.string().trim().max(80).optional(),
  assigned_to: z.string().optional(),

  customer_name: z.string().trim().min(2, 'Required').max(200),
  customer_phone: z.string().trim().min(6, 'A valid mobile number is required').max(40),
  customer_alt_phone: z.string().trim().max(40).optional(),
  customer_email: z.string().trim().email('Not a valid email').optional().or(z.literal('')),
  governorate: z.string().trim().min(1, 'Select a governorate').max(120),
  city: z.string().trim().min(1, 'Select an area').max(120),
  address: z.string().trim().min(3, 'Required').max(600),
  address_notes: z.string().trim().max(400).optional(),

  affiliate_id: z.string().optional(),

  payment_method: z.enum(PAYMENT_METHODS),
  payment_status: z.enum(PAYMENT_STATUSES),
  shipping_fees: z.number().min(0, 'Cannot be negative'),
  order_discount: z.number().min(0, 'Cannot be negative'),
  notes: z.string().trim().max(2000).optional(),

  items: z.array(lineSchema).min(1, 'Add at least one product'),
});

export type NewOrderInput = z.input<typeof newOrderSchema>;
export type NewOrderResult = ActionState & { orderId?: string };

export async function submitNewOrder(input: NewOrderInput): Promise<NewOrderResult> {
  const session = await requirePermission('orders.create');

  const parsed = newOrderSchema.safeParse(input);
  if (!parsed.success) return { fieldErrors: fieldErrorsFrom(parsed.error), error: 'Some fields need attention.' };
  const data = parsed.data;

  const supabase = await createServerSupabase();

  const { data: merchant } = await supabase
    .from('merchants')
    .select('id, company_id')
    .eq('id', data.merchant_id)
    .maybeSingle();
  if (!merchant) return { fieldErrors: { merchant_id: 'Merchant not found.' } };

  const { data: store } = await supabase
    .from('stores')
    .select('id, merchant_id')
    .eq('id', data.store_id)
    .maybeSingle();
  if (!store || store.merchant_id !== merchant.id) {
    return { fieldErrors: { store_id: 'This store does not belong to the selected merchant.' } };
  }

  const { data: company } = await supabase
    .from('companies')
    .select('base_currency')
    .eq('id', merchant.company_id)
    .maybeSingle();

  const phone = normalizePhone(data.customer_phone);
  const altPhone = data.customer_alt_phone ? normalizePhone(data.customer_alt_phone) : null;
  const email = data.customer_email ? data.customer_email : null;

  const customerId = await upsertCustomer(
    supabase,
    merchant.company_id,
    merchant.id,
    {
      name: data.customer_name,
      phone,
      alt_phone: altPhone,
      email,
      governorate: data.governorate,
      city: data.city,
      address: data.address,
    },
    session.profile.id,
  );

  const items: NewOrderItem[] = spreadOrderDiscount(
    data.items.map((line) => ({
      product_id: line.product_id,
      variant_id: line.variant_id,
      sku: line.sku,
      name: line.name,
      variant_name: line.variant_name,
      quantity: line.quantity,
      unit_price: line.unit_price,
      discount: Math.min(line.discount, line.quantity * line.unit_price),
    })),
    data.order_discount,
  );

  const assignedTo = data.assigned_to ? data.assigned_to : null;

  const result = await createOrderWithItems(
    supabase,
    {
      company_id: merchant.company_id,
      merchant_id: merchant.id,
      store_id: store.id,
      warehouse_id: data.warehouse_id,
      customer_id: customerId,
      source: data.source,
      external_order_number: data.external_order_number || null,
      status: assignedTo ? 'assigned' : 'pending_review',
      customer_name: data.customer_name,
      customer_phone: phone,
      customer_alt_phone: altPhone,
      customer_email: email,
      governorate: data.governorate,
      city: data.city,
      address: data.address,
      address_notes: data.address_notes || null,
      payment_method: data.payment_method,
      payment_status: data.payment_status,
      currency: company?.base_currency ?? 'EGP',
      shipping_fees: data.shipping_fees,
      notes: data.notes || null,
      internal_notes: null,
      affiliate_id: data.affiliate_id ? data.affiliate_id : null,
      assigned_to: assignedTo,
    },
    items,
    session.profile.id,
  );

  if ('error' in result) return describeDbError(result.error);

  revalidatePath('/orders');
  revalidatePath('/');
  return { ok: true, message: 'Order created', orderId: result.id };
}
