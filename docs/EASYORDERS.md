# Connecting EasyOrders (ربط EasyOrders)

Green ERP pulls orders from an EasyOrders storefront in two ways:

1. **Webhooks (real time).** EasyOrders posts every new order, and every status change, to Green ERP.
2. **Pull sync (backup).** The *Sync now* button, or the scheduled job at `/api/cron/sync`, fetches orders
   through the EasyOrders public API. Both write through the same idempotent path, so the same
   order is never created twice.

When an agent **confirms**, **cancels** or **releases an order to the warehouse** in Green ERP, the status is
pushed back to EasyOrders (`confirmed`, `canceled`, `processing`). When it ships, the adapter can set
`in_delivery` and add a note with the tracking number.

---

## One-time setup

### 0. Apply the migration

Run `supabase/migrations/20261129090000_0035_easyorders_channel.sql` and `20261129090100_0036_security_hardening.sql` (either `npm run db:push`, or paste it
into the Supabase SQL editor). The first adds `easyorders` as a platform, order source and provider; the second closes the security holes listed in `docs/REVIEW-2026-11.md`.

Make sure `CREDENTIAL_ENCRYPTION_KEY` is set in `.env.local` (`npm run gen:key`). The key encrypts the API key
before it is saved.

### 1. Create an API key in EasyOrders

EasyOrders dashboard → **Settings → Public API → Create New API Key**.
Give it these permissions: `orders:read`, `orders:update`, `products:read`.
Copy the key straight away: EasyOrders shows it only once.

### 2. Create the store in Green ERP

**Stores → New store**. Set **Platform = EasyOrders**, pick the merchant, currency `EGP`, and set
*Order import method* to `webhook`.

### 3. Connect it

Open the store → **Connect EasyOrders** → paste the API key → **Save & test connection**.
If the key works, the store becomes **Connected**. If it fails, the reason is shown on the store page.

### 4. Register the webhook

On the store page, copy the **Webhook endpoint** URL. It looks like this:

```
https://<your-erp-domain>/api/webhooks/easyorders/<storeId>
```

EasyOrders → **Public API → Webhooks → Create Webhook** → paste the URL → save.
EasyOrders then shows a **secret**. Back in Green ERP, open **Connect EasyOrders** again, leave the API key
blank (the stored key is kept), paste the secret, and save.

> The webhook URL must be publicly reachable over HTTPS. `localhost` will not work. To test locally, expose
> port 3000 with a tunnel (for example `ngrok http 3000` or `cloudflared tunnel`) and use that URL. In
> production, use your Vercel domain.

### 5. Import existing orders

Press **Sync now** on the store page. The first run pulls the order history, 50 per page. EasyOrders allows
40 requests a minute, and the adapter waits and retries automatically when it hits that limit.

### 6. (Recommended) Schedule the backup pull

Set `CRON_SECRET` in your environment, then call this every 10–15 minutes:

```
GET https://<your-erp-domain>/api/cron/sync
Authorization: Bearer <CRON_SECRET>
```

On Vercel, add it to `vercel.json` → `crons`. Any uptime pinger that can send a header also works.

### 7. Map products

Orders arrive even if their products are not mapped yet. Those lines show on **Products → Unmapped**. Map each
EasyOrders variant (or product, when it has no variants) to a catalog variant once. Every later order then
links to stock and cost automatically.

---

## Testing with real data

1. Place a test order on the EasyOrders storefront.
2. It should appear in **Orders** with source *EasyOrders* and status *Imported* within seconds.
3. **Sync log** shows a `webhook` run with status `success`.
4. Confirm it in Green ERP. EasyOrders should then show it as `confirmed`.

If nothing arrives:

| Symptom (Sync log / store page) | Cause |
|---|---|
| No webhook run at all | The webhook URL in EasyOrders is wrong or not public |
| `401 Webhook secret does not match` | The secret was not saved, or it was copied with extra characters |
| `No webhook secret is stored` | Step 4 was not finished |
| `EasyOrders rejected the API key` | The key is wrong or lacks `orders:read` |
| Order has lines with no product | Map the product (step 7) |

---

## Status mapping

| EasyOrders | Green ERP |
|---|---|
| `pending` (new order) | Imported → confirmation queue |
| `canceled` | Flagged *Pending review* (while still in intake) |
| `paid` / `delivered` | Payment status *Paid* |
| `refunded` | Payment status *Refunded* |

| Green ERP action | Pushed to EasyOrders |
|---|---|
| Confirm | `confirmed` |
| Cancel (with reason) | `canceled` |
| Release to warehouse | `processing` |
| Shipped (fulfilment push) | `in_delivery` + a note with the tracking number |

Files: `src/lib/channels/easyorders/adapter.ts`, `mapping.ts`, `src/lib/channels/status-push.ts`,
`src/app/api/cron/sync/route.ts`.
