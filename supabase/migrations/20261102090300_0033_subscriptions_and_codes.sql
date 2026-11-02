-- =============================================================================
-- 0033 — Subscriptions, plan sign-up requests, and generated codes
--
-- Three things, all administration:
--
--  1. **Subscriptions.** `companies.plan_id` says which plan a company is on
--     *now*; it cannot say since when, on what billing cycle, at what price, or
--     what it was on before. `company_subscriptions` is that history. Exactly
--     one row per company is current, and `companies.plan_id` is kept in step
--     with it by `change_company_plan`, so `company_features` (which reads
--     `plan_id`) keeps resolving exactly as before.
--
--  2. **Sign-up requests.** Sign-up stays invite-only (0009). A prospect picks
--     a plan on the public pricing page and leaves a request; a platform admin
--     reviews it and then creates the company and invites the user as today.
--     Nothing here creates an auth user.
--
--  3. **Generated codes.** A department or team code left blank is filled in:
--     a top-level department gets DEP-001, a sub-department extends its
--     parent's code (OPS-01), and a team extends its department's code
--     (OPS-T01) or gets TEAM-001.
--
-- Plan prices set below are SAMPLE DATA, flagged by `is_sample_pricing`, to be
-- replaced once the real price list is supplied.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Plans: the fields a pricing page needs
-- -----------------------------------------------------------------------------

alter table public.plans
  add column yearly_price      numeric(14,2) check (yearly_price is null or yearly_price >= 0),
  add column trial_days        integer not null default 14 check (trial_days >= 0),
  add column tagline_en        text,
  add column tagline_ar        text,
  -- The "most popular" card on the pricing page.
  add column is_featured       boolean not null default false,
  -- Shown on the public pricing page; a private plan can still be assigned.
  add column is_public         boolean not null default true,
  -- True until someone enters the real price list. The UI labels these prices.
  add column is_sample_pricing boolean not null default true;

comment on column public.plans.is_sample_pricing is
  'Prices on this plan are placeholders. Cleared automatically the moment a price is edited.';

-- Editing a price is what makes it real.
create or replace function app.clear_sample_pricing()
returns trigger
language plpgsql
as $$
begin
  if new.monthly_price is distinct from old.monthly_price
     or new.yearly_price is distinct from old.yearly_price then
    new.is_sample_pricing := false;
  end if;
  return new;
end;
$$;

create trigger plans_clear_sample_pricing
  before update of monthly_price, yearly_price on public.plans
  for each row
  when (old.is_sample_pricing)
  execute function app.clear_sample_pricing();

-- Sample prices. The trigger above would clear the flag, so set it back.
update public.plans set
  monthly_price = coalesce(monthly_price, case code when 'basic' then 1500 when 'grow' then 3500 when 'pro' then 7500 end),
  yearly_price  = case code when 'basic' then 15000 when 'grow' then 35000 when 'pro' then 75000 end,
  tagline_en    = case code
                    when 'basic' then 'For a single store getting started'
                    when 'grow'  then 'For growing brands running several stores'
                    when 'pro'   then 'For fulfillment operations at scale'
                  end,
  tagline_ar    = case code
                    when 'basic' then 'لمتجر واحد في البداية'
                    when 'grow'  then 'للعلامات النامية بعدة متاجر'
                    when 'pro'   then 'لعمليات التنفيذ على نطاق واسع'
                  end,
  is_featured   = (code = 'grow')
where code in ('basic', 'grow', 'pro');

update public.plans set is_sample_pricing = true where code in ('basic', 'grow', 'pro');

-- -----------------------------------------------------------------------------
-- 2. Subscriptions
-- -----------------------------------------------------------------------------

create type public.subscription_status as enum ('trial', 'active', 'past_due', 'cancelled', 'expired');
create type public.billing_cycle as enum ('monthly', 'yearly');

