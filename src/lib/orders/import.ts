import 'server-only';

import { createServerSupabase } from '@/lib/supabase/server';
type Json = string | number | boolean | null | { [k: string]: Json } | Json[];
import type { SheetData } from '@/lib/spreadsheet';
import { ORDER_IMPORT_COLUMNS, matchHeaders, type OrderImportKey } from './import-columns';
import { createOrderWithItems, upsertCustomer } from './entry';
import {
  normalizePhone,
  ORDER_SOURCES,
  PAYMENT_METHODS,
  previewCommission,
  type CommissionRule,
} from './entry-shared';

/**
 * Bulk Order Import — validation and creation.
 *
 * An import is not a transaction (see 0029). Each row is validated and stored
 * on its own so the person fixing the file sees exactly which line failed. An
 * order, though, is atomic: if any line of an order reference is invalid the
 * whole order is skipped, because creating it without that product would be a
 * different order from the one in the file.
 */

type Supabase = Awaited<ReturnType<typeof createServerSupabase>>;

export type RowError = { field: string; code: 'missing' | 'invalid'; message: string };

/** What a valid row resolved to, stored on the row so import needs no re-lookup. */
export type ResolvedRow = {
  merchant_id: string;
  store_id: string;
  warehouse_id: string | null;
  source: string;
  external_order_number: string | null;
  customer_name: string;
  phone: string;
  alt_phone: string | null;
  email: string | null;
  governorate: string;
  city: string;
  address: string;
  landmark: string | null;
  product_id: string;
  variant_id: string;
  sku: string;
  name: string;
  variant_name: string | null;
  quantity: number;
  unit_price: number;
  discount: number;
  shipping_fees: number | null;
  payment_method: string;
  affiliate_id: string | null;
  notes: string | null;
};

export type StoredRaw = {
  values: Partial<Record<OrderImportKey, string>>;
  resolved?: ResolvedRow;
};

const HEADER: Record<string, string> = Object.fromEntries(
  ORDER_IMPORT_COLUMNS.map((column) => [column.key, column.header]),
);

const chunk = <T,>(items: T[], size: number) =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, i * size + size));

const lower = (value: string) => value.trim().toLowerCase();

/* -------------------------------------------------------------------------- */
/* Validation                                                                 */
/* -------------------------------------------------------------------------- */

