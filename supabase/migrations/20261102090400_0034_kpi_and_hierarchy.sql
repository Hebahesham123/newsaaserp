-- =============================================================================
-- 0034 — KPI management and the reporting hierarchy
--
-- Three additions, all additive:
--
--  1. **KPI definitions gain a weight, an intended subject and archiving.** The
--     KPI library needs to say how much each measure counts towards a person's
--     or team's overall score, and who it is meant to measure. Archiving
--     replaces delete once a KPI has history.
--
--  2. **The reporting line becomes trustworthy.** `app_users.manager_id` has
--     existed since 0003 but nothing stopped a loop (A reports to B reports to
--     A). A trigger now refuses one, and refuses a manager from another company.
--
--  3. **"My team's orders" becomes a data scope.** A person's reports are
--     everyone below them through any of three lines: direct manager, team
--     leader, or department manager (including sub-departments). A new
--     permission, `orders.view.team`, lets a supervisor see orders assigned to
--     anyone in that set. It only ever widens visibility for someone who holds
--     the permission, so no existing user loses access.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. KPI definitions — weight, intended subject, archive
-- -----------------------------------------------------------------------------

alter table public.kpi_definitions
  add column weight          numeric(6,2) not null default 1 check (weight > 0),
  add column default_subject public.kpi_subject not null default 'user',
  add column archived_at     timestamptz,
  add column archived_by     uuid references public.app_users (id) on delete set null;

comment on column public.kpi_definitions.weight is
  'How much this KPI counts towards a subject''s weighted score. Relative, not a percentage.';
comment on column public.kpi_definitions.default_subject is
  'Who this KPI is meant to measure. Entries may still target any subject; this drives the default in the UI.';

-- Appended columns only, so dependants of the view are unaffected.
create or replace view public.kpi_performance
with (security_invoker = on) as
select
  e.id            as entry_id,
  e.company_id,
  k.id            as kpi_id,
  k.code,
  k.name_en,
  k.name_ar,
  k.unit,
  k.frequency,
  k.direction,
  k.department_id as owner_department_id,
  e.subject,
  e.department_id,
  e.team_id,
  e.user_id,
  e.role_id,
  e.period_start,
  e.period_end,
  coalesce(e.target_value, k.default_target) as target_value,
  e.actual_value,
  case
    when e.actual_value is null then null
    when coalesce(e.target_value, k.default_target) is null
      or coalesce(e.target_value, k.default_target) = 0 then null
    when k.direction = 'higher_is_better'
      then round(e.actual_value / coalesce(e.target_value, k.default_target) * 100, 1)
    when e.actual_value = 0 then null
    else round(coalesce(e.target_value, k.default_target) / e.actual_value * 100, 1)
  end as achievement_pct,
  case
    when e.actual_value is null then 'pending'
    when coalesce(e.target_value, k.default_target) is null then 'untargeted'
    when k.direction = 'higher_is_better' then
      case
        when e.actual_value >= coalesce(e.target_value, k.default_target)       then 'achieved'
        when e.actual_value >= coalesce(e.target_value, k.default_target) * 0.8 then 'at_risk'
        else 'missed'
      end
    else
      case
        when e.actual_value <= coalesce(e.target_value, k.default_target)       then 'achieved'
        when e.actual_value <= coalesce(e.target_value, k.default_target) * 1.2 then 'at_risk'
        else 'missed'
      end
  end as status,
  k.weight,
  e.note
from public.kpi_entries e
join public.kpi_definitions k on k.id = e.kpi_id;

-- -----------------------------------------------------------------------------
-- 2. Reporting line — no loops, no cross-company managers
-- -----------------------------------------------------------------------------

create or replace function app.assert_manager_valid()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_cursor  uuid := new.manager_id;
  v_depth   integer := 0;
  v_company uuid;
