import { requirePermission } from '@/lib/auth/session';
import { getDictionary, getLocale } from '@/i18n/server';
import { createServerSupabase } from '@/lib/supabase/server';
import { Breadcrumb, PageHeader } from '@/components/ui';
import { PRODUCT_IMPORT_COLUMNS } from '@/lib/products/import-columns';
import { ProductImportWizard } from './wizard';

/** Product Import — template, upload, review, import. */
export default async function ProductImportPage() {
  const session = await requirePermission('products.import');
  const t = await getDictionary();
  const locale = await getLocale();
  const supabase = await createServerSupabase();

  const { data: companies } = session.profile.company_id
    ? { data: [] as { id: string; name_en: string; name_ar: string }[] }
    : await supabase.from('companies').select('id, name_en, name_ar').is('archived_at', null).order('name_en');

  return (
    <>
      <PageHeader
        breadcrumb={<Breadcrumb items={[{ label: t.nav.products, href: '/products' }, { label: t.productImport.title }]} />}
        title={t.productImport.title}
        subtitle={t.productImport.subtitle}
      />
      <ProductImportWizard
        companies={(companies ?? []).map((row) => ({ id: row.id, name: locale === 'ar' ? row.name_ar : row.name_en }))}
        columns={PRODUCT_IMPORT_COLUMNS.map((column) => ({
          header: locale === 'ar' ? column.headerAr : column.header,
          required: column.required,
          note: column.note,
        }))}
        fieldHeaders={Object.fromEntries(
          PRODUCT_IMPORT_COLUMNS.map((column) => [column.key, locale === 'ar' ? column.headerAr : column.header]),
        )}
      />
    </>
  );
}