export async function validateAndStore(
  supabase: Supabase,
  input: { companyId: string; fileName: string; fileSize: number; sheet: SheetData; actorId: string },
): Promise<{ importId: string } | { error: string }> {
  const keys = matchHeaders(input.sheet.headers, ORDER_IMPORT_COLUMNS);
  const missingHeaders = ORDER_IMPORT_COLUMNS.filter((column) => column.required && !keys.includes(column.key));
  if (missingHeaders.length > 0) {
    return {
      error: `The file is missing required columns: ${missingHeaders.map((c) => c.header).join(', ')}. Download the template and keep its column names.`,
    };
  }

  const records = input.sheet.rows.map((cells) => {
    const values: Partial<Record<OrderImportKey, string>> = {};
    keys.forEach((key, index) => {
      if (key) values[key as OrderImportKey] = (cells[index] ?? '').trim();
    });
    return values;
  });

  if (records.length === 0) return { error: 'The file has a header row but no order lines.' };

  // ---- Reference data, loaded once per file ---------------------------------
  const skus = [...new Set(records.map((r) => r.sku ?? '').filter(Boolean))];

  const [storesRes, warehousesRes, govRes, citiesRes, affiliatesRes] = await Promise.all([
    supabase.from('stores').select('id, code, merchant_id, default_warehouse_id').eq('company_id', input.companyId).is('archived_at', null),
    supabase.from('warehouses').select('id, code, dedicated_merchant_id').eq('company_id', input.companyId).is('archived_at', null),
    supabase.from('governorates').select('id, code, name_en, name_ar, company_id').eq('is_active', true),
    supabase.from('cities').select('id, governorate_id, code, name_en, name_ar').eq('is_active', true),
    supabase.from('affiliates').select('id, code, referral_code, merchant_id, status').eq('company_id', input.companyId).is('archived_at', null),
  ]);

  const stores = new Map((storesRes.data ?? []).map((row) => [lower(row.code), row]));
  const warehouses = new Map((warehousesRes.data ?? []).map((row) => [lower(row.code), row]));
  const governorates = (govRes.data ?? []).filter((row) => row.company_id == null || row.company_id === input.companyId);
  const cities = citiesRes.data ?? [];
  const affiliates = affiliatesRes.data ?? [];

  type VariantInfo = {
    id: string; product_id: string; sku: string; name: string | null; price: number | null;
    merchant_id: string; product_name: string; base_price: number | null; is_default: boolean;
  };
  const variantsBySku = new Map<string, VariantInfo>();

  for (const part of chunk(skus, 200)) {
    const [{ data: byVariant }, { data: byProduct }] = await Promise.all([
      supabase
        .from('product_variants')
        .select('id, product_id, sku, name, price, merchant_id, is_default, products!inner(name_en, base_price)')
        .eq('company_id', input.companyId)
        .eq('is_active', true)
        .is('archived_at', null)
        .in('sku', part),
      supabase
        .from('products')
        .select('id, sku, name_en, base_price, merchant_id, product_variants(id, sku, name, price, is_default, is_active)')
        .eq('company_id', input.companyId)
        .is('archived_at', null)
        .in('sku', part),
    ]);

    for (const v of (byVariant ?? []) as unknown as {
      id: string; product_id: string; sku: string; name: string | null; price: number | null;
      merchant_id: string; is_default: boolean; products: { name_en: string; base_price: number | null };
    }[]) {
      variantsBySku.set(lower(v.sku), {
        id: v.id, product_id: v.product_id, sku: v.sku, name: v.name, price: v.price,
        merchant_id: v.merchant_id, product_name: v.products.name_en, base_price: v.products.base_price, is_default: v.is_default,
      });
    }

    // A product SKU resolves to its default variant, unless a variant already
    // claimed that SKU above.
    for (const p of (byProduct ?? []) as unknown as {
      id: string; sku: string; name_en: string; base_price: number | null; merchant_id: string;
      product_variants: { id: string; sku: string; name: string | null; price: number | null; is_default: boolean; is_active: boolean }[];
    }[]) {
      if (variantsBySku.has(lower(p.sku))) continue;
      const active = p.product_variants.filter((v) => v.is_active);
      const variant = active.find((v) => v.is_default) ?? active[0];
      if (!variant) continue;
      variantsBySku.set(lower(p.sku), {
        id: variant.id, product_id: p.id, sku: variant.sku, name: variant.name, price: variant.price,
        merchant_id: p.merchant_id, product_name: p.name_en, base_price: p.base_price, is_default: variant.is_default,
      });
    }
  }

  const productIds = [...new Set([...variantsBySku.values()].map((v) => v.product_id))];
  const rules: CommissionRule[] = [];
  for (const part of chunk(productIds, 200)) {
    const { data } = await supabase
      .from('product_commissions')
      .select('id, product_id, variant_id, bundle_quantity, model, selling_price, commission_value, system_price, min_selling_price, max_selling_price')
      .eq('is_active', true)
      .in('product_id', part);
    rules.push(...((data ?? []) as CommissionRule[]));
  }

  // ---- Row by row -----------------------------------------------------------
  const firstOfReference = new Map<string, { row: number; store: string; phone: string }>();

  const validated = records.map((values, index) => {
    const rowNumber = index + 2; // the header is row 1
    const errors: RowError[] = [];
    const missing = (key: OrderImportKey) =>
      errors.push({ field: key, code: 'missing', message: `${HEADER[key]} is required` });
    const invalid = (key: OrderImportKey, message: string) => errors.push({ field: key, code: 'invalid', message });

    for (const column of ORDER_IMPORT_COLUMNS) {
      if (column.required && !(values[column.key] ?? '')) missing(column.key);
    }

    const reference = values.order_reference || `ROW-${rowNumber}`;

    const store = values.store_code ? stores.get(lower(values.store_code)) : undefined;
    if (values.store_code && !store) invalid('store_code', `Store code '${values.store_code}' not found`);

    let warehouseId: string | null = store?.default_warehouse_id ?? null;
    if (values.warehouse_code) {
      const warehouse = warehouses.get(lower(values.warehouse_code));
      if (!warehouse) invalid('warehouse_code', `Warehouse code '${values.warehouse_code}' not found`);
      else if (store && warehouse.dedicated_merchant_id && warehouse.dedicated_merchant_id !== store.merchant_id) {
        invalid('warehouse_code', `Warehouse '${values.warehouse_code}' is dedicated to another merchant`);
      } else warehouseId = warehouse.id;
    }

    const source = values.channel ? lower(values.channel).replace(/\s+/g, '_') : 'excel_import';
    if (!(ORDER_SOURCES as readonly string[]).includes(source)) invalid('channel', `Channel '${values.channel}' is not recognised`);

    const phone = values.mobile ? normalizePhone(values.mobile) : '';
    if (values.mobile && !/^0?1[0125]\d{8}$|^\d{6,15}$/.test(phone)) invalid('mobile', `Mobile '${values.mobile}' is not a valid number`);
    const altPhone = values.alt_mobile ? normalizePhone(values.alt_mobile) : null;

    if (values.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.email)) invalid('email', `Email '${values.email}' is not valid`);

    let governorateName = '';
    let cityName = '';
    if (values.governorate) {
      const g = lower(values.governorate);
      const gov = governorates.find((row) => [row.code, row.name_en, row.name_ar].some((n) => lower(n) === g));
      if (!gov) invalid('governorate', `Governorate '${values.governorate}' not found`);
      else {
        governorateName = gov.name_en;
        const areas = cities.filter((row) => row.governorate_id === gov.id);
        if (values.area) {
          const a = lower(values.area);
          const area = areas.find((row) => [row.code, row.name_en, row.name_ar].some((n) => lower(n) === a));
          if (area) cityName = area.name_en;
          else if (areas.length > 0) invalid('area', `Area '${values.area}' not found in ${gov.name_en}`);
          else cityName = values.area;
        }
      }
    }

    const variant = values.sku ? variantsBySku.get(lower(values.sku)) : undefined;
    if (values.sku && !variant) invalid('sku', `SKU '${values.sku}' not found`);
    if (variant && store && variant.merchant_id !== store.merchant_id) {
      invalid('sku', `SKU '${values.sku}' belongs to a different merchant than store '${values.store_code}'`);
    }

    const quantity = Number(values.quantity);
    if (values.quantity && (!Number.isInteger(quantity) || quantity <= 0)) {
      invalid('quantity', `Quantity '${values.quantity}' must be a whole number above zero`);
    }

    let unitPrice = variant ? Number(variant.price ?? variant.base_price ?? 0) : 0;
    if (values.selling_price) {
      const price = Number(values.selling_price.replace(/,/g, ''));
      if (!Number.isFinite(price) || price < 0) invalid('selling_price', `Price '${values.selling_price}' is not a valid amount`);
      else unitPrice = price;
    }

    const discount = values.line_discount ? Number(values.line_discount.replace(/,/g, '')) : 0;
    if (!Number.isFinite(discount) || discount < 0) invalid('line_discount', `Discount '${values.line_discount}' is not a valid amount`);

    const shipping = values.shipping_fees ? Number(values.shipping_fees.replace(/,/g, '')) : null;
    if (shipping != null && (!Number.isFinite(shipping) || shipping < 0)) {
      invalid('shipping_fees', `Shipping fees '${values.shipping_fees}' is not a valid amount`);
    }

    const paymentMethod = values.payment_method ? lower(values.payment_method).replace(/\s+/g, '_') : 'cod';
    if (!(PAYMENT_METHODS as readonly string[]).includes(paymentMethod)) {
      invalid('payment_method', `Payment method '${values.payment_method}' is not recognised`);
    }

    let affiliateId: string | null = null;
    if (values.affiliate_code) {
      const code = lower(values.affiliate_code);
      const affiliate = affiliates.find((row) => lower(row.code) === code || lower(row.referral_code) === code);
      if (!affiliate) invalid('affiliate_code', `Affiliate '${values.affiliate_code}' not found`);
      else if (affiliate.status !== 'active') invalid('affiliate_code', `Affiliate '${values.affiliate_code}' is not active`);
      else affiliateId = affiliate.id;
    }

    // The same refusal the commission trigger would raise, caught here so it
    // shows as a row error instead of failing the order at import time.
    if (variant && affiliateId && Number.isFinite(quantity) && quantity > 0) {
      const preview = previewCommission(rules, { product_id: variant.product_id, variant_id: variant.id, quantity, unit_price: unitPrice }, true);
      if (preview.problem?.kind === 'above_max') invalid('selling_price', `Price exceeds maximum allowed (${preview.problem.limit})`);
      if (preview.problem?.kind === 'below_min') invalid('selling_price', `Price is below the minimum allowed (${preview.problem.limit})`);
      if (preview.problem?.kind === 'fixed_price') invalid('selling_price', `This product sells at a fixed price of ${preview.problem.limit}`);
    }

    // Lines of one order must agree on who and where.
    const seen = firstOfReference.get(reference);
    if (!seen) firstOfReference.set(reference, { row: rowNumber, store: lower(values.store_code ?? ''), phone });
    else {
      if (seen.store !== lower(values.store_code ?? '')) {
        invalid('store_code', `Order ${reference} uses a different store than row ${seen.row}`);
      }
      if (seen.phone !== phone) invalid('mobile', `Order ${reference} uses a different mobile than row ${seen.row}`);
    }

    const valid = errors.length === 0;
    const raw: StoredRaw = { values };
    if (valid && store && variant) {
      raw.resolved = {
        merchant_id: store.merchant_id,
        store_id: store.id,
        warehouse_id: warehouseId,
        source,
        external_order_number: values.channel_order_number || values.order_reference || null,
        customer_name: values.customer_name ?? '',
        phone,
        alt_phone: altPhone,
        email: values.email || null,
        governorate: governorateName,
        city: cityName,
        address: values.address ?? '',
        landmark: values.landmark || null,
        product_id: variant.product_id,
        variant_id: variant.id,
        sku: variant.sku,
        name: variant.product_name,
        variant_name: variant.name,
        quantity,
        unit_price: unitPrice,
        discount,
        shipping_fees: shipping,
        payment_method: paymentMethod,
        affiliate_id: affiliateId,
        notes: values.notes || null,
      };
    }

    return { rowNumber, reference, raw, errors, valid, quantity: valid ? quantity : 0 };
  });

  // ---- Store ----------------------------------------------------------------
  const { data: created, error } = await supabase
    .from('order_imports')
    .insert({
      company_id: input.companyId,
      file_name: input.fileName.slice(0, 250),
      file_size: input.fileSize,
      status: 'validating',
      uploaded_by: input.actorId,
    })
    .select('id')
    .single();

  if (error || !created) return { error: error?.message ?? 'Could not start the import.' };

  for (const part of chunk(validated, 500)) {
    const { error: rowsError } = await supabase.from('order_import_rows').insert(
      part.map((row) => ({
        company_id: input.companyId,
        import_id: created.id,
        row_number: row.rowNumber,
        order_reference: row.reference,
        raw: row.raw as unknown as Json,
        is_valid: row.valid,
        errors: row.errors as unknown as Json,
      })) as never,
    );
    if (rowsError) {
      await supabase.from('order_imports').update({ status: 'failed', error_summary: rowsError.message }).eq('id', created.id);
      return { error: rowsError.message };
    }
  }

  const errorRows = validated.filter((row) => !row.valid).length;
  await supabase
    .from('order_imports')
    .update({
      status: 'validated',
      validated_at: new Date().toISOString(),
      total_items: validated.reduce((sum, row) => sum + row.quantity, 0),
      error_summary: errorRows > 0 ? `${errorRows} row(s) with errors` : null,
    })
    .eq('id', created.id);

  return { importId: created.id };
}

