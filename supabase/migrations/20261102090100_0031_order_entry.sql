-- =============================================================================
-- 0031 — Manual order entry and bulk import: one order, one transaction
--
-- The sectioned "Create New Order" screen and the import wizard both create an
-- order together with its lines. Done as two client calls, a line the database
-- refuses (a selling price outside the commission band, a missing variant)
-- would leave an order with no products behind -- and orders can never be
-- deleted (§4.15 rule 2), so that half-order would stay forever.
--
-- This function does both inserts in one transaction. It is SECURITY INVOKER:
-- RLS, the order triggers and the commission engine (0027) all apply exactly as
-- they would to a direct insert. It adds atomicity, not privilege.
-- =============================================================================

create or replace function public.create_order_with_items(p_order jsonb, p_items jsonb)
returns uuid
language plpgsql
security invoker
set search_path = public, app, pg_temp
as $$
declare
  v_id      uuid;
  v_company uuid := (p_order->>'company_id')::uuid;
begin
  if not app.has_perm('orders.create') then
    raise exception 'Creating an order requires the orders.create permission'
      using errcode = 'insufficient_privilege';
  end if;

  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'An order needs at least one product'
      using errcode = 'check_violation';
  end if;

  insert into public.orders (
    company_id, merchant_id, store_id, warehouse_id, customer_id,
    source, external_order_number, order_date, status,
    customer_name, customer_phone, customer_alt_phone, customer_email,
    governorate, city, address, address_notes, maps_url,
    payment_method, payment_status, currency, shipping_fees,
    notes, internal_notes,
    affiliate_id, affiliate_ref,
    assigned_to, assigned_at, assigned_by, assignment_method,
    created_by
  )
  values (
    v_company,
    (p_order->>'merchant_id')::uuid,
    nullif(p_order->>'store_id', '')::uuid,
    nullif(p_order->>'warehouse_id', '')::uuid,
    nullif(p_order->>'customer_id', '')::uuid,
    coalesce(nullif(p_order->>'source', ''), 'manual')::public.order_source,
    nullif(p_order->>'external_order_number', ''),
    coalesce(nullif(p_order->>'order_date', '')::timestamptz, now()),
    coalesce(nullif(p_order->>'status', ''), 'pending_review')::public.order_status,
    p_order->>'customer_name',
    p_order->>'customer_phone',
    nullif(p_order->>'customer_alt_phone', ''),
    nullif(p_order->>'customer_email', ''),
    nullif(p_order->>'governorate', ''),
    nullif(p_order->>'city', ''),
    nullif(p_order->>'address', ''),
    nullif(p_order->>'address_notes', ''),
    nullif(p_order->>'maps_url', ''),
    coalesce(nullif(p_order->>'payment_method', ''), 'cod')::public.payment_method,
    coalesce(nullif(p_order->>'payment_status', ''), 'pending')::public.order_payment_status,
    coalesce(nullif(p_order->>'currency', ''), 'EGP'),
    coalesce(nullif(p_order->>'shipping_fees', '')::numeric, 0),
    nullif(p_order->>'notes', ''),
    nullif(p_order->>'internal_notes', ''),
    nullif(p_order->>'affiliate_id', '')::uuid,
    nullif(p_order->>'affiliate_ref', ''),
    nullif(p_order->>'assigned_to', '')::uuid,
    case when nullif(p_order->>'assigned_to', '') is not null then now() end,
    case when nullif(p_order->>'assigned_to', '') is not null then app.uid() end,
    case when nullif(p_order->>'assigned_to', '') is not null then 'manual'::public.assignment_method end,
    app.uid()
  )
  returning id into v_id;

  -- Lines go in after the order exists, so the commission trigger can read the
  -- order's affiliate and the totals trigger re-totals it line by line.
  insert into public.order_items (
    order_id, company_id, product_id, variant_id, sku, name, variant_name,
    quantity, unit_price, discount, position, notes
  )
  select
    v_id,
    v_company,
    nullif(e.item->>'product_id', '')::uuid,
    nullif(e.item->>'variant_id', '')::uuid,
    nullif(e.item->>'sku', ''),
    e.item->>'name',
    nullif(e.item->>'variant_name', ''),
    (e.item->>'quantity')::numeric,
    (e.item->>'unit_price')::numeric,
    coalesce(nullif(e.item->>'discount', '')::numeric, 0),
    (e.ord - 1)::integer,
    nullif(e.item->>'notes', '')
  from jsonb_array_elements(p_items) with ordinality as e(item, ord);

  return v_id;
end;
$$;

comment on function public.create_order_with_items(jsonb, jsonb) is
  'Creates an order and its lines in one transaction. Security invoker: RLS, order rules and the commission engine apply as for a direct insert.';

grant execute on function public.create_order_with_items(jsonb, jsonb) to authenticated;
