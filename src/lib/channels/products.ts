import 'server-only';

import type { SupabaseClient } from '@supabase/supabase-js';
import type { ChannelContext, ChannelProduct } from './types';
import type { Database } from '@/lib/supabase/database.types';

type Admin = SupabaseClient<Database>;

/**
 * Channel product → `products` + `product_variants` + `product_channel_mappings`.
 *
 * Keyed on the channel's product id through the mapping table, so re-running a
 * product sync updates names and prices in place instead of duplicating. SKUs
 * must be unique per merchant (§3.13 rule 3); a channel SKU that is blank or
 * already taken by another product gets a deterministic fallback.
 */
export async function ingestChannelProduct(
  admin: Admin,
  context: ChannelContext,
  product: ChannelProduct,
): Promise<{ productId: string; created: boolean }> {
  const { data: existingMap } = await admin
    .from('product_channel_mappings')
    .select('product_id')
    .eq('store_id', context.storeId)
    .eq('external_product_id', product.externalId)
    .limit(1)
    .maybeSingle();

  const firstPrice = product.variants.find((v) => v.price.amount > 0)?.price.amount ?? null;
  const productType = product.variants.length > 1 ? 'variant' : 'simple';
  const status = firstPrice != null && product.status === 'active' ? 'active' : 'draft';

  let productId = existingMap?.product_id ?? null;
  let created = false;

  if (productId) {
    await admin
      .from('products')
      .update({
        name_en: product.title,
        name_ar: product.title,
        description: product.description,
        base_price: firstPrice,
        images: product.images as never,
        status,
      })
      .eq('id', productId);
  } else {
    const preferred = product.variants.length === 1 ? product.variants[0]?.sku : null;
    const sku = await freeSku(admin, context.merchantId, 'products', preferred, `EO-${product.externalId.slice(0, 8).toUpperCase()}`);

    const { data: inserted, error } = await admin
      .from('products')
      .insert({
        company_id: context.companyId,
        merchant_id: context.merchantId,
        sku,
        name_en: product.title,
        name_ar: product.title,
        description: product.description,
        product_type: productType,
        status,
        base_price: firstPrice,
        currency: product.variants[0]?.price.currency ?? 'EGP',
        images: product.images as never,
        tags: ['easyorders', ...product.tags],
      })
      .select('id, sku')
      .single();

    if (error || !inserted) throw new Error(`Product "${product.title}": ${error?.message ?? 'insert failed'}`);
    productId = inserted.id;
    created = true;
  }

  const { data: productRow } = await admin.from('products').select('sku').eq('id', productId).single();
  const productSku = productRow?.sku ?? `EO-${product.externalId.slice(0, 8).toUpperCase()}`;

  for (const [index, variant] of product.variants.entries()) {
    const { data: variantMap } = await admin
      .from('product_channel_mappings')
      .select('id, variant_id')
      .eq('store_id', context.storeId)
      .eq('external_variant_id', variant.externalId)
      .limit(1)
      .maybeSingle();

    let variantId = variantMap?.variant_id ?? null;

    if (variantId) {
      await admin
        .from('product_variants')
        .update({ name: variant.title, price: variant.price.amount || null, options: variant.options as never })
        .eq('id', variantId);
    } else {
      const sku = await freeSku(admin, context.merchantId, 'product_variants', variant.sku, `${productSku}-${index + 1}`);
      const { data: insertedVariant, error } = await admin
        .from('product_variants')
        .insert({
          product_id: productId,
          company_id: context.companyId,
          merchant_id: context.merchantId,
          sku,
          name: variant.title,
          options: variant.options as never,
          price: variant.price.amount || null,
          image_url: variant.imageUrl,
          position: index,
          is_default: index === 0,
        })
        .select('id')
        .single();
      if (error || !insertedVariant) {
        throw new Error(`Variant "${variant.title}" of "${product.title}": ${error?.message ?? 'insert failed'}`);
      }
      variantId = insertedVariant.id;
    }

    const mapping = {
      company_id: context.companyId,
      product_id: productId,
      variant_id: variantId,
      store_id: context.storeId,
      external_product_id: product.externalId,
      external_variant_id: variant.externalId,
      external_sku: variant.sku,
      status: 'mapped' as const,
      master_source: 'channel',
      last_synced_at: new Date().toISOString(),
      last_error: null,
    };

    if (variantMap) {
      await admin.from('product_channel_mappings').update(mapping).eq('id', variantMap.id);
    } else {
      const { error } = await admin
        .from('product_channel_mappings')
        .upsert(mapping, { onConflict: 'store_id,product_id,variant_id' });
      if (error) throw new Error(`Mapping for "${product.title}": ${error.message}`);
    }
  }

  return { productId, created };
}

/**
 * Links order lines that arrived before their product was in the catalog.
 * The channel's variant id is read from the stored raw order payload.
 */
export async function relinkUnmappedOrderLines(admin: Admin, storeId: string): Promise<number> {
  const { data: lines } = await admin
    .from('order_items')
    .select('id, external_line_id, orders!inner(store_id, raw)')
    .is('variant_id', null)
    .eq('orders.store_id', storeId)
    .limit(2000);

  if (!lines || lines.length === 0) return 0;

  const { data: maps } = await admin
    .from('product_channel_mappings')
    .select('external_variant_id, external_product_id, variant_id, product_id')
    .eq('store_id', storeId)
    .eq('status', 'mapped');

  const byExternal = new Map<string, { variantId: string | null; productId: string }>();
  for (const m of maps ?? []) {
    if (m.external_variant_id) byExternal.set(m.external_variant_id, { variantId: m.variant_id, productId: m.product_id });
  }
  // Fallback when the channel did not return a variant: the product's first variant.
  const byProduct = new Map<string, { variantId: string | null; productId: string }>();
  for (const m of maps ?? []) {
    if (m.external_product_id && !byProduct.has(m.external_product_id)) {
      byProduct.set(m.external_product_id, { variantId: m.variant_id, productId: m.product_id });
    }
  }

  let linked = 0;
  for (const line of lines) {
    const order = line.orders as unknown as { raw: { cart_items?: { id: string; variant_id?: string | null; product_id?: string }[] } | null };
    const cartItem = order.raw?.cart_items?.find((item) => item.id === line.external_line_id);
    const match =
      (cartItem?.variant_id ? byExternal.get(cartItem.variant_id) : undefined) ??
      (cartItem?.product_id ? (byExternal.get(cartItem.product_id) ?? byProduct.get(cartItem.product_id)) : undefined);
    if (!match?.variantId) continue;

    const { error } = await admin
      .from('order_items')
      .update({ variant_id: match.variantId, product_id: match.productId })
      .eq('id', line.id);
    if (!error) linked += 1;
  }
  return linked;
}

async function freeSku(
  admin: Admin,
  merchantId: string,
  table: 'products' | 'product_variants',
  preferred: string | null | undefined,
  fallback: string,
): Promise<string> {
  const candidates = [preferred?.trim(), fallback].filter((x): x is string => Boolean(x));
  for (const candidate of candidates) {
    const { count } = await admin
      .from(table)
      .select('id', { count: 'exact', head: true })
      .eq('merchant_id', merchantId)
      .eq('sku', candidate);
    if (!count) return candidate;
  }
  for (let n = 2; n < 100; n += 1) {
    const candidate = `${fallback}-${n}`;
    const { count } = await admin
      .from(table)
      .select('id', { count: 'exact', head: true })
      .eq('merchant_id', merchantId)
      .eq('sku', candidate);
    if (!count) return candidate;
  }
  return `${fallback}-${Date.now()}`;
}