create table public.company_subscriptions (
  id            uuid primary key default gen_random_uuid(),
  company_id    uuid not null references public.companies (id) on delete cascade,
  plan_id       uuid not null references public.plans (id) on delete restrict,

  status        public.subscription_status not null default 'active',
  billing_cycle public.billing_cycle not null default 'monthly',
  -- The price agreed for this subscription, copied from the plan at the time
  -- so a later repricing does not rewrite what this client was charged.
  price         numeric(14,2) check (price is null or price >= 0),
  currency      char(3) not null default 'EGP',

  starts_on     date not null default current_date,
  trial_ends_on date,
  renews_on     date,
  ends_on       date,
  cancelled_at  timestamptz,

  note          text,

  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  created_by    uuid references public.app_users (id) on delete set null,
  updated_by    uuid references public.app_users (id) on delete set null,

  constraint company_subscriptions_window check (ends_on is null or ends_on >= starts_on)
);

comment on table public.company_subscriptions is
  'Subscription history per company. The row in trial/active/past_due is current; companies.plan_id mirrors it.';

-- One current subscription per company; everything else is history.
create unique index company_subscriptions_current_unique
  on public.company_subscriptions (company_id)
  where status in ('trial', 'active', 'past_due');

create index company_subscriptions_company_idx
  on public.company_subscriptions (company_id, starts_on desc);

create trigger company_subscriptions_set_updated_at
  before update on public.company_subscriptions
  for each row execute function app.set_updated_at();

create trigger company_subscriptions_audit
  after insert or update or delete on public.company_subscriptions
  for each row execute function app.audit_trigger();

/**
 * Puts a company on a plan: closes the current subscription, opens the new
 * one, and mirrors it onto `companies` so entitlement resolution follows.
 *
 * One function rather than three writes from the application, so the "exactly
 * one current subscription" rule and the `plan_id` mirror cannot drift apart.
 */
create or replace function public.change_company_plan(
  p_company_id    uuid,
  p_plan_id       uuid,
  p_billing_cycle public.billing_cycle default 'monthly',
  p_status        public.subscription_status default 'active',
  p_price         numeric default null,
  p_starts_on     date default current_date,
  p_note          text default null
)
returns uuid
language plpgsql
security definer
set search_path = public, app, pg_temp
as $$
declare
  v_plan   public.plans;
  v_id     uuid;
  v_period interval;
begin
  if not app.has_perm('subscriptions.manage') then
    raise exception 'Changing a plan requires the subscriptions.manage permission'
      using errcode = 'insufficient_privilege';
  end if;

  if p_status not in ('trial', 'active', 'past_due') then
    raise exception 'A new subscription must start as trial, active or past due'
      using errcode = 'check_violation';
  end if;

  select * into v_plan from public.plans where id = p_plan_id;
  if v_plan.id is null then
    raise exception 'Plan % not found', p_plan_id using errcode = 'foreign_key_violation';
  end if;

  v_period := case p_billing_cycle when 'yearly' then interval '1 year' else interval '1 month' end;

  update public.company_subscriptions
     set status = 'cancelled',
         cancelled_at = now(),
         ends_on = greatest(starts_on, coalesce(p_starts_on, current_date)),
         updated_by = app.uid()
   where company_id = p_company_id
     and status in ('trial', 'active', 'past_due');

  insert into public.company_subscriptions (
    company_id, plan_id, status, billing_cycle, price, currency,
    starts_on, trial_ends_on, renews_on, note, created_by
  ) values (
    p_company_id, p_plan_id, p_status, p_billing_cycle,
    coalesce(p_price, case p_billing_cycle when 'yearly' then v_plan.yearly_price else v_plan.monthly_price end),
    v_plan.currency,
    coalesce(p_starts_on, current_date),
    case when p_status = 'trial'
         then coalesce(p_starts_on, current_date) + v_plan.trial_days end,
    case when p_status = 'trial'
         then coalesce(p_starts_on, current_date) + v_plan.trial_days
         else (coalesce(p_starts_on, current_date) + v_period)::date end,
    p_note, app.uid()
  )
  returning id into v_id;

  update public.companies
     set plan_id = p_plan_id,
         subscription_plan = v_plan.code,
         subscription_start_date = coalesce(p_starts_on, current_date),
         subscription_end_date = null
   where id = p_company_id;

  return v_id;
end;
$$;