/* -------------------------------------------------------------------------- */
/* Reading back for the wizard                                                */
/* -------------------------------------------------------------------------- */

export type ImportLine = {
  row_number: number;
  order_reference: string | null;
  raw: StoredRaw;
  is_valid: boolean;
  errors: RowError[];
  order_id: string | null;
};

export async function loadImportLines(supabase: Supabase, importId: string): Promise<ImportLine[]> {
  const lines: ImportLine[] = [];
  for (let from = 0; ; from += 1000) {
    const { data } = await supabase
      .from('order_import_rows')
      .select('row_number, order_reference, raw, is_valid, errors, order_id')
      .eq('import_id', importId)
      .order('row_number')
      .range(from, from + 999);
    const page = (data ?? []) as unknown as ImportLine[];
    lines.push(...page);
    if (page.length < 1000) break;
  }
  return lines;
}

export type OrderGroup = {
  reference: string;
  lines: ImportLine[];
  /** Every line valid — the order will be (or was) created. */
  importable: boolean;
  customer: string;
  phone: string;
  items: number;
  total: number;
  order_id: string | null;
};

export function groupLines(lines: ImportLine[]): OrderGroup[] {
  const groups = new Map<string, ImportLine[]>();
  for (const line of lines) {
    const key = line.order_reference ?? `ROW-${line.row_number}`;
    groups.set(key, [...(groups.get(key) ?? []), line]);
  }

  return [...groups.entries()].map(([reference, group]) => {
    const resolved = group.map((line) => line.raw.resolved).filter((r): r is ResolvedRow => r != null);
    const shipping = resolved.find((r) => r.shipping_fees != null)?.shipping_fees ?? 0;
    const goods = resolved.reduce((sum, r) => sum + Math.max(r.quantity * r.unit_price - r.discount, 0), 0);
    return {
      reference,
      lines: group,
      importable: group.every((line) => line.is_valid && line.raw.resolved != null),
      customer: resolved[0]?.customer_name ?? group[0].raw.values.customer_name ?? '',
      phone: resolved[0]?.phone ?? group[0].raw.values.mobile ?? '',
      items: resolved.reduce((sum, r) => sum + r.quantity, 0),
      total: Math.round((goods + shipping) * 100) / 100,
      order_id: group.find((line) => line.order_id)?.order_id ?? null,
    };
  });
}

