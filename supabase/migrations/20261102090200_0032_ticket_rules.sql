-- =============================================================================
-- 0032 — Ticket rules: who the KPI lands on
--
-- 0028 gave each ticket type a severity (default_priority), a weight and a KPI.
-- The chain the rules screen shows is Ticket Type → Severity / Weight → KPI
-- rule → responsible party, and the last link was missing: the penalty always
-- landed on whoever owned the order. That is right for a late confirmation and
-- wrong for a warehouse delay, where the order owner did nothing wrong.
--
-- So the type now says which party is responsible, and the ticket's
-- responsible person is derived from it when the ticket is raised. A manager
-- can still reassign before confirming responsibility, which is the moment
-- the KPI is actually written (app.apply_ticket_kpi, unchanged).
-- =============================================================================

create type public.ticket_responsible_party as enum (
  'order_owner',        -- the user the order is assigned to (0028 behaviour)
  'team_leader',        -- the leader of the team the ticket is routed to
  'department_manager', -- the manager of the department it is routed to
  'reporter',           -- the person who raised it (e.g. a wrong escalation)
  'manual'              -- nobody until a manager decides
);

alter table public.ticket_types
  add column responsible_party public.ticket_responsible_party not null default 'order_owner';

comment on column public.ticket_types.responsible_party is
  'Which party a confirmed ticket of this type counts against. Resolved into tickets.responsible_user_id on insert.';

-- Runs after tickets_route (triggers of the same timing fire in name order),
-- so the routed team and department are already known here.
create or replace function app.assign_ticket_responsible()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_party public.ticket_responsible_party;
begin
  select responsible_party into v_party
    from public.ticket_types where id = new.ticket_type_id;

  if v_party is null or v_party = 'order_owner' then
    return new;
  elsif v_party = 'team_leader' then
    new.responsible_user_id := coalesce(
      (select t.leader_id from public.teams t where t.id = new.assigned_team_id),
      new.responsible_user_id
    );
  elsif v_party = 'department_manager' then
    new.responsible_user_id := coalesce(
      (select d.manager_id from public.departments d where d.id = new.assigned_department_id),
      new.responsible_user_id
    );
  elsif v_party = 'reporter' then
    new.responsible_user_id := new.raised_by;
  elsif v_party = 'manual' then
    new.responsible_user_id := null;
  end if;

  return new;
end;
$$;

create trigger tickets_route_responsible
  before insert on public.tickets
  for each row execute function app.assign_ticket_responsible();

-- -----------------------------------------------------------------------------
-- Two fixes to 0028
-- -----------------------------------------------------------------------------

-- 1. A type's severity never reached its tickets. `route_ticket` fills the
--    priority with coalesce(new.priority, type.default_priority), but the column
--    default had already made new.priority 'medium' before the trigger ran.
--    Without the default the trigger decides; NOT NULL is still checked after
--    BEFORE triggers, so a ticket can never be saved without a priority.
alter table public.tickets alter column priority drop default;

-- 2. A second confirmed ticket against the same person, KPI and month was
--    dropped by `on conflict do nothing`, so repeat faults cost nothing extra.
--    Penalties now accumulate onto that month's entry.
create or replace function app.apply_ticket_kpi()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_type  public.ticket_types;
  v_entry uuid;
begin
  if not (new.responsibility_confirmed and not old.responsibility_confirmed) then
    return new;
  end if;

  if new.kpi_applied then
    return new;
  end if;

  select * into v_type from public.ticket_types where id = new.ticket_type_id;

  if v_type.kpi_id is null or new.responsible_user_id is null then
    return new;
  end if;

  insert into public.kpi_entries
    (company_id, kpi_id, subject, user_id, period_start, period_end,
     actual_value, note, created_by)
  values
    (new.company_id, v_type.kpi_id, 'user', new.responsible_user_id,
     date_trunc('month', coalesce(new.opened_at, now()))::date,
     (date_trunc('month', coalesce(new.opened_at, now())) + interval '1 month - 1 day')::date,
     v_type.kpi_weight,
     'Ticket ' || new.ticket_number,
     app.uid())
  on conflict (kpi_id, user_id, period_start) where user_id is not null
  do update set
    actual_value = coalesce(public.kpi_entries.actual_value, 0) + excluded.actual_value,
    note         = left(coalesce(public.kpi_entries.note || ', ', '') || excluded.note, 2000),
    updated_by   = excluded.created_by
  returning id into v_entry;

  new.kpi_applied  := true;
  new.kpi_entry_id := coalesce(v_entry, new.kpi_entry_id);

  return new;
end;
$$;
