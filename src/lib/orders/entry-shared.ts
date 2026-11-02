/**
 * Values and arithmetic shared by the New Order screen (client) and the server
 * actions behind it and the import wizard. No server-only imports here.
 */

export const ORDER_SOURCES = [
  'manual', 'call_center', 'whatsapp', 'social_commerce', 'shopify', 'woocommerce',
  'amazon', 'noon', 'custom_api', 'mobile_app', 'pos', 'excel_import',
] as const;

export const PAYMENT_METHODS = [
  'cod', 'card', 'wallet', 'bank_transfer', 'payment_link', 'installment', 'other',
] as const;

export const PAYMENT_STATUSES = [
  'pending', 'authorized', 'paid', 'partially_paid', 'refunded', 'voided', 'failed',
] as const;

export type OrderSourceValue = (typeof ORDER_SOURCES)[number];
export type PaymentMethodValue = (typeof PAYMENT_METHODS)[number];
export type PaymentStatusValue = (typeof PAYMENT_STATUSES)[number];

/** The subset of a product_commissions row the preview needs. */
export type CommissionRule = {
  id: string;
  product_id: string;
  variant_id: string | null;
  bundle_quantity: number;
  model: 'fixed_amount' | 'percentage' | 'markup';
  selling_price: number | null;
  commission_value: number | null;
  system_price: number | null;
  min_selling_price: number | null;
  max_selling_price: number | null;
};

/** Mirrors app.resolve_product_commission(): most specific variant, highest tier that applies. */
export function resolveRule(
  rules: CommissionRule[],
  productId: string | null,
  variantId: string | null,
  quantity: number,
): CommissionRule | null {
  const qty = Math.max(Math.floor(quantity || 1), 1);
  const candidates = rules
    .filter((rule) => rule.product_id === productId)
    .filter((rule) => rule.variant_id == null || rule.variant_id === variantId)
    .filter((rule) => rule.bundle_quantity <= qty)
    .sort((a, b) => {
      const specific = Number(b.variant_id != null) - Number(a.variant_id != null);
      return specific !== 0 ? specific : b.bundle_quantity - a.bundle_quantity;
    });
  return candidates[0] ?? null;
}

export type CommissionPreview = {
  amount: number;
  model: CommissionRule['model'] | null;
  /** Per-unit figure for display: the fixed sum, the percentage, or the margin. */
  perUnit: number | null;
  /** Why the database would refuse this line, if it would. */
  problem: { kind: 'above_max' | 'below_min' | 'fixed_price'; limit: number } | null;
};

/**
 * Mirrors app.apply_item_commission() so the screen can show what the trigger
 * will compute. Display only: the database computes and stores the real value.
 */
export function previewCommission(
  rules: CommissionRule[],
  line: { product_id: string | null; variant_id: string | null; quantity: number; unit_price: number },
  hasAffiliate: boolean,
): CommissionPreview {
  const none: CommissionPreview = { amount: 0, model: null, perUnit: null, problem: null };
  if (!hasAffiliate) return none;

  const rule = resolveRule(rules, line.product_id, line.variant_id, line.quantity);
  if (!rule) return none;

  const qty = Math.max(line.quantity || 0, 0);
  const unit = line.unit_price || 0;
  const round = (value: number) => Math.round(value * 100) / 100;

  if (rule.model === 'markup') {
    const system = rule.system_price ?? 0;
    let problem: CommissionPreview['problem'] = null;
    if (rule.max_selling_price != null && unit > rule.max_selling_price) {
      problem = { kind: 'above_max', limit: rule.max_selling_price };
    } else if (rule.min_selling_price != null && unit < rule.min_selling_price) {
      problem = { kind: 'below_min', limit: rule.min_selling_price };
    }
    const margin = Math.max(unit - system, 0);
    return { amount: round(margin * qty), model: 'markup', perUnit: round(margin), problem };
  }

  const problem: CommissionPreview['problem'] =
    rule.selling_price != null && unit !== rule.selling_price
      ? { kind: 'fixed_price', limit: rule.selling_price }
      : null;

  if (rule.model === 'fixed_amount') {
    const per = rule.commission_value ?? 0;
    return { amount: round(per * qty), model: 'fixed_amount', perUnit: per, problem };
  }

  const per = ((rule.selling_price ?? 0) * (rule.commission_value ?? 0)) / 100;
  return { amount: round(per * qty), model: 'percentage', perUnit: round(per), problem };
}

/** Egyptian mobiles arrive as +20…, 0020…, 01…; keep digits and a leading 0. */
export function normalizePhone(value: string): string {
  let digits = value.replace(/[^\d+]/g, '');
  if (digits.startsWith('+20')) digits = '0' + digits.slice(3);
  else if (digits.startsWith('0020')) digits = '0' + digits.slice(4);
  else if (digits.startsWith('20') && digits.length === 12) digits = '0' + digits.slice(2);
  digits = digits.replace(/\+/g, '');
  // A spreadsheet that stored the mobile as a number has dropped its leading 0.
  if (/^1[0125]\d{8}$/.test(digits)) digits = '0' + digits;
  return digits;
}

/** First image of a product's `images` jsonb, which may hold strings or {url}. */
export function firstImage(images: unknown): string | null {
  if (!Array.isArray(images) || images.length === 0) return null;
  const first = images[0] as unknown;
  if (typeof first === 'string') return first;
  if (first && typeof first === 'object' && 'url' in first && typeof (first as { url: unknown }).url === 'string') {
    return (first as { url: string }).url;
  }
  return null;
}