begin
  if new.manager_id is null then
    return new;
  end if;

  if new.manager_id = new.id then
    raise exception 'A user cannot be their own manager'
      using errcode = 'check_violation';
  end if;

  select company_id into v_company from public.app_users where id = new.manager_id;
  if v_company is distinct from new.company_id then
    raise exception 'The manager must belong to the same company'
      using errcode = 'check_violation';
  end if;

  while v_cursor is not null loop
    if v_cursor = new.id then
      raise exception 'That manager already reports to this user, which would create a loop'
        using errcode = 'check_violation';
    end if;

    v_depth := v_depth + 1;
    if v_depth > 20 then
      raise exception 'Reporting line is deeper than 20 levels; refusing to walk further'
        using errcode = 'check_violation';
    end if;

    select manager_id into v_cursor from public.app_users where id = v_cursor;
  end loop;

  return new;
end;
$$;

create trigger app_users_manager_valid
  before insert or update of manager_id on public.app_users
  for each row execute function app.assert_manager_valid();

create index if not exists app_users_manager_idx
  on public.app_users (manager_id) where manager_id is not null;

-- -----------------------------------------------------------------------------
-- 3. Who supervises whom
--
-- Three lines of authority, any of which makes A a supervisor of B:
--   * B.manager_id = A
--   * B is a member of (or the team_id of B is) a team led by A
--   * B sits in a department, or a sub-department of one, managed by A
-- and the relation is transitive across all three.
-- -----------------------------------------------------------------------------

/**
 * The people directly above one user, through any of the three lines.
 * Shared by both helpers below so they cannot disagree.
 */
create or replace function app.direct_supervisors(p_user uuid)
returns setof uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select u.manager_id
  from public.app_users u
  where u.id = p_user and u.manager_id is not null

  union

  select t.leader_id
  from public.teams t
  where t.leader_id is not null
    and t.archived_at is null
    and (
      t.id = (select team_id from public.app_users where id = p_user)
      or exists (select 1 from public.team_members m where m.team_id = t.id and m.user_id = p_user)
    )

  union

  -- The manager of the user's department and of every department above it.
  select dt.manager_id
  from public.department_tree dt
  where dt.manager_id is not null
    and dt.id = any (
      coalesce(
        (select d.ancestry from public.department_tree d
          where d.id = (select department_id from public.app_users where id = p_user)),
        '{}'::uuid[]
      )
    );
$$;

/**
 * Is the signed-in user above `p_user` in the hierarchy?
 *
 * Walks *up* from `p_user` rather than enumerating everyone below the viewer:
 * a reporting chain is a handful of rows, a subtree can be thousands, and this
 * runs once per order row inside the orders policy.
 */
