import type { ChannelOrder, ChannelProduct, ChannelLineItem } from '../types';

/**
 * EasyOrders payload shapes, transcribed from the public API docs
 * (Get Order by ID / Get Order by Short ID / Webhooks). Every field is
 * optional-tolerant because the docs show two slightly different variants.
 */

export const EASYORDERS_TOPIC_ORDER_CREATED = 'orders/create';
export const EASYORDERS_TOPIC_STATUS_UPDATE = 'orders/status_update';

export type EasyOrdersStatus =
  | 'pending'
  | 'confirmed'
  | 'pending_payment'
  | 'paid'
  | 'paid_failed'
  | 'processing'
  | 'waiting_for_pickup'
  | 'in_delivery'
  | 'delivered'
  | 'canceled'
  | 'returning_from_delivery'
  | 'request_refund'
  | 'refund_in_progress'
  | 'refunded';

export type EasyOrdersVariationProp = {
  id?: string;
  variation?: string;
  variation_prop?: string;
};

export type EasyOrdersVariant = {
  id: string;
  product_id?: string;
  price?: number;
  sale_price?: number;
  quantity?: number;
  taager_code?: string | null;
  sku?: string | null;
  variation_props?: EasyOrdersVariationProp[];
};

export type EasyOrdersProduct = {
  id: string;
  name?: string;
  description?: string | null;
  price?: number;
  sale_price?: number;
  sku?: string | null;
  taager_code?: string | null;
  quantity?: number;
  thumb?: string | null;
  images?: string[] | null;
  slug?: string;
  is_active?: boolean;
  created_at?: string;
  updated_at?: string;
  variants?: EasyOrdersVariant[];
  product_variants?: EasyOrdersVariant[];
};

export type EasyOrdersCartItem = {
  id: string;
  product_id?: string;
  variant_id?: string | null;
  price?: number;
  quantity?: number;
  product?: EasyOrdersProduct;
  variant?: EasyOrdersVariant;
};

export type EasyOrdersOrder = {
  id: string;
  short_id?: number;
  store_id?: string;
  created_at: string;
  updated_at?: string;
  cost?: number;
  shipping_cost?: number;
  total_cost?: number;
  status?: EasyOrdersStatus | string;
  full_name?: string;
  email?: string | null;
  phone?: string;
  government?: string;
  address?: string;
  ip_country?: string;
  payment_method?: string;
  metadata?: { tracking?: { referrer?: string; pages_visited?: string[] } } | null;
  cart_items: EasyOrdersCartItem[];
};

const CURRENCY = 'EGP';

const money = (amount: number | undefined | null) => ({ amount: Number(amount ?? 0), currency: CURRENCY });

function variantTitle(variant: EasyOrdersVariant | undefined): string | null {
  const props = variant?.variation_props ?? [];
  if (props.length === 0) return null;
  return props.map((p) => p.variation_prop).filter(Boolean).join(' / ') || null;
}

function paymentStatusFor(status: string | undefined): ChannelOrder['paymentStatus'] {
  switch (status) {
    case 'paid':
    case 'delivered':
      return 'paid';
    case 'refunded':
      return 'refunded';
    case 'refund_in_progress':
    case 'request_refund':
      return 'partially_paid';
    case 'paid_failed':
      return 'voided';
    default:
      return 'pending';
  }
}

function fulfillmentStatusFor(status: string | undefined): ChannelOrder['fulfillmentStatus'] {
  switch (status) {
    case 'delivered':
      return 'fulfilled';
    case 'waiting_for_pickup':
    case 'in_delivery':
      return 'partial';
    case 'returning_from_delivery':
    case 'refunded':
      return 'restocked';
    default:
      return 'unfulfilled';
  }
}