/** Updates the state of the current subscription without changing plan. */
create or replace function public.set_subscription_status(
  p_company_id uuid,
  p_status     public.subscription_status,
  p_note       text default null
)
returns void
language plpgsql
security definer
set search_path = public, app, pg_temp
as $$
begin
  if not app.has_perm('subscriptions.manage') then
    raise exception 'Changing a subscription requires the subscriptions.manage permission'
      using errcode = 'insufficient_privilege';
  end if;

  update public.company_subscriptions
     set status = p_status,
         cancelled_at = case when p_status = 'cancelled' then now() else cancelled_at end,
         ends_on = case when p_status in ('cancelled', 'expired') then current_date else ends_on end,
         note = coalesce(p_note, note),
         updated_by = app.uid()
   where company_id = p_company_id
     and status in ('trial', 'active', 'past_due');

  if not found then
    raise exception 'This company has no current subscription' using errcode = 'no_data_found';
  end if;

  if p_status in ('cancelled', 'expired') then
    update public.companies set subscription_end_date = current_date where id = p_company_id;
  end if;
end;
$$;

-- Companies already on a plan get a matching current subscription, so the
-- history starts from what is true today rather than from empty.
insert into public.company_subscriptions (company_id, plan_id, status, billing_cycle, price, currency, starts_on, renews_on)
select c.id, c.plan_id, 'active', 'monthly', p.monthly_price, p.currency,
       coalesce(c.subscription_start_date, current_date),
       (coalesce(c.subscription_start_date, current_date) + interval '1 month')::date
from public.companies c
join public.plans p on p.id = c.plan_id
where c.plan_id is not null
  and not exists (select 1 from public.company_subscriptions s where s.company_id = c.id);

-- -----------------------------------------------------------------------------
-- 3. Sign-up requests
-- -----------------------------------------------------------------------------

create type public.signup_request_status as enum ('pending', 'approved', 'rejected');

