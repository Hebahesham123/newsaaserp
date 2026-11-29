import { NextResponse, type NextRequest } from 'next/server';
import { createAdminSupabase } from '@/lib/supabase/server';
import { runSync } from '@/lib/channels/sync';
import { safeCompare } from '@/lib/channels/crypto';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/**
 * Scheduled order pull — the safety net behind webhooks (§2.4.4).
 *
 * Call every 10–15 minutes from Vercel Cron, Supabase pg_cron, or any uptime
 * pinger:  GET /api/cron/sync  with header  Authorization: Bearer <CRON_SECRET>
 *
 * Pulls orders updated since each store's last sync for every connected,
 * sync-enabled store on a real provider. Ingestion is idempotent, so overlap
 * with webhooks is harmless.
 */
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  const provided = (request.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (!secret || !provided || !safeCompare(provided, secret)) {
    return NextResponse.json({ ok: false }, { status: 401 });
  }

  const admin = createAdminSupabase();
  const { data: stores, error } = await admin
    .from('stores')
    .select('id, last_sync_at')
    .in('status', ['connected', 'active'])
    .eq('sync_enabled', true)
    .neq('provider', 'mock')
    .is('archived_at', null);

  if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 500 });

  const results = [];
  for (const store of stores ?? []) {
    // Re-read a 10-minute overlap so an order updated mid-run is not missed.
    const since = store.last_sync_at
      ? new Date(new Date(store.last_sync_at).getTime() - 10 * 60_000).toISOString()
      : new Date(Date.now() - 3 * 24 * 3600_000).toISOString();
    try {
      const run = await runSync({ storeId: store.id, entity: 'orders', trigger: 'scheduled', updatedSince: since });
      results.push({ storeId: store.id, status: run.status, received: run.received, failed: run.failed });
    } catch (runError) {
      results.push({ storeId: store.id, status: 'failed', error: runError instanceof Error ? runError.message : String(runError) });
    }
  }

  return NextResponse.json({ ok: true, stores: results.length, results });
}
