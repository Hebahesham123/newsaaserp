import { requirePermission } from '@/lib/auth/session';
import { getDictionary } from '@/i18n/server';
import { createServerSupabase } from '@/lib/supabase/server';
import { Breadcrumb, PageHeader } from '@/components/ui';
import { NewOrderForm, type NewOrderOptions } from './new-order-form';

/**
 * §4.4 Create New Order — the sectioned manual-entry screen.
 *
 * Every option list is loaded here and narrowed in the browser as the person
 * picks a company, merchant and store, so the dependent dropdowns respond
 * instantly. RLS already limits each list to what the viewer may see.
 */
export default async function NewOrderPage() {
  const session = await requirePermission('orders.create');
  const t = await getDictionary();
  const supabase = await createServerSupabase();
  const ownCompany = session.profile.company_id;

  // A company user's lists are already confined to their company by RLS; a
  // platform admin's span every client and are narrowed once a company is
  // picked on the form.
  const [companies, merchants, stores, warehouses, users, affiliates, governorates, cities] = await Promise.all([
    ownCompany
      ? Promise.resolve({ data: [] as { id: string; name_en: string; name_ar: string; base_currency: string }[] })
      : supabase.from('companies').select('id, name_en, name_ar, base_currency').is('archived_at', null).order('name_en'),
    supabase.from('merchants').select('id, name, company_id').is('archived_at', null).order('name'),
    supabase.from('stores').select('id, name, merchant_id, company_id, default_warehouse_id, platform').is('archived_at', null).order('name'),
    supabase.from('warehouses').select('id, name, company_id, dedicated_merchant_id').is('archived_at', null).eq('is_active', true).order('name'),
    supabase.from('app_users').select('id, full_name, company_id, user_type').is('archived_at', null).eq('status', 'active').order('full_name'),
    supabase.from('affiliates').select('id, name, code, company_id, merchant_id').is('archived_at', null).eq('status', 'active').order('name'),
    supabase.from('governorates').select('id, code, name_en, name_ar, company_id').eq('is_active', true).order('sort_order'),
    supabase.from('cities').select('id, governorate_id, name_en, name_ar').eq('is_active', true).order('sort_order'),
  ]);

  const options: NewOrderOptions = {
    ownCompanyId: ownCompany,
    ownCurrency: session.company?.base_currency ?? 'EGP',
    companies: (companies.data ?? []).map((row) => ({ id: row.id, name_en: row.name_en, name_ar: row.name_ar, currency: row.base_currency })),
    merchants: merchants.data ?? [],
    stores: stores.data ?? [],
    warehouses: warehouses.data ?? [],
    users: (users.data ?? []).filter((row) => row.company_id != null) as NewOrderOptions['users'],
    affiliates: affiliates.data ?? [],
    governorates: governorates.data ?? [],
    cities: cities.data ?? [],
    currentUserId: session.profile.id,
  };

  return (
    <>
      <PageHeader
        breadcrumb={<Breadcrumb items={[{ label: t.nav.orders, href: '/orders' }, { label: t.orderEntry.title }]} />}
        title={t.orderEntry.title}
        subtitle={t.orderEntry.subtitle}
      />
      <NewOrderForm options={options} />
    </>
  );
}
