-- =============================================================================
-- 0036 — Security hardening (found during the pre-integration review)
--
--  1. A user could update their own app_users row without column limits —
--     including is_platform_admin, company_id and status — and so make
--     themselves platform admin or move into another tenant.
--  2. user_roles_write checked the target user's company but not the role's,
--     so anyone with users.assign_roles could assign the super_admin template.
--  3. A company admin with roles.manage could add platform-only permissions
--     (plans.manage, entitlements.manage, subscriptions.manage …) to a company
--     role, then reprice global plans or put their own company on any plan.
--  4. orders_update was `for all`, so it also acted as an INSERT and DELETE
--     policy, bypassing orders.create and the merchant scope.
--
-- Restrictive policies are ANDed with the existing permissive ones, so the
-- original policies keep working; these only remove what they let through.
--
-- Safe to run more than once.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. app_users: protected columns
-- -----------------------------------------------------------------------------
-- Only direct writes from a signed-in client (current_user = 'authenticated')
-- are checked. SECURITY DEFINER functions (invite claim, login recording) and
-- the service role run as their owner and are unaffected.
create or replace function app.guard_app_user_columns()
returns trigger
language plpgsql
set search_path = public, app, pg_temp
as $$
begin
  if current_user <> 'authenticated' or app.is_platform_admin() then
    return new;
  end if;

  if new.is_platform_admin is distinct from old.is_platform_admin
     or new.company_id is distinct from old.company_id
     or new.auth_user_id is distinct from old.auth_user_id then
    raise exception 'Only a platform administrator can change platform access, company or login binding'
      using errcode = 'insufficient_privilege';
  end if;

  -- Editing your own profile is allowed; changing your own access state is not
  -- unless you also hold users.edit.
  if old.auth_user_id = auth.uid() and not app.has_perm('users.edit') then
    if new.status is distinct from old.status
       or new.archived_at is distinct from old.archived_at
       or new.locked_until is distinct from old.locked_until
       or new.failed_login_count is distinct from old.failed_login_count
       or new.merchant_id is distinct from old.merchant_id then
      raise exception 'You cannot change your own status, lockout or merchant'
        using errcode = 'insufficient_privilege';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists app_users_guard_columns on public.app_users;
create trigger app_users_guard_columns
  before update on public.app_users
  for each row execute function app.guard_app_user_columns();

-- -----------------------------------------------------------------------------
-- 2. user_roles: the role must belong to the user's own company
-- -----------------------------------------------------------------------------
drop policy if exists user_roles_role_same_company on public.user_roles;
create policy user_roles_role_same_company on public.user_roles
  as restrictive
  for all to authenticated
  using (
    app.is_platform_admin()
    or exists (
      select 1
      from public.roles r
      join public.app_users u on u.id = user_id
      where r.id = role_id and r.company_id is not null and r.company_id = u.company_id
    )
  )
  with check (
    app.is_platform_admin()
    or exists (
      select 1
      from public.roles r
      join public.app_users u on u.id = user_id
      where r.id = role_id and r.company_id is not null and r.company_id = u.company_id
    )
  );

-- -----------------------------------------------------------------------------
-- 3. Platform-only permissions
-- -----------------------------------------------------------------------------
create or replace function app.is_platform_permission(p_permission_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.permissions p
    where p.id = p_permission_id
      and (p.module = 'platform'
           or p.code in ('plans.manage', 'entitlements.manage', 'subscriptions.manage', 'signups.review'))
  );
$$;

drop policy if exists role_permissions_no_platform on public.role_permissions;
create policy role_permissions_no_platform on public.role_permissions
  as restrictive
  for all to authenticated
  using (app.is_platform_admin() or not app.is_platform_permission(permission_id))
  with check (app.is_platform_admin() or not app.is_platform_permission(permission_id));

-- Take those permissions back from every company-level role. Platform admins
-- pass has_perm() without any role, so nothing they need is lost.
delete from public.role_permissions rp
using public.roles r
where rp.role_id = r.id
  and r.code not in ('super_admin', 'system_admin')
  and app.is_platform_permission(rp.permission_id);

-- Company admins keep read access to their own subscription.
insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from public.roles r
cross join public.permissions p
where r.code = 'company_admin' and p.code = 'subscriptions.view'
on conflict do nothing;

-- Per-command restrictive policies (not FOR ALL), so reads stay open.
drop policy if exists plan_entitlements_write_platform_only on public.plan_entitlements;
create policy plan_entitlements_write_platform_only on public.plan_entitlements
  as restrictive
  for insert to authenticated
  with check (app.is_platform_admin());
drop policy if exists plan_entitlements_update_platform_only on public.plan_entitlements;
create policy plan_entitlements_update_platform_only on public.plan_entitlements
  as restrictive
  for update to authenticated
  using (app.is_platform_admin()) with check (app.is_platform_admin());
drop policy if exists plan_entitlements_delete_platform_only on public.plan_entitlements;
create policy plan_entitlements_delete_platform_only on public.plan_entitlements
  as restrictive
  for delete to authenticated
  using (app.is_platform_admin());

drop policy if exists company_entitlements_write_platform_only on public.company_entitlements;
create policy company_entitlements_write_platform_only on public.company_entitlements
  as restrictive
  for insert to authenticated
  with check (app.is_platform_admin());
drop policy if exists company_entitlements_update_platform_only on public.company_entitlements;
create policy company_entitlements_update_platform_only on public.company_entitlements
  as restrictive
  for update to authenticated
  using (app.is_platform_admin()) with check (app.is_platform_admin());
drop policy if exists company_entitlements_delete_platform_only on public.company_entitlements;
create policy company_entitlements_delete_platform_only on public.company_entitlements
  as restrictive
  for delete to authenticated
  using (app.is_platform_admin());

drop policy if exists plans_insert_platform_only on public.plans;
create policy plans_insert_platform_only on public.plans
  as restrictive for insert to authenticated with check (app.is_platform_admin());
drop policy if exists plans_update_platform_only on public.plans;
create policy plans_update_platform_only on public.plans
  as restrictive for update to authenticated
  using (app.is_platform_admin()) with check (app.is_platform_admin());
drop policy if exists plans_delete_platform_only on public.plans;
create policy plans_delete_platform_only on public.plans
  as restrictive for delete to authenticated using (app.is_platform_admin());

-- -----------------------------------------------------------------------------
-- 4. orders: the update policy must only cover UPDATE
-- -----------------------------------------------------------------------------
drop policy if exists orders_update on public.orders;
create policy orders_update on public.orders
  for update to authenticated
  using (
    app.can_see_order(company_id, merchant_id, store_id, assigned_to)
    and (
      app.has_perm('orders.edit')
      or app.has_perm('orders.assign')
      or app.has_perm('orders.confirm')
      or app.has_perm('orders.cancel')
      or app.has_perm('orders.release')
      or app.has_perm('orders.archive')
    )
  )
  with check (app.same_company(company_id));
