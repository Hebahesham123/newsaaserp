import 'server-only';

import { createServerSupabase } from '@/lib/supabase/server';
import type { SheetData } from '@/lib/spreadsheet';
import { matchHeaders } from '@/lib/orders/import-columns';
import { PRODUCT_IMPORT_COLUMNS, type ProductImportKey } from './import-columns';

/**
 * Product Import. Validated in full first, then created product by product:
 * a product whose rows have any error is skipped whole, the rest go in. No
 * staging tables -- the client re-sends the same file for the import pass,
 * and validation runs again so the check and the write see the same data.
 */

type Supabase = Awaited<ReturnType<typeof createServerSupabase>>;

export type ProductRowError = { row: number; field: string; code: 'missing' | 'invalid'; message: string };

type Values = Partial<Record<ProductImportKey, string>>;

type PlannedVariant = {
  row: number;
  sku: string;
  name: string | null;
  barcode: string | null;
  price: number;
  cost: number | null;
  weight: number | null;
  image: string | null;
};

type PlannedProduct = {
  key: string;
  merchant_id: string;
  company_id: string;
  sku: string;
  name_en: string;
  name_ar: string;
  status: 'draft' | 'active';
  /** The product's own row (blank Variant SKU), if the file has one. */
  base: PlannedVariant | null;
  variants: PlannedVariant[];
  rows: number[];
};

export type ProductImportPlan = {
  totalRows: number;
  errors: ProductRowError[];
  products: PlannedProduct[];
  /** Products with at least one bad row — none of their rows will be created. */
  skipped: number;
};

const HEADER: Record<string, string> = Object.fromEntries(PRODUCT_IMPORT_COLUMNS.map((c) => [c.key, c.header]));
const lower = (value: string) => value.trim().toLowerCase();
const amount = (value: string | undefined) => (value ? Number(value.replace(/,/g, '')) : null);

export async function planProductImport(supabase: Supabase, companyId: string, sheet: SheetData): Promise<ProductImportPlan | { error: string }> {
  const keys = matchHeaders(sheet.headers, PRODUCT_IMPORT_COLUMNS);
  const missingHeaders = PRODUCT_IMPORT_COLUMNS.filter((c) => c.required && !keys.includes(c.key));
  if (missingHeaders.length > 0) {
    return { error: `The file is missing required columns: ${missingHeaders.map((c) => c.header).join(', ')}.` };
  }

  const records: Values[] = sheet.rows.map((cells) => {
    const values: Values = {};
    keys.forEach((key, index) => {
      if (key) values[key as ProductImportKey] = (cells[index] ?? '').trim();
    });
    return values;
  });
  if (records.length === 0) return { error: 'The file has a header row but no products.' };

  const { data: merchants } = await supabase.from('merchants').select('id, code').eq('company_id', companyId).is('archived_at', null);
  const merchantByCode = new Map((merchants ?? []).map((m) => [lower(m.code), m.id]));

  // Every SKU in the file, checked against what already exists.
  const skus = [...new Set(records.flatMap((r) => [r.product_sku ?? '', r.variant_sku ?? '']).filter(Boolean))];
  const existing = new Set<string>();
  for (let i = 0; i < skus.length; i += 200) {
    const part = skus.slice(i, i + 200);
    const [{ data: products }, { data: variants }] = await Promise.all([
      supabase.from('products').select('merchant_id, sku').eq('company_id', companyId).in('sku', part),
      supabase.from('product_variants').select('merchant_id, sku').eq('company_id', companyId).in('sku', part),
    ]);
    for (const row of [...(products ?? []), ...(variants ?? [])]) existing.add(`${row.merchant_id}|${lower(row.sku)}`);
  }

  const errors: ProductRowError[] = [];
  const products = new Map<string, PlannedProduct>();
  const badProducts = new Set<string>();
  const seenSkus = new Map<string, number>();

  records.forEach((values, index) => {
    const row = index + 2;
    const rowErrors: ProductRowError[] = [];
    const missing = (key: ProductImportKey) => rowErrors.push({ row, field: key, code: 'missing', message: `${HEADER[key]} is required` });
    const invalid = (key: ProductImportKey, message: string) => rowErrors.push({ row, field: key, code: 'invalid', message });

    for (const column of PRODUCT_IMPORT_COLUMNS) {
      if (column.required && !(values[column.key] ?? '')) missing(column.key);
    }

    const merchantId = values.merchant_code ? merchantByCode.get(lower(values.merchant_code)) : undefined;
    if (values.merchant_code && !merchantId) invalid('merchant_code', `Merchant code '${values.merchant_code}' not found`);

    const price = amount(values.price);
    if (values.price && (price == null || !Number.isFinite(price) || price < 0)) invalid('price', `Price '${values.price}' is not a valid amount`);
    const cost = amount(values.cost);
    if (cost != null && (!Number.isFinite(cost) || cost < 0)) invalid('cost', `Cost '${values.cost}' is not a valid amount`);
    const weight = amount(values.weight_grams);
    if (weight != null && (!Number.isFinite(weight) || weight < 0)) invalid('weight_grams', `Weight '${values.weight_grams}' is not valid`);

    if (values.image_url && !/^https?:\/\/\S+$/i.test(values.image_url)) invalid('image_url', 'Image URL must start with http:// or https://');

    const status = values.status ? lower(values.status) : 'draft';
    if (status !== 'draft' && status !== 'active') invalid('status', `Status '${values.status}' must be draft or active`);

    const productSku = values.product_sku ?? '';
    const variantSku = values.variant_sku && lower(values.variant_sku) !== lower(productSku) ? values.variant_sku : '';
    const ownSku = variantSku || productSku;

    if (merchantId && ownSku) {
      const skuKey = `${merchantId}|${lower(ownSku)}`;
      if (existing.has(skuKey)) invalid(variantSku ? 'variant_sku' : 'product_sku', `SKU '${ownSku}' already exists`);
      const firstRow = seenSkus.get(skuKey);
      if (firstRow) invalid(variantSku ? 'variant_sku' : 'product_sku', `SKU '${ownSku}' is repeated (row ${firstRow})`);
      else seenSkus.set(skuKey, row);
      // A variant row still creates its product, whose default unit carries the product SKU.
      if (variantSku && existing.has(`${merchantId}|${lower(productSku)}`)) {
        invalid('product_sku', `Product SKU '${productSku}' already exists; add variants to it from the product page`);
      }
    }

    const key = `${merchantId ?? values.merchant_code}|${lower(productSku)}`;
    errors.push(...rowErrors);
    if (rowErrors.length > 0) {
      badProducts.add(key);
      return;
    }

    const unit: PlannedVariant = {
      row,
      sku: ownSku,
      name: values.variant_name || null,
      barcode: values.barcode || null,
      price: price ?? 0,
      cost,
      weight,
      image: values.image_url || null,
    };

    const planned = products.get(key) ?? {
      key,
      merchant_id: merchantId!,
      company_id: companyId,
      sku: productSku,
      name_en: values.name_en ?? '',
      name_ar: values.name_ar ?? '',
      status: status as 'draft' | 'active',
      base: null,
      variants: [],
      rows: [],
    };
    planned.rows.push(row);
    if (variantSku) planned.variants.push(unit);
    else if (!planned.base) planned.base = unit;
    else errors.push({ row, field: 'product_sku', code: 'invalid', message: `Product SKU '${productSku}' appears twice without a Variant SKU` });
    products.set(key, planned);
  });

  const good = [...products.values()].filter((p) => !badProducts.has(p.key));
  return { totalRows: records.length, errors, products: good, skipped: badProducts.size };
}

