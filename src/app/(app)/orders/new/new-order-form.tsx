'use client';

import { useEffect, useMemo, useRef, useState, useTransition, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { ImageIcon, Info, Loader2, Plus, Search, Trash2, UserSearch, X } from 'lucide-react';
import { useI18n } from '@/i18n/provider';
import { Badge, Button, ButtonLink, Card, Field, Input, Notice, Select, Textarea } from '@/components/ui';
import { cn } from '@/lib/utils';
import {
  ORDER_SOURCES,
  PAYMENT_METHODS,
  PAYMENT_STATUSES,
  previewCommission,
  type CommissionRule,
  type OrderSourceValue,
  type PaymentMethodValue,
  type PaymentStatusValue,
} from '@/lib/orders/entry-shared';
import { findCustomer, searchProducts, submitNewOrder, type VariantHit } from './actions';

export type NewOrderOptions = {
  ownCompanyId: string | null;
  ownCurrency: string;
  currentUserId: string;
  companies: { id: string; name_en: string; name_ar: string; currency: string }[];
  merchants: { id: string; name: string; company_id: string }[];
  stores: { id: string; name: string; merchant_id: string; company_id: string; default_warehouse_id: string | null; platform: string }[];
  warehouses: { id: string; name: string; company_id: string; dedicated_merchant_id: string | null }[];
  users: { id: string; full_name: string; company_id: string; user_type: string }[];
  affiliates: { id: string; name: string; code: string; company_id: string; merchant_id: string | null }[];
  governorates: { id: string; code: string; name_en: string; name_ar: string; company_id: string | null }[];
  cities: { id: string; governorate_id: string; name_en: string; name_ar: string }[];
};

type Line = {
  key: string;
  variant_id: string;
  product_id: string;
  sku: string;
  name_en: string;
  name_ar: string;
  variant_name: string | null;
  image: string | null;
  stock: number | null;
  rules: CommissionRule[];
  quantity: number;
  unit_price: number;
  discount: number;
};

const num = (value: string) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

export function NewOrderForm({ options }: { options: NewOrderOptions }) {
  const { t, locale, formatNumber } = useI18n();
  const e = t.orderEntry;
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);

  // §1 order information
  const [companyId, setCompanyId] = useState(options.ownCompanyId ?? '');
  const [merchantId, setMerchantId] = useState('');
  const [storeId, setStoreId] = useState('');
  const [warehouseId, setWarehouseId] = useState('');
  const [source, setSource] = useState<OrderSourceValue>('manual');
  const [externalNumber, setExternalNumber] = useState('');
  const [assignedTo, setAssignedTo] = useState('');

  // §2 customer & delivery
  const [lookupPhone, setLookupPhone] = useState('');
  const [lookupState, setLookupState] = useState<'idle' | 'loading' | 'found' | 'missing'>('idle');
  const [customerName, setCustomerName] = useState('');
  const [phone, setPhone] = useState('');
  const [altPhone, setAltPhone] = useState('');
  const [email, setEmail] = useState('');
  const [governorateId, setGovernorateId] = useState('');
  const [cityId, setCityId] = useState('');
  const [cityText, setCityText] = useState('');
  const [address, setAddress] = useState('');
  const [landmark, setLandmark] = useState('');

  // §3 products
  const [lines, setLines] = useState<Line[]>([]);

  // §4 affiliate
  const [affiliateId, setAffiliateId] = useState('');

  // §5 payment
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethodValue>('cod');
  const [paymentStatus, setPaymentStatus] = useState<PaymentStatusValue>('pending');
  const [shippingFees, setShippingFees] = useState('0');
  const [orderDiscount, setOrderDiscount] = useState('0');
  const [notes, setNotes] = useState('');

  const localName = (row: { name_en: string; name_ar: string }) => (locale === 'ar' ? row.name_ar : row.name_en);

  const currency =
    options.ownCompanyId != null
      ? options.ownCurrency
      : (options.companies.find((row) => row.id === companyId)?.currency ?? 'EGP');

  const merchants = options.merchants.filter((row) => row.company_id === companyId);
  const stores = options.stores.filter((row) => row.merchant_id === merchantId);
  const warehouses = options.warehouses.filter(
    (row) => row.company_id === companyId && (row.dedicated_merchant_id == null || row.dedicated_merchant_id === merchantId),
  );
  const users = options.users.filter((row) => row.company_id === companyId);
  const affiliates = options.affiliates.filter(
    (row) => row.company_id === companyId && (row.merchant_id == null || row.merchant_id === merchantId),
  );
  const governorates = options.governorates.filter((row) => row.company_id == null || row.company_id === companyId);
  const cities = options.cities.filter((row) => row.governorate_id === governorateId);
  const governorate = options.governorates.find((row) => row.id === governorateId);
  const city = options.cities.find((row) => row.id === cityId);
  const affiliate = options.affiliates.find((row) => row.id === affiliateId);

  // A changed parent invalidates the choices beneath it.
  function pickCompany(value: string) {
    setCompanyId(value);
    setMerchantId('');
    setStoreId('');
    setWarehouseId('');
    setAssignedTo('');
    setAffiliateId('');
    setLines([]);
  }

  function pickMerchant(value: string) {
    setMerchantId(value);
    setStoreId('');
    if (lines.length > 0) setLines([]);
  }

  function pickStore(value: string) {
    setStoreId(value);
    const store = options.stores.find((row) => row.id === value);
    if (store?.default_warehouse_id && !warehouseId) setWarehouseId(store.default_warehouse_id);
  }

  async function loadCustomer() {
    if (!companyId || lookupPhone.trim().length < 6) return;
    setLookupState('loading');
    const found = await findCustomer({ companyId, phone: lookupPhone });
    if (!found) {
      setLookupState('missing');
      setPhone(lookupPhone.trim());
      return;
    }
    setLookupState('found');
    setCustomerName(found.name);
    setPhone(found.phone);
    setAltPhone(found.alt_phone ?? '');
    setEmail(found.email ?? '');
    setAddress(found.address ?? '');
    const gov = options.governorates.find(
      (row) => found.governorate && [row.name_en, row.name_ar, row.code].includes(found.governorate),
    );
    setGovernorateId(gov?.id ?? '');
    const area = gov
      ? options.cities.find(
          (row) => row.governorate_id === gov.id && found.city && [row.name_en, row.name_ar].includes(found.city),
        )
      : undefined;
    setCityId(area?.id ?? '');
    setCityText(area ? '' : (found.city ?? ''));
  }

  function addHit(hit: VariantHit) {
    setLines((current) => {
      const existing = current.find((line) => line.variant_id === hit.variant_id);
      if (existing) {
        return current.map((line) =>
          line.variant_id === hit.variant_id ? { ...line, quantity: line.quantity + 1 } : line,
        );
      }
      return [
        ...current,
        {
          key: `${hit.variant_id}-${Date.now()}`,
          variant_id: hit.variant_id,
          product_id: hit.product_id,
          sku: hit.sku,
          name_en: hit.name_en,
          name_ar: hit.name_ar,
          variant_name: hit.variant_name,
          image: hit.image,
          stock: hit.stock,
          rules: hit.rules,
          quantity: 1,
          unit_price: hit.price,
          discount: 0,
        },
      ];
    });
  }

  function updateLine(key: string, patch: Partial<Line>) {
    setLines((current) => current.map((line) => (line.key === key ? { ...line, ...patch } : line)));
  }

  const hasAffiliate = affiliateId !== '';
  const previews = lines.map((line) => previewCommission(line.rules, line, hasAffiliate));
  const subtotal = lines.reduce((sum, line) => sum + line.quantity * line.unit_price, 0);
  const lineDiscounts = lines.reduce((sum, line) => sum + line.discount, 0);
  const totalDiscount = lineDiscounts + num(orderDiscount);
  const shipping = num(shippingFees);
  const commission = previews.reduce((sum, preview) => sum + preview.amount, 0);
  const grandTotal = Math.max(subtotal - totalDiscount, 0) + shipping;
  const itemCount = lines.reduce((sum, line) => sum + line.quantity, 0);

  // One summary of the commission for the affiliate panel: the first model in
  // use, and the per-item figure when every line shares it.
  const usedModels = [...new Set(previews.map((p) => p.model).filter(Boolean))];
  const perItem = previews.find((p) => p.perUnit != null)?.perUnit ?? null;
  const commissionProblems = previews
    .map((preview, index) => (preview.problem ? { preview, line: lines[index] } : null))
    .filter((row): row is NonNullable<typeof row> => row != null);

  function submit() {
    setErrors({});
    setFormError(null);
    startTransition(async () => {
      const result = await submitNewOrder({
        merchant_id: merchantId,
        store_id: storeId,
        warehouse_id: warehouseId,
        source,
        external_order_number: externalNumber,
        assigned_to: assignedTo,
        customer_name: customerName,
        customer_phone: phone,
        customer_alt_phone: altPhone,
        customer_email: email,
        governorate: governorate?.name_en ?? '',
        city: city?.name_en ?? cityText,
        address,
        address_notes: landmark,
        affiliate_id: affiliateId,
        payment_method: paymentMethod,
        payment_status: paymentStatus,
        shipping_fees: shipping,
        order_discount: num(orderDiscount),
        notes,
        items: lines.map((line) => ({
          product_id: line.product_id,
          variant_id: line.variant_id,
          sku: line.sku,
          name: line.name_en,
          variant_name: line.variant_name,
          quantity: line.quantity,
          unit_price: line.unit_price,
          discount: line.discount,
        })),
      });

      if (result.ok && result.orderId) {
        toast.success(e.created);
        router.push(`/orders/${result.orderId}`);
        return;
      }
      setErrors(result.fieldErrors ?? {});
      setFormError(result.error ?? e.fixErrors);
      toast.error(result.error ?? e.fixErrors);
    });
  }

  const money = (value: number) => `${currency} ${formatNumber(Math.round(value * 100) / 100)}`;

  return (
    <div className="space-y-5 pb-10">
      <div className="flex flex-wrap items-center justify-end gap-2">
        <ButtonLink href="/orders" variant="secondary">
          {e.cancel}
        </ButtonLink>
        <Button type="button" onClick={submit} disabled={pending}>
          {pending ? <Loader2 className="size-4 animate-spin" /> : null}
          {pending ? e.creating : e.create}
        </Button>
      </div>

      {formError ? <Notice tone="danger">{formError}</Notice> : null}

      {/* 1 — Order information */}
      <Section step={1} title={e.s1Title} hint={e.s1Hint}>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {options.ownCompanyId == null ? (
            <Field label={e.company} required error={errors.company_id}>
              <Select value={companyId} onChange={(ev) => pickCompany(ev.target.value)}>
                <option value="">{e.select}</option>
                {options.companies.map((row) => (
                  <option key={row.id} value={row.id}>
                    {localName(row)}
                  </option>
                ))}
              </Select>
            </Field>
          ) : null}
          <Field label={e.merchant} required error={errors.merchant_id}>
            <Select value={merchantId} onChange={(ev) => pickMerchant(ev.target.value)} disabled={!companyId}>
              <option value="">{e.select}</option>
              {merchants.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={e.store} required error={errors.store_id}>
            <Select value={storeId} onChange={(ev) => pickStore(ev.target.value)} disabled={!merchantId}>
              <option value="">{e.select}</option>
              {stores.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={e.warehouse} required error={errors.warehouse_id}>
            <Select value={warehouseId} onChange={(ev) => setWarehouseId(ev.target.value)} disabled={!companyId}>
              <option value="">{e.select}</option>
              {warehouses.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={e.source} required error={errors.source}>
            <Select value={source} onChange={(ev) => setSource(ev.target.value as OrderSourceValue)}>
              {ORDER_SOURCES.map((value) => (
                <option key={value} value={value}>
                  {t.orderSource[value]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={e.channelNumber} error={errors.external_order_number}>
            <Input
              value={externalNumber}
              onChange={(ev) => setExternalNumber(ev.target.value)}
              placeholder={e.channelNumberPlaceholder}
              dir="ltr"
            />
          </Field>
          <Field label={e.assignedUser} error={errors.assigned_to}>
            <Select value={assignedTo} onChange={(ev) => setAssignedTo(ev.target.value)} disabled={!companyId}>
              <option value="">{e.unassigned}</option>
              {users.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.full_name}
                  {row.id === options.currentUserId ? ` (${e.me})` : ''}
                </option>
              ))}
            </Select>
          </Field>
        </div>
      </Section>

      {/* 2 — Customer & delivery */}
      <Section
        step={2}
        title={e.s2Title}
        hint={e.s2Hint}
        aside={
          <div className="flex w-full max-w-md items-center gap-2">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-ink-subtle" />
              <Input
                value={lookupPhone}
                onChange={(ev) => setLookupPhone(ev.target.value)}
                onKeyDown={(ev) => {
                  if (ev.key === 'Enter') {
                    ev.preventDefault();
                    void loadCustomer();
                  }
                }}
                placeholder={e.searchMobile}
                className="ps-9"
                dir="ltr"
                inputMode="tel"
              />
            </div>
            <Button
              type="button"
              variant="secondary"
              onClick={() => void loadCustomer()}
              disabled={!companyId || lookupState === 'loading'}
            >
              {lookupState === 'loading' ? <Loader2 className="size-4 animate-spin" /> : <UserSearch className="size-4" />}
              {e.loadCustomer}
            </Button>
          </div>
        }
      >
        {lookupState === 'found' ? (
          <Notice tone="success">{e.customerFound}</Notice>
        ) : lookupState === 'missing' ? (
          <Notice tone="info">{e.customerNotFound}</Notice>
        ) : null}
        <div className="mt-3 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Field label={e.customerName} required error={errors.customer_name}>
            <Input value={customerName} onChange={(ev) => setCustomerName(ev.target.value)} />
          </Field>
          <Field label={e.mobile} required error={errors.customer_phone}>
            <Input value={phone} onChange={(ev) => setPhone(ev.target.value)} dir="ltr" inputMode="tel" />
          </Field>
          <Field label={e.altMobile} error={errors.customer_alt_phone}>
            <Input value={altPhone} onChange={(ev) => setAltPhone(ev.target.value)} dir="ltr" inputMode="tel" />
          </Field>
          <Field label={e.email} error={errors.customer_email}>
            <Input value={email} onChange={(ev) => setEmail(ev.target.value)} dir="ltr" type="email" />
          </Field>
          <Field label={e.governorate} required error={errors.governorate}>
            <Select
              value={governorateId}
              onChange={(ev) => {
                setGovernorateId(ev.target.value);
                setCityId('');
                setCityText('');
              }}
            >
              <option value="">{e.select}</option>
              {governorates.map((row) => (
                <option key={row.id} value={row.id}>
                  {localName(row)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={e.area} required error={errors.city}>
            {/* A governorate with no areas configured still takes free text. */}
            {governorateId && cities.length === 0 ? (
              <Input value={cityText} onChange={(ev) => setCityText(ev.target.value)} />
            ) : (
              <Select value={cityId} onChange={(ev) => setCityId(ev.target.value)} disabled={!governorateId}>
                <option value="">{e.select}</option>
                {cities.map((row) => (
                  <option key={row.id} value={row.id}>
                    {localName(row)}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label={e.address} required error={errors.address}>
            <Input value={address} onChange={(ev) => setAddress(ev.target.value)} />
          </Field>
          <Field label={e.landmark} error={errors.address_notes}>
            <Input value={landmark} onChange={(ev) => setLandmark(ev.target.value)} />
          </Field>
        </div>
      </Section>

      {/* 3 — Products & pricing */}
      <Section
        step={3}
        title={e.s3Title}
        hint={e.s3Hint}
        aside={
          <ProductSearch
            companyId={companyId}
            merchantId={merchantId}
            warehouseId={warehouseId}
            onPick={addHit}
            currency={currency}
          />
        }
      >
        {errors.items ? <p className="mb-2 text-sm text-danger">{errors.items}</p> : null}
        {!warehouseId && lines.length > 0 ? <p className="mb-2 text-xs text-ink-subtle">{e.pickWarehouseForStock}</p> : null}
        <div className="overflow-x-auto rounded-lg border border-border">
          <table className="w-full min-w-[820px] text-sm">
            <thead className="bg-surface-muted text-xs text-ink-muted">
              <tr>
                <th className="px-3 py-2 text-start font-medium">#</th>
                <th className="px-3 py-2 text-start font-medium">{e.colProduct}</th>
                <th className="px-3 py-2 text-start font-medium">{e.colVariant}</th>
                <th className="px-3 py-2 text-start font-medium">{e.colStock}</th>
                <th className="px-3 py-2 text-start font-medium">{e.colQty}</th>
                <th className="px-3 py-2 text-start font-medium">
                  {e.colPrice} ({currency})
                </th>
                <th className="px-3 py-2 text-start font-medium">
                  {e.colDiscount} ({currency})
                </th>
                <th className="px-3 py-2 text-start font-medium">
                  {e.colTotal} ({currency})
                </th>
                <th className="px-3 py-2 text-end font-medium">{e.colActions}</th>
              </tr>
            </thead>
            <tbody>
              {lines.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-3 py-8 text-center text-ink-subtle">
                    {merchantId ? e.noLines : e.pickMerchantFirst}
                  </td>
                </tr>
              ) : (
                lines.map((line, index) => {
                  const total = Math.max(line.quantity * line.unit_price - line.discount, 0);
                  const lowStock = line.stock != null && line.stock < line.quantity;
                  return (
                    <tr key={line.key} className="border-t border-border">
                      <td className="px-3 py-2 text-ink-subtle">{index + 1}</td>
                      <td className="px-3 py-2">
                        <div className="flex items-center gap-3">
                          <Thumb src={line.image} alt={localName(line)} />
                          <span className="font-medium text-ink">{localName(line)}</span>
                        </div>
                      </td>
                      <td className="px-3 py-2">
                        <div className="text-ink">{line.variant_name ?? '—'}</div>
                        <div className="text-xs text-ink-subtle" dir="ltr">
                          {e.skuLabel}: {line.sku}
                        </div>
                      </td>
                      <td className="px-3 py-2">
                        {line.stock == null ? (
                          <span className="text-ink-subtle">—</span>
                        ) : (
                          <Badge tone={lowStock ? 'danger' : 'success'}>{formatNumber(line.stock)}</Badge>
                        )}
                      </td>
                      <td className="px-3 py-2">
                        <Input
                          type="number"
                          min={1}
                          step={1}
                          value={line.quantity}
                          onChange={(ev) => updateLine(line.key, { quantity: Math.max(num(ev.target.value), 0) })}
                          className="w-20"
                        />
                      </td>
                      <td className="px-3 py-2">
                        <Input
                          type="number"
                          min={0}
                          step="0.01"
                          value={line.unit_price}
                          onChange={(ev) => updateLine(line.key, { unit_price: Math.max(num(ev.target.value), 0) })}
                          className={cn('w-28', previews[index]?.problem ? 'border-danger' : '')}
                        />
                      </td>
                      <td className="px-3 py-2">
                        <Input
                          type="number"
                          min={0}
                          step="0.01"
                          value={line.discount}
                          onChange={(ev) => updateLine(line.key, { discount: Math.max(num(ev.target.value), 0) })}
                          className="w-28"
                        />
                      </td>
                      <td className="tnum px-3 py-2 font-medium text-ink">{formatNumber(Math.round(total * 100) / 100)}</td>
                      <td className="px-3 py-2 text-end">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          aria-label={e.remove}
                          title={e.remove}
                          onClick={() => setLines((current) => current.filter((row) => row.key !== line.key))}
                        >
                          <Trash2 className="size-4" />
                        </Button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </Section>

      {/* 4 — Affiliate & commission */}
      <Section step={4} title={e.s4Title} hint={e.s4Hint}>
        <div className="grid gap-5 lg:grid-cols-2">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={e.affiliateUser} error={errors.affiliate_id}>
              <Select value={affiliateId} onChange={(ev) => setAffiliateId(ev.target.value)} disabled={!companyId}>
                <option value="">{e.noAffiliate}</option>
                {affiliates.map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.name} ({row.code})
                  </option>
                ))}
              </Select>
            </Field>
            <div>
              <span className="mb-1.5 block text-sm font-medium text-ink">{e.userType}</span>
              {affiliate ? <Badge tone="success">{e.affiliateType}</Badge> : <span className="text-sm text-ink-subtle">—</span>}
            </div>
          </div>
          <div className="rounded-lg border border-border bg-surface-muted/50 p-4">
            <div className="mb-3 flex items-center gap-1.5 text-sm font-medium text-ink">
              {e.commissionDetails}
              <span title={e.commissionNote}>
                <Info className="size-3.5 text-ink-subtle" />
              </span>
            </div>
            <div className="grid grid-cols-3 gap-3 text-sm">
              <div>
                <div className="text-xs text-ink-subtle">{e.commissionModel}</div>
                <div className="mt-1 text-ink">
                  {!hasAffiliate || usedModels.length === 0
                    ? e.modelNone
                    : usedModels.length > 1
                      ? e.modelMixed
                      : usedModels[0] === 'fixed_amount'
                        ? e.modelFixed
                        : usedModels[0] === 'percentage'
                          ? e.modelPercentage
                          : e.modelMarkup}
                </div>
              </div>
              <div>
                <div className="text-xs text-ink-subtle">{e.commissionPerItem}</div>
                <div className="tnum mt-1 text-ink">{hasAffiliate && perItem != null ? money(perItem) : '—'}</div>
              </div>
              <div>
                <div className="text-xs text-ink-subtle">{e.commissionTotal}</div>
                <div className="tnum mt-1 font-semibold text-ink">{hasAffiliate ? money(commission) : '—'}</div>
              </div>
            </div>
            {commissionProblems.length > 0 ? (
              <ul className="mt-3 space-y-1 text-xs text-danger">
                {commissionProblems.map(({ preview, line }) => (
                  <li key={line.key}>
                    {localName(line)}:{' '}
                    {(preview.problem!.kind === 'above_max'
                      ? e.aboveMax
                      : preview.problem!.kind === 'below_min'
                        ? e.belowMin
                        : e.fixedPrice
                    ).replace('{amount}', money(preview.problem!.limit))}
                  </li>
                ))}
              </ul>
            ) : null}
            <p className="mt-3 text-xs text-ink-subtle">{e.commissionNote}</p>
          </div>
        </div>
      </Section>

      {/* 5 — Payment & totals */}
      <div className="grid gap-5 lg:grid-cols-[1fr_320px]">
        <Section step={5} title={e.s5Title} hint={e.s5Hint}>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Field label={e.paymentMethod} required error={errors.payment_method}>
              <Select value={paymentMethod} onChange={(ev) => setPaymentMethod(ev.target.value as PaymentMethodValue)}>
                {PAYMENT_METHODS.map((value) => (
                  <option key={value} value={value}>
                    {t.paymentMethod[value]}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label={e.paymentStatus} required error={errors.payment_status}>
              <Select value={paymentStatus} onChange={(ev) => setPaymentStatus(ev.target.value as PaymentStatusValue)}>
                {PAYMENT_STATUSES.map((value) => (
                  <option key={value} value={value}>
                    {t.paymentStatus[value]}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label={`${e.shippingFees} (${currency})`} error={errors.shipping_fees}>
              <Input type="number" min={0} step="0.01" value={shippingFees} onChange={(ev) => setShippingFees(ev.target.value)} />
            </Field>
            <Field label={`${e.orderDiscount} (${currency})`} error={errors.order_discount}>
              <Input type="number" min={0} step="0.01" value={orderDiscount} onChange={(ev) => setOrderDiscount(ev.target.value)} />
            </Field>
            <div className="sm:col-span-2">
              <Field label={e.orderNotes} error={errors.notes}>
                <Textarea value={notes} onChange={(ev) => setNotes(ev.target.value)} placeholder={e.notesPlaceholder} className="min-h-10" rows={2} />
              </Field>
            </div>
          </div>
        </Section>

        <Card className="h-fit p-4">
          <h3 className="mb-3 text-sm font-semibold text-ink">{e.summary}</h3>
          <dl className="space-y-2 text-sm">
            <SummaryRow label={`${e.subtotal} (${e.itemsCount.replace('{n}', formatNumber(itemCount))})`} value={money(subtotal)} />
            <SummaryRow label={e.discount} value={`- ${money(totalDiscount)}`} />
            <SummaryRow label={e.shipping} value={money(shipping)} />
            <SummaryRow
              label={e.commission}
              value={hasAffiliate ? `- ${money(commission)}` : '—'}
              className="text-info"
              hint={e.commissionSummaryHint}
            />
          </dl>
          <div className="mt-4 flex items-center justify-between rounded-lg bg-brand/10 px-3 py-3">
            <span className="text-sm font-semibold text-brand">{e.grandTotal}</span>
            <span className="tnum text-lg font-bold text-brand">{money(grandTotal)}</span>
          </div>
        </Card>
      </div>
    </div>
  );
}

function Section({
  step,
  title,
  hint,
  aside,
  children,
}: {
  step: number;
  title: string;
  hint: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Card className="p-5">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-brand text-sm font-semibold text-brand-contrast">
            {step}
          </span>
          <div>
            <h2 className="text-base font-semibold text-ink">{title}</h2>
            <p className="text-xs text-ink-muted">{hint}</p>
          </div>
        </div>
        {aside}
      </div>
      {children}
    </Card>
  );
}

function SummaryRow({ label, value, className, hint }: { label: string; value: string; className?: string; hint?: string }) {
  return (
    <div className="flex items-center justify-between gap-3" title={hint}>
      <dt className="text-ink-muted">{label}</dt>
      <dd className={cn('tnum font-medium text-ink', className)}>{value}</dd>
    </div>
  );
}

function Thumb({ src, alt }: { src: string | null; alt: string }) {
  const [broken, setBroken] = useState(false);
  if (!src || broken) {
    return (
      <span className="flex size-10 shrink-0 items-center justify-center rounded-md border border-border bg-surface-muted text-ink-subtle">
        <ImageIcon className="size-4" />
      </span>
    );
  }
  return (
    // Catalog images live on arbitrary merchant hosts, so next/image's host
    // allow-list does not fit; a plain thumbnail is enough here.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt={alt}
      onError={() => setBroken(true)}
      className="size-10 shrink-0 rounded-md border border-border object-cover"
    />
  );
}

function ProductSearch({
  companyId,
  merchantId,
  warehouseId,
  onPick,
  currency,
}: {
  companyId: string;
  merchantId: string;
  warehouseId: string;
  onPick: (hit: VariantHit) => void;
  currency: string;
}) {
  const { t, locale, formatNumber } = useI18n();
  const e = t.orderEntry;
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<VariantHit[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const disabled = !companyId || !merchantId;

  useEffect(() => {
    const term = query.trim();
    if (disabled || term.length < 2) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      setLoading(true);
      const found = await searchProducts({ companyId, merchantId, warehouseId: warehouseId || null, query: term });
      if (!cancelled) {
        setHits(found);
        setOpen(true);
        setLoading(false);
      }
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, companyId, merchantId, warehouseId, disabled]);

  useEffect(() => {
    function onDocClick(event: MouseEvent) {
      if (boxRef.current && !boxRef.current.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const visible = useMemo(() => (query.trim().length >= 2 ? hits : []), [hits, query]);

  return (
    <div ref={boxRef} className="relative flex w-full max-w-lg items-center gap-2">
      <div className="relative flex-1">
        <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-ink-subtle" />
        <Input
          ref={inputRef}
          value={query}
          onChange={(ev) => setQuery(ev.target.value)}
          onFocus={() => setOpen(true)}
          placeholder={disabled ? e.pickMerchantFirst : e.searchProduct}
          disabled={disabled}
          className="ps-9 pe-8"
        />
        {loading ? (
          <Loader2 className="absolute end-3 top-1/2 size-4 -translate-y-1/2 animate-spin text-ink-subtle" />
        ) : query ? (
          <button
            type="button"
            className="absolute end-2 top-1/2 -translate-y-1/2 rounded p-1 text-ink-subtle hover:text-ink"
            onClick={() => {
              setQuery('');
              setHits([]);
            }}
            aria-label={e.clear}
          >
            <X className="size-3.5" />
          </button>
        ) : null}
        {open && visible.length > 0 ? (
          <ul className="absolute inset-x-0 top-full z-20 mt-1 max-h-80 overflow-auto rounded-lg border border-border bg-surface shadow-lg">
            {visible.map((hit) => (
              <li key={hit.variant_id}>
                <button
                  type="button"
                  onClick={() => {
                    onPick(hit);
                    setOpen(false);
                    setQuery('');
                    setHits([]);
                    inputRef.current?.focus();
                  }}
                  className="flex w-full items-center gap-3 px-3 py-2 text-start hover:bg-surface-muted"
                >
                  <Thumb src={hit.image} alt={hit.name_en} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-ink">
                      {locale === 'ar' ? hit.name_ar : hit.name_en}
                      {hit.variant_name ? ` — ${hit.variant_name}` : ''}
                    </span>
                    <span className="block text-xs text-ink-subtle" dir="ltr">
                      {hit.sku}
                      {hit.barcode ? ` · ${hit.barcode}` : ''}
                    </span>
                  </span>
                  <span className="text-end text-xs">
                    <span className="tnum block font-medium text-ink">
                      {currency} {formatNumber(hit.price)}
                    </span>
                    {hit.stock != null ? (
                      <span className={cn('block', hit.stock > 0 ? 'text-success' : 'text-danger')}>
                        {e.colStock}: {formatNumber(hit.stock)}
                      </span>
                    ) : null}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : open && !loading && query.trim().length >= 2 && hits.length === 0 ? (
          <div className="absolute inset-x-0 top-full z-20 mt-1 rounded-lg border border-border bg-surface px-3 py-3 text-sm text-ink-subtle shadow-lg">
            {e.noResults}
          </div>
        ) : null}
      </div>
      <Button type="button" variant="secondary" onClick={() => inputRef.current?.focus()} disabled={disabled}>
        <Plus className="size-4" />
        {e.addProduct}
      </Button>
    </div>
  );
}