function splitName(fullName: string | undefined) {
  const parts = (fullName ?? '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { firstName: null, lastName: null };
  return { firstName: parts[0], lastName: parts.slice(1).join(' ') || null };
}

export function mapEasyOrdersOrder(order: EasyOrdersOrder): ChannelOrder {
  const lineItems: ChannelLineItem[] = (order.cart_items ?? []).map((item) => {
    const quantity = Number(item.quantity ?? 1);
    const unit = Number(item.price ?? item.variant?.sale_price ?? item.product?.price ?? 0);
    const sku =
      item.variant?.sku || item.variant?.taager_code || item.product?.sku || item.product?.taager_code || null;
    return {
      externalId: item.id,
      externalProductId: item.product_id ?? item.product?.id ?? null,
      // Products without variants have no variant id; the product id is then
      // the only key the catalog mapping can match on.
      externalVariantId: item.variant_id ?? item.variant?.id ?? item.product_id ?? null,
      sku,
      title: item.product?.name?.trim() || 'Product',
      variantTitle: variantTitle(item.variant),
      quantity,
      unitPrice: money(unit),
      discount: null,
      total: money(unit * quantity),
      requiresShipping: true,
    };
  });

  const subtotal = order.cost ?? lineItems.reduce((sum, l) => sum + l.total.amount, 0);
  const shipping = order.shipping_cost ?? 0;
  const total = order.total_cost ?? subtotal + shipping;
  const isCod = (order.payment_method ?? 'cod').toLowerCase() === 'cod';
  const status = order.status;
  const { firstName, lastName } = splitName(order.full_name);

  const address = {
    name: order.full_name ?? null,
    phone: order.phone ?? null,
    country: (order.ip_country ?? 'EG').toUpperCase(),
    region: order.government ?? null,
    city: null,
    address1: order.address ?? null,
    address2: null,
    postalCode: null,
    latitude: null,
    longitude: null,
  };

  return {
    externalId: order.id,
    externalNumber: order.short_id != null ? String(order.short_id) : order.id.slice(0, 8),
    createdAt: order.created_at,
    updatedAt: order.updated_at ?? order.created_at,
    cancelledAt: status === 'canceled' ? (order.updated_at ?? order.created_at) : null,
    currency: CURRENCY,
    customer: {
      externalId: order.phone ?? null,
      firstName,
      lastName,
      email: order.email ?? null,
      phone: order.phone ?? null,
      ordersCount: null,
      totalSpent: null,
      tags: [],
    },
    shippingAddress: address,
    billingAddress: address,
    lineItems,
    subtotal: money(subtotal),
    shipping: money(shipping),
    tax: money(0),
    discount: money(Math.max(0, subtotal + shipping - total)),
    total: money(total),
    codAmount: isCod && status !== 'paid' ? money(total) : null,
    paymentMethod: order.payment_method ?? 'cod',
    paymentStatus: paymentStatusFor(status),
    fulfillmentStatus: fulfillmentStatusFor(status),
    tags: ['easyorders', ...(status ? [`eo:${status}`] : [])],
    note: null,
    sourceName: order.metadata?.tracking?.referrer ?? 'easyorders',
    landingSite: order.metadata?.tracking?.pages_visited?.[0] ?? null,
    referringSite: order.metadata?.tracking?.referrer ?? null,
    raw: order,
  };
}

export function mapEasyOrdersProduct(product: EasyOrdersProduct): ChannelProduct {
  const basePrice = Number(product.sale_price || product.price || 0);
  const source = product.variants?.length ? product.variants : (product.product_variants ?? []);
  const variants = source.length
    ? source.map((v) => ({
        externalId: v.id,
        sku: v.sku || v.taager_code || null,
        barcode: null,
        title: variantTitle(v) ?? product.name ?? 'Default',
        price: money(v.sale_price || v.price || basePrice),
        compareAtPrice: v.sale_price && v.price ? money(v.price) : null,
        inventoryQuantity: v.quantity ?? null,
        weightGrams: null,
        options: Object.fromEntries(
          (v.variation_props ?? []).map((p) => [p.variation ?? 'option', p.variation_prop ?? '']),
        ),
        imageUrl: null,
      }))
    : [
        {
          externalId: product.id,
          sku: product.sku || product.taager_code || null,
          barcode: null,
          title: product.name ?? 'Default',
          price: money(basePrice),
          compareAtPrice: product.sale_price && product.price ? money(product.price) : null,
          inventoryQuantity: product.quantity ?? null,
          weightGrams: null,
          options: {},
          imageUrl: product.thumb ?? null,
        },
      ];

  return {
    externalId: product.id,
    title: product.name ?? 'Product',
    description: product.description ?? null,
    vendor: null,
    productType: null,
    status: product.is_active === false ? 'draft' : 'active',
    tags: [],
    images: [product.thumb, ...(product.images ?? [])].filter((x): x is string => Boolean(x)),
    variants,
    createdAt: product.created_at ?? new Date().toISOString(),
    updatedAt: product.updated_at ?? product.created_at ?? new Date().toISOString(),
    raw: product,
  };
}