create table public.signup_requests (
  id            uuid primary key default gen_random_uuid(),
  plan_id       uuid references public.plans (id) on delete set null,
  billing_cycle public.billing_cycle not null default 'monthly',

  company_name  text not null,
  contact_name  text not null,
  email         text not null,
  phone         text,
  country       text,
  expected_orders_per_month integer check (expected_orders_per_month is null or expected_orders_per_month >= 0),
  message       text,

  status        public.signup_request_status not null default 'pending',
  reviewed_by   uuid references public.app_users (id) on delete set null,
  reviewed_at   timestamptz,
  review_note   text,
  -- Set when the request has been turned into a tenant.
  company_id    uuid references public.companies (id) on delete set null,

  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

comment on table public.signup_requests is
  'Requests from the public pricing page. Inserted server-side only; reviewed by a platform admin, who then creates the company and invites the user.';

create index signup_requests_status_idx on public.signup_requests (status, created_at desc);

create trigger signup_requests_set_updated_at
  before update on public.signup_requests
  for each row execute function app.set_updated_at();

-- -----------------------------------------------------------------------------
-- 4. Generated department and team codes
-- -----------------------------------------------------------------------------

/**
 * The first free `<prefix><n>` code in a company for the given table, with n
 * zero-padded to `p_width`. A transaction-scoped advisory lock keeps two
 * simultaneous inserts from both picking the same number.
 */
create or replace function app.next_free_code(
  p_table      text,
  p_company_id uuid,
  p_prefix     text,
  p_width      integer
)
returns text
language plpgsql
security definer
set search_path = public, app, pg_temp
as $$
declare
  v_n     integer;
  v_code  text;
  v_taken boolean;
begin
  perform pg_advisory_xact_lock(hashtext(p_table || ':' || p_company_id::text));

  -- Start after the highest number already used under this prefix.
  execute format(
    'select coalesce(max(substring(code from %L)::integer), 0) from public.%I
      where company_id = $1 and code ~ %L',
    '^' || regexp_replace(p_prefix, '([.^$*+?()\[\]{}|\\-])', '\\\1', 'g') || '([0-9]+)$',
    p_table,
    '^' || regexp_replace(p_prefix, '([.^$*+?()\[\]{}|\\-])', '\\\1', 'g') || '[0-9]+$'
  ) into v_n using p_company_id;

  loop
    v_n := v_n + 1;
    v_code := p_prefix || lpad(v_n::text, p_width, '0');
    execute format('select exists (select 1 from public.%I where company_id = $1 and code = $2)', p_table)
      into v_taken using p_company_id, v_code;
    exit when not v_taken;
  end loop;

  return v_code;
end;
$$;

create or replace function app.assign_department_code()
returns trigger
language plpgsql
security definer
set search_path = public, app, pg_temp
as $$
declare
  v_parent_code text;
begin
  if new.code is not null and btrim(new.code) <> '' then
    new.code := btrim(new.code);
    return new;
  end if;

  if new.parent_id is not null then
    select code into v_parent_code from public.departments where id = new.parent_id;
  end if;

  new.code := case
                when v_parent_code is not null
                  then app.next_free_code('departments', new.company_id, v_parent_code || '-', 2)
                else app.next_free_code('departments', new.company_id, 'DEP-', 3)
              end;
  return new;
end;
$$;

create trigger departments_assign_code
  before insert on public.departments
  for each row execute function app.assign_department_code();

create or replace function app.assign_team_code()
returns trigger
language plpgsql
security definer
set search_path = public, app, pg_temp
as $$
declare
  v_department_code text;
begin
  if new.code is not null and btrim(new.code) <> '' then
    new.code := btrim(new.code);
    return new;
  end if;

  if new.department_id is not null then
    select code into v_department_code from public.departments where id = new.department_id;
  end if;

  new.code := case
                when v_department_code is not null
                  then app.next_free_code('teams', new.company_id, v_department_code || '-T', 2)
                else app.next_free_code('teams', new.company_id, 'TEAM-', 3)
              end;
  return new;
end;
$$;

create trigger teams_assign_code
  before insert on public.teams
  for each row execute function app.assign_team_code();

-- -----------------------------------------------------------------------------
-- 5. Access control
-- -----------------------------------------------------------------------------

alter table public.company_subscriptions enable row level security;
alter table public.signup_requests       enable row level security;

insert into public.permissions (code, module, screen, action, label_en, label_ar, is_sensitive, requires_approval, sort_order) values
  ('subscriptions.view',   'platform', 'subscriptions', 'view',      'View subscriptions',          'عرض الاشتراكات',          false, false, 7010),
  ('subscriptions.manage', 'platform', 'subscriptions', 'configure', 'Change a company''s plan',    'تغيير خطة الشركة',        true,  false, 7011),
  ('signups.review',       'platform', 'signups',       'approve',   'Review sign-up requests',     'مراجعة طلبات التسجيل',    false, false, 7012)
on conflict (code) do nothing;

select app.grant_perms_to_template('super_admin',   array['*']);
select app.grant_perms_to_template('system_admin',  array['subscriptions.*', 'signups.*']);
-- A company admin sees their own subscription; changing it is a platform act.
select app.grant_perms_to_template('company_admin', array['subscriptions.view']);

do $$
declare
  v_company uuid;
begin
  for v_company in select id from public.companies loop
    perform app.provision_company_roles(v_company);
  end loop;
end $$;

-- Reads: a company its own history; a platform admin any (same_company covers both).
create policy company_subscriptions_select on public.company_subscriptions
  for select to authenticated
  using (app.same_company(company_id) and app.has_perm('subscriptions.view'));

-- Writes only through change_company_plan / set_subscription_status.
grant select on public.company_subscriptions to authenticated;

-- Platform admins only; the public form inserts with the service role.
create policy signup_requests_review on public.signup_requests
  for all to authenticated
  using (app.is_platform_admin() and app.has_perm('signups.review'))
  with check (app.is_platform_admin() and app.has_perm('signups.review'));

grant select, update on public.signup_requests to authenticated;

grant execute on function public.change_company_plan(uuid, uuid, public.billing_cycle, public.subscription_status, numeric, date, text) to authenticated;
grant execute on function public.set_subscription_status(uuid, public.subscription_status, text) to authenticated;
revoke execute on function app.next_free_code(text, uuid, text, integer) from public;