/* -------------------------------------------------------------------------- */
/* Creating the orders                                                        */
/* -------------------------------------------------------------------------- */

export async function runImport(
  supabase: Supabase,
  input: { importId: string; actorId: string },
): Promise<{ created: number; failed: number } | { error: string }> {
  const { data: batch } = await supabase
    .from('order_imports')
    .select('id, company_id, status, file_name')
    .eq('id', input.importId)
    .maybeSingle();

  if (!batch) return { error: 'Import not found.' };
  if (batch.status === 'importing') return { error: 'This import is already running.' };
  if (batch.status !== 'validated' && batch.status !== 'completed_with_errors') {
    return { error: 'This import has already been processed.' };
  }

  const { data: company } = await supabase.from('companies').select('base_currency').eq('id', batch.company_id).maybeSingle();

  await supabase.from('order_imports').update({ status: 'importing' }).eq('id', batch.id);

  const groups = groupLines(await loadImportLines(supabase, batch.id));
  let created = 0;
  let failed = 0;

  for (const group of groups) {
    if (group.order_id) continue;
    if (!group.importable) {
      failed += 1;
      continue;
    }

    const lines = group.lines.map((line) => line.raw.resolved!);
    const head = lines[0];

    const customerId = await upsertCustomer(
      supabase,
      batch.company_id,
      head.merchant_id,
      {
        name: head.customer_name,
        phone: head.phone,
        alt_phone: head.alt_phone,
        email: head.email,
        governorate: head.governorate,
        city: head.city,
        address: head.address,
      },
      input.actorId,
    );

    const result = await createOrderWithItems(
      supabase,
      {
        company_id: batch.company_id,
        merchant_id: head.merchant_id,
        store_id: head.store_id,
        warehouse_id: head.warehouse_id,
        customer_id: customerId,
        source: head.source,
        external_order_number: head.external_order_number,
        status: 'imported',
        customer_name: head.customer_name,
        customer_phone: head.phone,
        customer_alt_phone: head.alt_phone,
        customer_email: head.email,
        governorate: head.governorate,
        city: head.city,
        address: head.address,
        address_notes: head.landmark,
        payment_method: head.payment_method,
        payment_status: 'pending',
        currency: company?.base_currency ?? 'EGP',
        shipping_fees: lines.find((l) => l.shipping_fees != null)?.shipping_fees ?? 0,
        notes: lines.map((l) => l.notes).filter(Boolean).join(' · ') || null,
        internal_notes: `Imported from ${batch.file_name}, reference ${group.reference}`,
        affiliate_id: lines.find((l) => l.affiliate_id)?.affiliate_id ?? null,
        assigned_to: null,
      },
      lines.map((l) => ({
        product_id: l.product_id,
        variant_id: l.variant_id,
        sku: l.sku,
        name: l.name,
        variant_name: l.variant_name,
        quantity: l.quantity,
        unit_price: l.unit_price,
        discount: Math.min(l.discount, l.quantity * l.unit_price),
      })),
      input.actorId,
    );

    if ('error' in result) {
      failed += 1;
      await supabase
        .from('order_import_rows')
        .update({
          is_valid: false,
          errors: [{ field: 'order', code: 'invalid', message: result.error.message }] as unknown as Json,
        } as never)
        .eq('import_id', batch.id)
        .eq('order_reference', group.reference);
      continue;
    }

    created += 1;
    await supabase
      .from('order_import_rows')
      .update({ order_id: result.id } as never)
      .eq('import_id', batch.id)
      .eq('order_reference', group.reference);
  }

  await supabase
    .from('order_imports')
    .update({
      status: failed > 0 ? 'completed_with_errors' : 'completed',
      imported_at: new Date().toISOString(),
      error_summary: failed > 0 ? `${failed} order(s) not created` : null,
    })
    .eq('id', batch.id);

  return { created, failed };
}