create or replace function app.manages_user(p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = public, app, pg_temp
as $$
  with recursive up as (
    select s as id, 1 as depth
    from app.direct_supervisors(p_user) s
    union
    select s, up.depth + 1
    from up
    cross join lateral app.direct_supervisors(up.id) s
    where up.depth < 10
  )
  select p_user is not null
     and p_user <> app.uid()
     and exists (select 1 from up where id = app.uid());
$$;

comment on function app.manages_user is
  'True when the current user sits above p_user through manager, team leader or department manager lines.';

/**
 * Everyone below a user (default: the signed-in user). For screens — team
 * dashboards, KPI scorecards, the org chart — not for per-row policies.
 */
create or replace function app.subordinate_user_ids(p_user uuid default null)
returns setof uuid
language sql
stable
security definer
set search_path = public, app, pg_temp
as $$
  with recursive root as (
    select u.id, u.company_id
    from public.app_users u
    where u.id = coalesce(p_user, app.uid())
  ),
  -- Every supervisor → subordinate edge in the company, built once. The same
  -- three lines as app.direct_supervisors, written set-wise.
  edges as (
    select u.manager_id as sup, u.id as sub
    from public.app_users u, root
    where u.company_id = root.company_id and u.archived_at is null and u.manager_id is not null

    union

    select t.leader_id, u.id
    from public.teams t
    join public.app_users u on u.team_id = t.id and u.archived_at is null
    where t.leader_id is not null and t.archived_at is null
      and t.company_id = (select company_id from root)

    union

    select t.leader_id, m.user_id
    from public.teams t
    join public.team_members m on m.team_id = t.id
    where t.leader_id is not null and t.archived_at is null
      and t.company_id = (select company_id from root)

    union

    select mgr.manager_id, u.id
    from public.department_tree d
    join public.department_tree mgr on mgr.id = any (d.ancestry) and mgr.manager_id is not null
    join public.app_users u on u.department_id = d.id and u.archived_at is null
    where d.company_id = (select company_id from root)
  ),
  -- UNION (not UNION ALL) without a depth column, so a loop through mixed
  -- lines terminates instead of recursing forever.
  down as (
    select e.sub as id from edges e join root on e.sup = root.id
    union
    select e.sub from edges e join down on e.sup = down.id
  )
  select id from down where id <> (select id from root);
$$;

comment on function app.subordinate_user_ids is
  'Everyone below a user through any line of authority. Intended for screens; per-row checks use app.manages_user.';

grant execute on function app.manages_user(uuid)         to authenticated;
grant execute on function app.subordinate_user_ids(uuid) to authenticated;

-- PostgREST exposes `public` only, so the screens call this wrapper.
create or replace function public.my_subordinate_ids()
returns setof uuid
language sql
stable
security definer
set search_path = public, app, pg_temp
as $$
  select app.subordinate_user_ids(null);
$$;

grant execute on function public.my_subordinate_ids() to authenticated;

-- -----------------------------------------------------------------------------
-- 4. "My team's orders" — an additive data scope
-- -----------------------------------------------------------------------------

insert into public.permissions (code, module, screen, action, label_en, label_ar, is_sensitive, requires_approval, sort_order) values
  ('orders.view.team', 'orders', 'order_list', 'view', 'View orders assigned to my reports', 'عرض أوردرات فريقي', false, false, 2002)
on conflict (code) do nothing;

select app.grant_perms_to_template('super_admin',              array['*']);
select app.grant_perms_to_template('confirmation_team_leader', array['orders.view.team']);
select app.grant_perms_to_template('operations_manager',       array['orders.view.team']);
select app.grant_perms_to_template('warehouse_manager',        array['orders.view.team']);
select app.grant_perms_to_template('shipping_manager',         array['orders.view.team']);
select app.grant_perms_to_template('store_manager',            array['orders.view.team']);

/**
 * Same as 0013, plus one branch: a supervisor holding `orders.view.team` sees
 * orders assigned to anyone below them. Ordered last so the cheap checks
 * short-circuit first and the hierarchy walk only runs when they all fail.
 */
create or replace function app.can_see_order(
  p_company_id uuid,
  p_merchant_id uuid,
  p_store_id uuid,
  p_assigned_to uuid
)
returns boolean
language sql
stable
security definer
set search_path = public, app, pg_temp
as $$
  select app.same_company(p_company_id)
     and app.in_scope('merchant', p_merchant_id)
     and app.can_access_store(p_store_id)
     and (
       app.has_perm('orders.view.all')
       or p_assigned_to = app.uid()
       or (p_assigned_to is null and app.has_perm('orders.assign'))
       or (p_assigned_to is not null
           and app.has_perm('orders.view.team')
           and app.manages_user(p_assigned_to))
     );
$$;

comment on function app.can_see_order is
  '§4.6 row visibility: company + merchant + store scope, then orders.view.all, ownership, or (0034) supervising the assignee with orders.view.team.';

-- Re-clone permissions into existing companies, as 0025 does.
do $$
declare
  v_company uuid;
begin
  for v_company in select id from public.companies loop
    perform app.provision_company_roles(v_company);
  end loop;
end $$;
