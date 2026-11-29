-- =============================================================================
-- CLEAN TEST DATA — keep company ROMA, delete everything else
--
-- Run in the Supabase SQL editor (project "Green groove").
-- TAKE A BACKUP FIRST: Database → Backups, or run `supabase db dump`.
--
-- STEP 1 — PREVIEW. Run only the block marked STEP 1. It changes nothing and
--          lists what will be deleted.
-- STEP 2 — CLEANUP. Run the block marked STEP 2. It is one transaction: if
--          anything fails, nothing is deleted.
--
-- What STAYS
--   * Company ROMA, with its settings: roles and their permissions,
--     cancellation reasons, message templates, return reasons, expense
--     categories, ticket types, governorates and cities, plan and
--     subscription, couriers and zones, departments, teams, shifts, KPI and
--     report definitions, catalog taxonomy (brands, categories, units,
--     attributes, collections, suppliers).
--   * Platform owner accounts (is_platform_admin) and their logins.
--   * Global reference data: permissions, role templates, plans, features.
--
-- What is DELETED
--   * Every other company, with all of its data.
--   * In ROMA: merchants, stores (and their saved credentials), warehouses,
--     products, customers, orders, calls, messages, stock, warehouse tasks,
--     shipments, returns, COD, finance records, tickets, imports, logs.
--   * Every user and login except the platform owner.
-- =============================================================================


-- =============================================================================
-- STEP 1 — PREVIEW (read only)
-- =============================================================================
select 'company to keep' as what, code, name_en, id::text
from public.companies where upper(code) = 'ROMA'
union all
select 'company to DELETE', code, name_en, id::text
from public.companies where upper(code) <> 'ROMA'
union all
select 'login to keep', email, full_name, id::text
from public.app_users where is_platform_admin
union all
select 'users to DELETE', count(*)::text, null, null
from public.app_users where not is_platform_admin
union all
select 'orders to DELETE', count(*)::text, null, null from public.orders
union all
select 'products to DELETE', count(*)::text, null, null from public.products
union all
select 'customers to DELETE', count(*)::text, null, null from public.customers
union all
select 'stores to DELETE', count(*)::text, null, null from public.stores
union all
select 'merchants to DELETE', count(*)::text, null, null from public.merchants;


-- =============================================================================
-- STEP 2 — CLEANUP
-- =============================================================================
begin;

-- Refuse to run if ROMA is missing or no platform owner would be left.
do $$
begin
  if (select count(*) from public.companies where upper(code) = 'ROMA') <> 1 then
    raise exception 'Expected exactly one company with code ROMA. Nothing was deleted.';
  end if;
  if not exists (select 1 from public.app_users where is_platform_admin) then
    raise exception 'No platform admin account exists; you would be locked out. Nothing was deleted.';
  end if;
end $$;

-- Disable triggers for this transaction only: the "never delete" guards on
-- orders, the inventory ledger and invoices, and the audit triggers, would
-- otherwise refuse or log every row. Foreign keys are re-checked by hand below.
set local session_replication_role = replica;

do $$
declare
  v_keep    uuid := (select id from public.companies where upper(code) = 'ROMA');
  -- ROMA tables whose rows are configuration and stay.
  v_config  text[] := array[
    'roles', 'cancellation_reasons', 'message_templates', 'return_reasons',
    'expense_categories', 'ticket_types', 'governorates', 'cities',
    'company_entitlements', 'company_subscriptions', 'delay_rules',
    'packing_materials', 'units_of_measure', 'kpi_definitions',
    'report_definitions', 'couriers', 'courier_zones', 'departments', 'teams',
    'shifts', 'brands', 'categories', 'collections', 'product_attributes',
    'suppliers'
  ];
  r         record;
  n         bigint;
  total     bigint;
  v_where   text;
  v_join    text;
  v_set     text;
begin
  -- 1. Rows that belong to any company.
  for r in
    select c.table_name
    from information_schema.columns c
    join information_schema.tables t
      on t.table_schema = c.table_schema and t.table_name = c.table_name
    where c.table_schema = 'public'
      and c.column_name = 'company_id'
      and t.table_type = 'BASE TABLE'
  loop
    if r.table_name = any (v_config) then
      -- Configuration: keep ROMA's rows and global (null) rows.
      execute format('delete from public.%I where company_id is not null and company_id <> $1', r.table_name)
        using v_keep;
    elsif r.table_name = 'app_users' then
      execute 'delete from public.app_users where not is_platform_admin';
    else
      -- Everything else: delete it all, ROMA's included.
      execute format('delete from public.%I where company_id is not null', r.table_name);
    end if;
  end loop;

  delete from public.companies where id <> v_keep;
  delete from public.audit_log;
  delete from public.login_attempts;
  delete from public.notifications;

  -- 2. Child rows whose parent is gone (team_members, user_roles,
  --    role_permissions of deleted roles, …). Follows each foreign key's own
  --    rule: SET NULL / SET DEFAULT columns are cleared, all others deleted.
  --    Repeats until a full pass changes nothing.
  loop
    total := 0;
    for r in
      select
        c.conrelid::regclass  as child,
        c.confrelid::regclass as parent,
        c.confdeltype         as on_delete,
        array(select a.attname from unnest(c.conkey) with ordinality k(attnum, ord)
              join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.attnum
              order by k.ord) as ccols,
        array(select a.attname from unnest(c.confkey) with ordinality k(attnum, ord)
              join pg_attribute a on a.attrelid = c.confrelid and a.attnum = k.attnum
              order by k.ord) as pcols
      from pg_constraint c
      join pg_namespace ns on ns.oid = c.connamespace
      where c.contype = 'f' and ns.nspname = 'public'
    loop
      select string_agg(format('ch.%I is not null', col), ' and ') into v_where from unnest(r.ccols) col;
      select string_agg(format('p.%I = ch.%I', r.pcols[i], r.ccols[i]), ' and ')
        into v_join from generate_subscripts(r.ccols, 1) i;

      if r.on_delete in ('n', 'd') then
        select string_agg(format('%I = null', col), ', ') into v_set from unnest(r.ccols) col;
        execute format(
          'update %s ch set %s where %s and not exists (select 1 from %s p where %s)',
          r.child, v_set, v_where, r.parent, v_join);
      else
        execute format(
          'delete from %s ch where %s and not exists (select 1 from %s p where %s)',
          r.child, v_where, r.parent, v_join);
      end if;

      get diagnostics n = row_count;
      total := total + n;
    end loop;
    exit when total = 0;
  end loop;
end $$;

set local session_replication_role = origin;

-- 3. Sign-in accounts with no remaining user record (demo staff and ROMA
--    test users). Runs with triggers back on so Supabase removes their
--    sessions and identities too.
delete from auth.users u
where not exists (select 1 from public.app_users a where a.auth_user_id = u.id);

commit;

-- Afterwards: re-run STEP 1. You should see only ROMA, your login, and zeros.
