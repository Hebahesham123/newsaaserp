-- =============================================================================
-- 0035 — EasyOrders sales channel
--
-- EasyOrders (easy-orders.net) is a hosted storefront widely used in Egypt.
-- Its public API authenticates with an `Api-Key` header and posts webhooks
-- carrying a plain `secret` header. This migration only widens the lists of
-- allowed values; the adapter lives in src/lib/channels/easyorders.
--
-- Safe to run more than once.
-- =============================================================================

alter type public.channel_platform add value if not exists 'easyorders';
alter type public.order_source     add value if not exists 'easyorders';

alter table public.stores drop constraint if exists stores_provider_check;
alter table public.stores
  add constraint stores_provider_check
  check (provider in ('mock', 'shopify', 'woocommerce', 'amazon', 'noon', 'custom', 'easyorders'));
