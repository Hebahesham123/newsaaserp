import 'server-only';

import { createAdminSupabase } from '@/lib/supabase/server';
import { resolveChannel } from './registry';

/**
 * After a local lifecycle change (confirm / cancel / release), tell the
 * storefront the order came from. Never throws: a storefront outage must not
 * undo an agent's confirmation. Failures are written to the sync log so they
 * show on the store's sync history and on /sync-log.
 */
export async function pushStatusToChannel(orderIds: string[], localStatus: string): Promise<void> {
  if (orderIds.length === 0) return;
  const admin = createAdminSupabase();

  const { data: orders } = await admin
    .from('orders')
    .select('id, company_id, store_id, external_id')
    .in('id', orderIds)
    .not('external_id', 'is', null)
    .not('store_id', 'is', null);

  for (const order of orders ?? []) {
    if (!order.store_id || !order.external_id) continue;
    try {
      const { adapter, context } = await resolveChannel(order.store_id);
      if (!adapter.pushLocalStatus) continue;
      await adapter.pushLocalStatus(context, order.external_id, localStatus);
    } catch (error) {
      await admin.from('sync_log').insert({
        company_id: order.company_id,
        store_id: order.store_id,
        entity: 'fulfillment_status',
        trigger_source: 'manual',
        status: 'failed',
        records_received: 1,
        records_failed: 1,
        error_details: [
          {
            message: error instanceof Error ? error.message : String(error),
            externalId: order.external_id,
            localStatus,
          },
        ],
        finished_at: new Date().toISOString(),
      });
    }
  }
}
