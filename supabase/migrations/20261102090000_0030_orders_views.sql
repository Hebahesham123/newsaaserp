-- =============================================================================
-- 0030 — Shared saved views, and an activity-log entry per bulk action
--
-- §8 Saved Views asks for views a team can share. 0029 added `is_shared` but
-- the 0021 policies still let a person read only their own rows, so a shared
-- view was invisible to everyone it was shared with. This widens SELECT to
-- shared views in the same company, and gates *sharing* behind a permission:
-- anyone may keep personal views, not everyone may publish one to the team.
--
-- Bulk actions were already audited row by row through the orders trigger.
-- What the activity log could not say was "Heba archived these 40 orders in
-- one go" — the batch itself left no trace. `log_order_bulk_action` records
-- that one line, and the order export uses it too (§12 asks that exports be
-- logged with who, when and what).
-- =============================================================================

insert into public.permissions (code, module, screen, action, label_en, label_ar, is_sensitive, requires_approval, sort_order) values
  ('orders.views.share', 'orders', 'orders', 'configure', 'Share saved views with the team', 'مشاركة طرق العرض المحفوظة مع الفريق', false, false, 7504)
on conflict (code) do nothing;

select app.grant_perms_to_template('super_admin',        array['*']);
select app.grant_perms_to_template('system_admin',       array['orders.views.share']);
select app.grant_perms_to_template('company_admin',      array['orders.views.share']);
select app.grant_perms_to_template('operations_manager', array['orders.views.share']);

-- -----------------------------------------------------------------------------
-- Saved views: read own + shared, write own, share only with the permission
-- -----------------------------------------------------------------------------

drop policy if exists saved_filters_select on public.saved_filters;
drop policy if exists saved_filters_write  on public.saved_filters;

create policy saved_filters_select on public.saved_filters
  for select to authenticated
  using (
    user_id = app.uid()
    or (is_shared and app.same_company(company_id))
  );

-- A shared view is still owned by one person: others may use it, not edit it.
create policy saved_filters_insert on public.saved_filters
  for insert to authenticated
  with check (
    user_id = app.uid()
    and app.same_company(company_id)
    and (not is_shared or app.has_perm('orders.views.share'))
  );

create policy saved_filters_update on public.saved_filters
  for update to authenticated
  using (user_id = app.uid())
  with check (
    user_id = app.uid()
    and app.same_company(company_id)
    and (not is_shared or app.has_perm('orders.views.share'))
  );

create policy saved_filters_delete on public.saved_filters
  for delete to authenticated
  using (user_id = app.uid());

-- -----------------------------------------------------------------------------
-- One activity-log line per bulk action or export
-- -----------------------------------------------------------------------------

/**
 * Clients cannot insert into audit_log directly (it is append-only and written
 * by definer functions). This is the one narrow door for the orders screen:
 * the caller's identity and company come from the session, never from the
 * arguments, so the entry cannot be attributed to anyone else.
 */
create or replace function public.log_order_bulk_action(
  p_action    text,
  p_order_ids uuid[],
  p_summary   text,
  p_detail    jsonb default '{}'::jsonb
)
returns void
language plpgsql
security definer
set search_path = public, app, pg_temp
as $$
declare
  v_action public.audit_action;
begin
  if not app.has_perm('orders.view') then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;

  v_action := case p_action
    when 'export'  then 'export'::public.audit_action
    when 'archive' then 'archive'::public.audit_action
    when 'status'  then 'status_change'::public.audit_action
    else 'update'::public.audit_action
  end;

  insert into public.audit_log (
    company_id, actor_id, action, module, record_id,
    new_value, ip_address, user_agent, change_reason
  )
  values (
    app.company_id(),
    app.uid(),
    v_action,
    'orders.bulk',
    null,
    jsonb_build_object(
      'operation', p_action,
      'count', coalesce(array_length(p_order_ids, 1), 0),
      'order_ids', to_jsonb(coalesce(p_order_ids, '{}'::uuid[]))
    ) || coalesce(p_detail, '{}'::jsonb),
    app.request_ip(),
    app.request_header('user-agent'),
    p_summary
  );
end;
$$;

revoke all on function public.log_order_bulk_action(text, uuid[], text, jsonb) from public;
grant execute on function public.log_order_bulk_action(text, uuid[], text, jsonb) to authenticated;
