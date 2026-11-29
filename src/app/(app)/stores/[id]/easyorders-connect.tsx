'use client';

import { useI18n } from '@/i18n/provider';
import { EntityForm } from '@/components/form/entity-form';
import { connectEasyOrders } from '../actions';

/** "Connect EasyOrders" dialog on the store page. */
export function EasyOrdersConnect({ storeId, connected }: { storeId: string; connected: boolean }) {
  const { locale } = useI18n();
  const ar = locale === 'ar';

  return (
    <EntityForm
      action={connectEasyOrders}
      title={ar ? 'ربط EasyOrders' : 'Connect EasyOrders'}
      description={
        ar
          ? 'من لوحة EasyOrders: الإعدادات ← Public API ← Create New API Key. امنح المفتاح صلاحيات orders:read و orders:update و products:read.'
          : 'In EasyOrders: Settings → Public API → Create New API Key. Give the key orders:read, orders:update and products:read.'
      }
      trigger={connected ? (ar ? 'تحديث بيانات EasyOrders' : 'Update EasyOrders keys') : ar ? 'ربط EasyOrders' : 'Connect EasyOrders'}
      triggerIcon={connected ? 'pencil' : 'plus'}
      triggerVariant={connected ? 'ghost' : 'primary'}
      submitLabel={ar ? 'حفظ واختبار الاتصال' : 'Save & test connection'}
      fields={[
        { kind: 'hidden', name: 'id', value: storeId },
        {
          kind: 'text',
          name: 'api_key',
          type: 'password',
          label: 'API Key',
          dir: 'ltr',
          full: true,
          required: !connected,
          hint: connected
            ? ar ? 'اتركه فارغًا للإبقاء على المفتاح الحالي.' : 'Leave blank to keep the current key.'
            : undefined,
        },
        {
          kind: 'text',
          name: 'webhook_secret',
          type: 'password',
          label: ar ? 'Webhook secret (اختياري)' : 'Webhook secret (optional)',
          dir: 'ltr',
          full: true,
          hint: ar
            ? 'يظهر بعد إنشاء Webhook في EasyOrders بالرابط الموضح في صفحة المتجر. بدونه تُرفض الطلبات اللحظية ويعمل السحب اليدوي فقط.'
            : 'Shown after you create a webhook in EasyOrders pointing at the URL on this page. Without it, real-time orders are refused and only manual sync works.',
        },
        {
          kind: 'text',
          name: 'easyorders_store_id',
          label: ar ? 'معرّف متجر EasyOrders (اختياري)' : 'EasyOrders store ID (optional)',
          dir: 'ltr',
          full: true,
          hint: ar ? 'يُستخدم لإضافة ملاحظات على الطلب في EasyOrders.' : 'Used when adding notes to orders on EasyOrders.',
        },
      ]}
    />
  );
}