export async function commitProductImport(
  supabase: Supabase,
  plan: ProductImportPlan,
  actorId: string,
): Promise<{ created: number; variants: number; failed: { sku: string; message: string }[] }> {
  let created = 0;
  let variants = 0;
  const failed: { sku: string; message: string }[] = [];

  for (const product of plan.products) {
    const head = product.base ?? product.variants[0];
    const images = [product.base?.image ?? product.variants.find((v) => v.image)?.image].filter(Boolean);

    const { data, error } = await supabase
      .from('products')
      .insert({
        company_id: product.company_id,
        merchant_id: product.merchant_id,
        sku: product.sku,
        barcode: product.base?.barcode ?? null,
        name_en: product.name_en,
        name_ar: product.name_ar,
        product_type: product.variants.length > 0 ? 'variant' : 'simple',
        status: product.status,
        base_price: head.price,
        base_cost: head.cost,
        weight_grams: head.weight,
        images,
        created_by: actorId,
      } as never)
      .select('id')
      .single();

    if (error || !data) {
      failed.push({ sku: product.sku, message: error?.message ?? 'Not created' });
      continue;
    }

    // Every product keeps one default sellable unit carrying its own SKU (as
    // createProduct does); variant rows are added beside it.
    const units = [
      {
        sku: product.sku,
        name: product.base?.name ?? null,
        barcode: product.base?.barcode ?? null,
        price: head.price,
        cost: head.cost,
        weight_grams: head.weight,
        image_url: product.base?.image ?? null,
        is_default: true,
        position: 0,
      },
      ...product.variants.map((v, index) => ({
        sku: v.sku,
        name: v.name,
        barcode: v.barcode,
        price: v.price,
        cost: v.cost,
        weight_grams: v.weight,
        image_url: v.image,
        is_default: false,
        position: index + 1,
      })),
    ];

    const { error: variantError } = await supabase.from('product_variants').insert(
      units.map((unit) => ({
        ...unit,
        product_id: data.id,
        company_id: product.company_id,
        merchant_id: product.merchant_id,
        is_active: true,
        created_by: actorId,
      })) as never,
    );

    if (variantError) {
      failed.push({ sku: product.sku, message: `Product created, but its variants failed: ${variantError.message}` });
    } else {
      variants += units.length;
    }
    created += 1;
  }

  return { created, variants, failed };
}
