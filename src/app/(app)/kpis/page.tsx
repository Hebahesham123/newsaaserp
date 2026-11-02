import Link from 'next/link';
import type { Route } from 'next';
import { redirect } from 'next/navigation';
import { Download, Target } from 'lucide-react';
import { requireSession, can, canAny } from '@/lib/auth/session';
import { getDictionary, getLocale } from '@/i18n/server';
import { createServerSupabase } from '@/lib/supabase/server';
import {
  Avatar,
  Badge,
  Button,
  ButtonLink,
  Card,
  CardBody,
  CardHeaderRow,
  EmptyState,
  Meter,
  Notice,
  PageHeader,
  Select,
  StatTile,
  Table,
  Tabs,
  Td,
  Th,
  Tr,
  Input,
} from '@/components/ui';
import { Sparkline } from '@/components/ui/charts';
import { DateOnly } from '@/components/status-badge';
import { ActionButton } from '@/components/form/action-button';
import {
  combine,
  rank,
  recentMonths,
  resolvePeriod,
  scoreBy,
  toneFor,
  PERIOD_KEYS,
  type ScoredResult,
  type Score,
} from '@/lib/kpi/scorecard';
import type { KpiPerformanceRow } from '@/lib/supabase/database.types';
import { archiveKpiDefinition } from '../departments/kpi-actions';
import { ImportResultsForm, LibraryKpiForm, ResultForm, type Option } from './forms';

const TABS = ['performance', 'library', 'results', 'import'] as const;
type Tab = (typeof TABS)[number];
const VIEWS = ['people', 'teams', 'departments'] as const;
type View = (typeof VIEWS)[number];

type SearchParams = {
  tab?: string;
  view?: string;
  period?: string;
  from?: string;
  to?: string;
  department?: string;
  team?: string;
  who?: string;
  archived?: string;
};

/**
 * §KPI Management — one place for the whole company's measures.
 *
 * The department KPI tab answers "what does this department measure"; this
 * screen answers the brief's question, "How is the user / team performing?",
 * across every department at once: a library of definitions, the results
 * recorded against them, CSV import, and ranked scorecards per person, team
 * and department for any period.
 *
 * Visibility is RLS's: a viewer without `kpi.view` sees only their own
 * numbers, and "Only my reports" narrows further to the people below them in
 * the hierarchy (manager, team leader and department manager lines).
 */
export default async function KpisPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const session = await requireSession();
  if (!canAny(session, ['kpi.view', 'kpi.manage', 'kpi.record'])) redirect('/forbidden');

  const params = await searchParams;
  const t = await getDictionary();
  const locale = await getLocale();
  const supabase = await createServerSupabase();

  const canView = can(session, 'kpi.view');
  const canManage = can(session, 'kpi.manage');
  const canRecord = can(session, 'kpi.record');

  const tab: Tab = (TABS as readonly string[]).includes(params.tab ?? '') ? (params.tab as Tab) : 'performance';
  const view: View = (VIEWS as readonly string[]).includes(params.view ?? '') ? (params.view as View) : 'people';
  const onlyReports = params.who === 'reports';
  const showArchived = params.archived === '1';

  // Read the clock once and derive every window from that reading.
  const now = new Date();
  const period = resolvePeriod(params.period, now, params.from, params.to);
  const months = recentMonths(now, 6);
  const loadFrom = [period.prevFrom, months[0].start].sort()[0];

  const [
    { data: departmentRows },
    { data: teamRows },
    { data: userRows },
    { data: memberRows },
    { data: roleRows },
    { data: definitionRows },
    { data: performanceRows },
    subordinatesResult,
    ticketsResult,
  ] = await Promise.all([
    supabase.from('department_tree').select('id, name_en, name_ar, code, depth, ancestry, manager_id').is('archived_at', null).order('path'),
    supabase.from('teams').select('id, name, code, department_id, leader_id').is('archived_at', null).order('name'),
    supabase
      .from('app_users')
      .select('id, full_name, job_title, department_id, team_id, email')
      .is('archived_at', null)
      .eq('user_type', 'company')
      .order('full_name'),
    supabase.from('team_members').select('team_id, user_id'),
    canRecord
      ? supabase.from('roles').select('id, name_en, name_ar').not('company_id', 'is', null).eq('is_active', true).order('name_en')
      : Promise.resolve({ data: null }),
    supabase.from('kpi_definitions').select('*').order('sort_order'),
    supabase
      .from('kpi_performance')
      .select('*')
      .gte('period_start', loadFrom)
      .lte('period_start', period.to)
      .order('period_start', { ascending: false })
      .limit(5000),
    onlyReports ? supabase.rpc('my_subordinate_ids') : Promise.resolve({ data: null }),
    can(session, 'tickets.view')
      ? supabase
          .from('tickets')
          .select('id, ticket_number, kpi_entry_id, responsible_user_id, opened_at')
          .eq('kpi_applied', true)
          .gte('opened_at', `${period.from}T00:00:00`)
          .lte('opened_at', `${period.to}T23:59:59`)
          .order('opened_at', { ascending: false })
          .limit(50)
      : Promise.resolve({ data: null }),
  ]);

  const localeName = (row: { name_en: string; name_ar: string }) => (locale === 'ar' ? row.name_ar : row.name_en);

  const departments = departmentRows ?? [];
  const teams = teamRows ?? [];
  const users = userRows ?? [];
  const members = memberRows ?? [];
  const definitions = definitionRows ?? [];

  const departmentById = new Map(departments.map((d) => [d.id, d]));
  const teamById = new Map(teams.map((x) => [x.id, x]));
  const userById = new Map(users.map((u) => [u.id, u]));
  const definitionById = new Map(definitions.map((k) => [k.id, k]));

  // Which teams each person belongs to — their primary team plus memberships.
  const teamsOfUser = new Map<string, Set<string>>();
  for (const u of users) if (u.team_id) teamsOfUser.set(u.id, new Set([u.team_id]));
  for (const m of members) {
    const set = teamsOfUser.get(m.user_id) ?? new Set<string>();
    set.add(m.team_id);
    teamsOfUser.set(m.user_id, set);
  }
  const ancestorsOf = (departmentId: string | null | undefined): string[] =>
    departmentId ? (departmentById.get(departmentId)?.ancestry ?? [departmentId]) : [];

  /* ------------------------------------------------------------------------ */
  /* Filters                                                                   */
  /* ------------------------------------------------------------------------ */

  const departmentFilter = params.department && departmentById.has(params.department) ? params.department : '';
  const teamFilter = params.team && teamById.has(params.team) ? params.team : '';
  const subordinateIds = onlyReports
    ? new Set<string>([...((subordinatesResult.data as string[] | null) ?? []), session.profile.id])
    : null;

  const inDepartment = (row: KpiPerformanceRow): boolean => {
    if (!departmentFilter) return true;
    switch (row.subject) {
      case 'department':
        return ancestorsOf(row.department_id).includes(departmentFilter);
      case 'team':
        return ancestorsOf(teamById.get(row.team_id ?? '')?.department_id).includes(departmentFilter);
      case 'user':
        return ancestorsOf(userById.get(row.user_id ?? '')?.department_id).includes(departmentFilter);
      default:
        return ancestorsOf(row.owner_department_id).includes(departmentFilter);
    }
  };

  const inTeam = (row: KpiPerformanceRow): boolean => {
    if (!teamFilter) return true;
    if (row.subject === 'team') return row.team_id === teamFilter;
    if (row.subject === 'user') return teamsOfUser.get(row.user_id ?? '')?.has(teamFilter) ?? false;
    return false;
  };

  const inReports = (row: KpiPerformanceRow): boolean => {
    if (!subordinateIds) return true;
    if (row.subject === 'user') return subordinateIds.has(row.user_id ?? '');
    if (row.subject === 'team') {
      const team = teamById.get(row.team_id ?? '');
      if (team?.leader_id === session.profile.id) return true;
      return members.some((m) => m.team_id === row.team_id && subordinateIds.has(m.user_id));
    }
    if (row.subject === 'department') {
      return users.some((u) => subordinateIds.has(u.id) && ancestorsOf(u.department_id).includes(row.department_id ?? ''));
    }
    return false;
  };

  const allRows = (performanceRows ?? []).filter((row) => inDepartment(row) && inTeam(row) && inReports(row));
  const within = (row: KpiPerformanceRow, from: string, to: string) => row.period_start >= from && row.period_start <= to;
  const current = allRows.filter((row) => within(row, period.from, period.to));
  const previous = allRows.filter((row) => within(row, period.prevFrom, period.prevTo));

  /* ------------------------------------------------------------------------ */
  /* Scorecards                                                                */
  /* ------------------------------------------------------------------------ */

  const keysFor = (row: ScoredResult): string[] => {
    if (view === 'people') return row.subject === 'user' && row.user_id ? [row.user_id] : [];
    if (view === 'teams') {
      if (row.subject === 'team' && row.team_id) return [row.team_id];
      if (row.subject === 'user' && row.user_id) return [...(teamsOfUser.get(row.user_id) ?? [])];
      return [];
    }
    // Departments roll up everything beneath them, at every level.
    if (row.subject === 'department') return ancestorsOf(row.department_id);
    if (row.subject === 'team') return ancestorsOf(teamById.get(row.team_id ?? '')?.department_id);
    if (row.subject === 'user') return ancestorsOf(userById.get(row.user_id ?? '')?.department_id);
    return [];
  };

  const currentScores = scoreBy(current, keysFor);
  const previousScores = scoreBy(previous, keysFor);

  const nameOfSubject = (id: string): { name: string; hint?: string } => {
    if (view === 'people') {
      const u = userById.get(id);
      const dept = u?.department_id ? departmentById.get(u.department_id) : undefined;
      return { name: u?.full_name ?? '—', hint: [u?.job_title, dept ? localeName(dept) : null].filter(Boolean).join(' · ') };
    }
    if (view === 'teams') {
      const team = teamById.get(id);
      const dept = team?.department_id ? departmentById.get(team.department_id) : undefined;
      return { name: team?.name ?? '—', hint: dept ? localeName(dept) : undefined };
    }
    const dept = departmentById.get(id);
    return { name: dept ? localeName(dept) : '—', hint: dept?.code };
  };

  const scorecard = rank(
    [...currentScores.values()].map((score) => ({ score, ...nameOfSubject(score.id) })),
  );

  const overall: Score = combine('all', current);
  const subjectsMeasured = new Set(
    current.map((row) => `${row.subject}:${row.user_id ?? row.team_id ?? row.department_id ?? row.role_id}`),
  ).size;

  // Per KPI: average capped achievement, hit rate, and a six-month line.
  const byKpi = [...scoreBy(current, (row) => [row.kpi_id]).values()]
    .map((score) => {
      const kpi = definitionById.get(score.id);
      const decided = score.achieved + score.atRisk + score.missed;
      const history = months.map((month) => {
        const s = combine(
          score.id,
          allRows.filter((row) => row.kpi_id === score.id && within(row, month.start, month.end)),
        );
        return s.score ?? 0;
      });
      return {
        score,
        name: kpi ? localeName(kpi) : '—',
        unit: kpi?.unit ?? null,
        hitRate: decided > 0 ? Math.round((score.achieved / decided) * 100) : null,
        history,
      };
    })
    .sort((a, b) => (b.score.score ?? -1) - (a.score.score ?? -1));

  const ticketImpacts = ((ticketsResult.data ?? []) as {
    id: string;
    ticket_number: string;
    kpi_entry_id: string | null;
    responsible_user_id: string | null;
    opened_at: string;
  }[]).map((ticket) => {
    const entry = (performanceRows ?? []).find((row) => row.entry_id === ticket.kpi_entry_id);
    return {
      ...ticket,
      person: userById.get(ticket.responsible_user_id ?? '')?.full_name ?? '—',
      kpi: entry ? localeName(entry) : '—',
      value: entry?.actual_value ?? null,
    };
  });

  /* ------------------------------------------------------------------------ */
  /* Options for the forms                                                     */
  /* ------------------------------------------------------------------------ */

  const departmentOptions: Option[] = departments.map((d) => ({
    id: d.id,
    name: `${'— '.repeat(d.depth)}${localeName(d)}`,
  }));
  const teamOptions: Option[] = teams.map((x) => ({ id: x.id, name: x.name }));
  const userOptions: Option[] = users.map((u) => ({ id: u.id, name: u.full_name }));
  const roleOptions: Option[] = (roleRows ?? []).map((r) => ({ id: r.id, name: localeName(r) }));
  const activeKpiOptions: Option[] = definitions
    .filter((k) => !k.archived_at && k.is_active)
    .map((k) => ({ id: k.id, name: `${localeName(k)} (${k.code})` }));

  /* ------------------------------------------------------------------------ */
  /* URLs                                                                      */
  /* ------------------------------------------------------------------------ */

  const query = (overrides: Partial<SearchParams>): Route => {
    const merged: SearchParams = {
      tab,
      view,
      period: period.key,
      from: period.key === 'custom' ? period.from : undefined,
      to: period.key === 'custom' ? period.to : undefined,
      department: departmentFilter || undefined,
      team: teamFilter || undefined,
      who: onlyReports ? 'reports' : undefined,
      archived: showArchived ? '1' : undefined,
      ...overrides,
    };
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(merged)) if (value) search.set(key, value);
    return `/kpis?${search.toString()}` as Route;
  };

  const periodLabel: Record<string, string> = {
    this_month: t.kpiMgmt.periodThisMonth,
    last_month: t.kpiMgmt.periodLastMonth,
    this_quarter: t.kpiMgmt.periodThisQuarter,
    last_quarter: t.kpiMgmt.periodLastQuarter,
    this_year: t.kpiMgmt.periodThisYear,
    custom: t.kpiMgmt.periodCustom,
  };

  const subjectLabel: Record<string, string> = {
    user: t.kpi.subjectUser,
    team: t.kpi.subjectTeam,
    department: t.kpi.subjectDepartment,
    role: t.kpiMgmt.subjectRole,
  };

  const statusTone = (status: string) =>
    status === 'achieved' ? 'success' : status === 'at_risk' ? 'warning' : status === 'missed' ? 'danger' : 'neutral';

  const subjectNameOf = (row: KpiPerformanceRow) => {
    if (row.subject === 'user') return userById.get(row.user_id ?? '')?.full_name ?? '—';
    if (row.subject === 'team') return teamById.get(row.team_id ?? '')?.name ?? '—';
    if (row.subject === 'department') {
      const d = departmentById.get(row.department_id ?? '');
      return d ? localeName(d) : '—';
    }
    const role = (roleRows ?? []).find((r) => r.id === row.role_id);
    return role ? localeName(role) : '—';
  };

  /* ------------------------------------------------------------------------ */
  /* Render                                                                    */
  /* ------------------------------------------------------------------------ */

  const filterBar = (
    <Card className="mb-4">
      <CardBody>
        <form method="get" action="/kpis" className="flex flex-wrap items-end gap-3">
          <input type="hidden" name="tab" value={tab} />
          <input type="hidden" name="view" value={view} />
          {showArchived ? <input type="hidden" name="archived" value="1" /> : null}
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-ink-muted">{t.kpiMgmt.period}</span>
            <Select name="period" defaultValue={period.key} className="w-40">
              {PERIOD_KEYS.map((key) => (
                <option key={key} value={key}>
                  {periodLabel[key]}
                </option>
              ))}
            </Select>
          </label>
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-ink-muted">{t.kpiMgmt.from}</span>
            <Input type="date" name="from" defaultValue={period.from} className="w-40" />
          </label>
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-ink-muted">{t.kpiMgmt.to}</span>
            <Input type="date" name="to" defaultValue={period.to} className="w-40" />
          </label>
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-ink-muted">{t.kpiMgmt.department}</span>
            <Select name="department" defaultValue={departmentFilter} className="w-48">
              <option value="">{t.kpiMgmt.allDepartments}</option>
              {departmentOptions.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </Select>
          </label>
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-ink-muted">{t.users.team}</span>
            <Select name="team" defaultValue={teamFilter} className="w-44">
              <option value="">{t.kpiMgmt.allTeams}</option>
              {teamOptions.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </Select>
          </label>
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-ink-muted">{t.kpiMgmt.audience}</span>
            <Select name="who" defaultValue={onlyReports ? 'reports' : ''} className="w-44">
              <option value="">{t.kpiMgmt.everyone}</option>
              <option value="reports">{t.kpiMgmt.myReports}</option>
            </Select>
          </label>
          <Button type="submit" variant="secondary">
            {t.kpiMgmt.apply}
          </Button>
        </form>
        <p className="mt-2 text-xs text-ink-subtle">
          <DateOnly value={period.from} /> – <DateOnly value={period.to} />
        </p>
      </CardBody>
    </Card>
  );

  return (
    <>
      <PageHeader
        title={t.kpiMgmt.title}
        subtitle={t.kpiMgmt.subtitle}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {canRecord && activeKpiOptions.length > 0 ? (
              <ResultForm
                kpis={activeKpiOptions}
                departments={departmentOptions}
                teams={teamOptions}
                users={userOptions}
                roles={roleOptions}
              />
            ) : null}
            {canManage && departmentOptions.length > 0 ? <LibraryKpiForm departments={departmentOptions} /> : null}
          </div>
        }
      />

      <Tabs
        active={query({}).toString()}
        items={[
          { href: query({ tab: 'performance' }), label: t.kpiMgmt.tabPerformance },
          { href: query({ tab: 'library' }), label: t.kpiMgmt.tabLibrary, count: definitions.filter((k) => !k.archived_at).length },
          { href: query({ tab: 'results' }), label: t.kpiMgmt.tabResults, count: current.length },
          ...(canRecord ? [{ href: query({ tab: 'import' }), label: t.kpiMgmt.tabImport }] : []),
        ]}
      />

      {!canView ? <Notice tone="info">{t.errors.forbidden}</Notice> : null}

      {tab === 'performance' ? (
        <>
          {filterBar}

          <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <StatTile
              label={t.kpiMgmt.overallScore}
              value={overall.score != null ? `${overall.score}%` : '—'}
              tone={toneFor(overall.score) === 'neutral' ? 'brand' : toneFor(overall.score)}
              icon={<Target className="size-4" aria-hidden />}
              hint={t.kpiMgmt.scoreHint}
            />
            <StatTile label={t.kpiMgmt.subjectsMeasured} value={subjectsMeasured} tone="info" />
            <StatTile label={t.kpi.achieved} value={overall.achieved} tone="success" />
            <StatTile label={t.kpi.atRisk} value={overall.atRisk} tone="warning" />
            <StatTile label={t.kpi.missed} value={overall.missed} tone="danger" />
          </div>

          <div className="grid gap-4 xl:grid-cols-3">
            <Card className="xl:col-span-2">
              <CardHeaderRow title={t.kpiMgmt.score} hint={t.kpiMgmt.scoreHint}>
                <div className="flex gap-1">
                  {VIEWS.map((v) => (
                    <Link
                      key={v}
                      href={query({ view: v })}
                      aria-current={v === view ? 'page' : undefined}
                      className={
                        v === view
                          ? 'rounded-lg border border-brand bg-brand/10 px-3 py-1 text-xs font-medium text-brand'
                          : 'rounded-lg border border-border px-3 py-1 text-xs text-ink-muted hover:bg-surface-muted hover:text-ink'
                      }
                    >
                      {v === 'people' ? t.kpiMgmt.people : v === 'teams' ? t.kpiMgmt.teams : t.kpiMgmt.departments}
                    </Link>
                  ))}
                </div>
              </CardHeaderRow>
              {scorecard.length === 0 ? (
                <EmptyState title={t.kpiMgmt.noScores} />
              ) : (
                <Table>
                  <thead>
                    <tr>
                      <Th className="w-10">{t.kpiMgmt.rank}</Th>
                      <Th>{t.common.name}</Th>
                      <Th className="w-56">{t.kpiMgmt.score}</Th>
                      <Th className="text-end">{t.kpiMgmt.trend}</Th>
                      <Th className="text-end">{t.kpiMgmt.kpisMeasured}</Th>
                      <Th>{t.common.status}</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {scorecard.map((row, index) => {
                      const before = previousScores.get(row.score.id)?.score ?? null;
                      const delta = row.score.score != null && before != null ? Math.round((row.score.score - before) * 10) / 10 : null;
                      return (
                        <Tr key={row.score.id}>
                          <Td className="tnum text-ink-muted">{row.score.score != null ? index + 1 : '—'}</Td>
                          <Td>
                            <div className="flex items-center gap-2">
                              {view === 'people' ? <Avatar name={row.name} /> : null}
                              <div className="min-w-0">
                                <p className="truncate font-medium text-ink">{row.name}</p>
                                {row.hint ? <p className="truncate text-xs text-ink-subtle">{row.hint}</p> : null}
                              </div>
                            </div>
                          </Td>
                          <Td>
                            {row.score.score != null ? (
                              <Meter
                                value={Math.min(row.score.score, 100)}
                                label={`${row.score.score}%`}
                                tone={toneFor(row.score.score) === 'neutral' ? 'brand' : toneFor(row.score.score)}
                              />
                            ) : (
                              <span className="text-xs text-ink-subtle">{t.kpiStatus.pending}</span>
                            )}
                          </Td>
                          <Td className="tnum text-end text-xs">
                            {delta == null ? (
                              <span className="text-ink-subtle">—</span>
                            ) : (
                              <span className={delta > 0 ? 'text-success' : delta < 0 ? 'text-danger' : 'text-ink-subtle'}>
                                {delta > 0 ? '▲' : delta < 0 ? '▼' : '■'} {Math.abs(delta)}
                              </span>
                            )}
                          </Td>
                          <Td className="tnum text-end text-ink-muted">{row.score.kpis}</Td>
                          <Td>
                            <div className="flex flex-wrap gap-1">
                              {row.score.achieved > 0 ? <Badge tone="success">{row.score.achieved}</Badge> : null}
                              {row.score.atRisk > 0 ? <Badge tone="warning">{row.score.atRisk}</Badge> : null}
                              {row.score.missed > 0 ? <Badge tone="danger">{row.score.missed}</Badge> : null}
                            </div>
                          </Td>
                        </Tr>
                      );
                    })}
                  </tbody>
                </Table>
              )}
            </Card>

            <div className="space-y-4">
              <Card>
                <CardHeaderRow title={t.kpiMgmt.byKpi} hint={t.kpiMgmt.history} />
                {byKpi.length === 0 ? (
                  <EmptyState title={t.kpiMgmt.noScores} />
                ) : (
                  <ul className="divide-y divide-border">
                    {byKpi.map((row) => (
                      <li key={row.score.id} className="flex items-center justify-between gap-3 px-5 py-3">
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium text-ink">{row.name}</p>
                          <p className="text-xs text-ink-subtle">
                            {t.kpiMgmt.avgAchievement}: {row.score.score != null ? `${row.score.score}%` : '—'} ·{' '}
                            {t.kpiMgmt.hitRate}: {row.hitRate != null ? `${row.hitRate}%` : '—'}
                          </p>
                        </div>
                        <Sparkline values={row.history} label={row.name} />
                      </li>
                    ))}
                  </ul>
                )}
              </Card>

              {can(session, 'tickets.view') ? (
                <Card>
                  <CardHeaderRow title={t.kpiMgmt.ticketImpacts} hint={t.kpiMgmt.ticketImpactsHint} />
                  {ticketImpacts.length === 0 ? (
                    <EmptyState title={t.kpiMgmt.noTicketImpacts} />
                  ) : (
                    <ul className="divide-y divide-border">
                      {ticketImpacts.map((ticket) => (
                        <li key={ticket.id} className="flex items-center justify-between gap-3 px-5 py-3 text-sm">
                          <div className="min-w-0">
                            <p className="truncate font-medium text-ink" dir="ltr">
                              {ticket.ticket_number}
                            </p>
                            <p className="truncate text-xs text-ink-subtle">
                              {ticket.person} · {ticket.kpi}
                            </p>
                          </div>
                          <span className="tnum shrink-0 text-xs text-danger">{ticket.value ?? '—'}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </Card>
              ) : null}
            </div>
          </div>
        </>
      ) : null}

      {tab === 'library' ? (
        <Card>
          <CardHeaderRow title={t.kpiMgmt.tabLibrary} hint={t.kpi.directionHint}>
            <Link href={query({ archived: showArchived ? undefined : '1' })} className="text-xs text-brand hover:underline">
              {showArchived ? t.kpiMgmt.tabLibrary : t.kpiMgmt.showArchived}
            </Link>
          </CardHeaderRow>
          {departmentOptions.length === 0 ? (
            <EmptyState title={t.kpiMgmt.noDepartments} />
          ) : definitions.filter((k) => (showArchived ? k.archived_at : !k.archived_at)).length === 0 ? (
            <EmptyState title={t.kpi.noKpis} />
          ) : (
            <Table>
              <thead>
                <tr>
                  <Th>{t.common.name}</Th>
                  <Th>{t.kpiMgmt.owner}</Th>
                  <Th>{t.kpi.frequency}</Th>
                  <Th>{t.kpi.direction}</Th>
                  <Th className="text-end">{t.kpi.defaultTarget}</Th>
                  <Th className="text-end">{t.kpiMgmt.weight}</Th>
                  <Th>{t.kpiMgmt.defaultSubject}</Th>
                  <Th>{t.common.status}</Th>
                  {canManage ? <Th className="text-end">{t.common.actions}</Th> : null}
                </tr>
              </thead>
              <tbody>
                {definitions
                  .filter((k) => (showArchived ? k.archived_at : !k.archived_at))
                  .map((kpi) => {
                    const owner = departmentById.get(kpi.department_id);
                    return (
                      <Tr key={kpi.id}>
                        <Td className="font-medium">
                          {localeName(kpi)}
                          <span className="block text-xs text-ink-subtle" dir="ltr">
                            {kpi.code}
                          </span>
                        </Td>
                        <Td className="text-ink-muted">
                          {owner ? (
                            <Link href={`/departments/${owner.id}?tab=kpi`} className="text-brand hover:underline">
                              {localeName(owner)}
                            </Link>
                          ) : (
                            '—'
                          )}
                        </Td>
                        <Td className="text-ink-muted">{t.kpiFrequency[kpi.frequency]}</Td>
                        <Td className="text-ink-muted">{t.kpiDirection[kpi.direction]}</Td>
                        <Td className="tnum text-end text-ink-muted">
                          {kpi.default_target ?? '—'}
                          {kpi.unit ? <span className="ms-1 text-xs">{kpi.unit}</span> : null}
                        </Td>
                        <Td className="tnum text-end text-ink-muted">{kpi.weight ?? 1}</Td>
                        <Td className="text-ink-muted">{subjectLabel[kpi.default_subject ?? 'user']}</Td>
                        <Td>
                          {kpi.archived_at ? (
                            <Badge tone="neutral">{t.kpiMgmt.archived}</Badge>
                          ) : (
                            <Badge tone={kpi.is_active ? 'success' : 'neutral'}>
                              {kpi.is_active ? t.common.active : t.common.inactive}
                            </Badge>
                          )}
                        </Td>
                        {canManage ? (
                          <Td>
                            <div className="flex items-center justify-end gap-1">
                              {!kpi.archived_at ? (
                                <LibraryKpiForm
                                  departments={departmentOptions}
                                  kpi={{
                                    id: kpi.id,
                                    department_id: kpi.department_id,
                                    code: kpi.code,
                                    name_en: kpi.name_en,
                                    name_ar: kpi.name_ar,
                                    unit: kpi.unit,
                                    frequency: kpi.frequency,
                                    direction: kpi.direction,
                                    default_target: kpi.default_target,
                                    weight: kpi.weight ?? 1,
                                    default_subject: kpi.default_subject ?? 'user',
                                    description: kpi.description,
                                    sort_order: kpi.sort_order,
                                    is_active: kpi.is_active,
                                  }}
                                />
                              ) : null}
                              <ActionButton
                                action={archiveKpiDefinition}
                                fields={kpi.archived_at ? { id: kpi.id, restore: '1' } : { id: kpi.id }}
                                label={kpi.archived_at ? t.kpiMgmt.restore : t.kpiMgmt.archive}
                                icon={kpi.archived_at ? 'restore' : 'archive'}
                                confirm={kpi.archived_at ? undefined : t.common.confirm}
                                iconOnly
                              />
                            </div>
                          </Td>
                        ) : null}
                      </Tr>
                    );
                  })}
              </tbody>
            </Table>
          )}
        </Card>
      ) : null}

      {tab === 'results' ? (
        <>
          {filterBar}
          <Card>
            <CardHeaderRow title={t.kpi.results} hint={t.kpi.resultsHint} />
            {current.length === 0 ? (
              <EmptyState title={t.kpiMgmt.noScores} />
            ) : (
              <Table>
                <thead>
                  <tr>
                    <Th>{t.kpi.title}</Th>
                    <Th>{t.kpi.subject}</Th>
                    <Th>{t.kpi.period}</Th>
                    <Th className="text-end">{t.kpi.target}</Th>
                    <Th className="text-end">{t.kpi.actual}</Th>
                    <Th className="text-end">{t.kpi.achievement}</Th>
                    <Th>{t.common.status}</Th>
                    <Th>{t.common.notes}</Th>
                  </tr>
                </thead>
                <tbody>
                  {current.slice(0, 500).map((row) => (
                    <Tr key={row.entry_id}>
                      <Td className="font-medium">{localeName(row)}</Td>
                      <Td className="text-ink-muted">
                        <span className="text-xs text-ink-subtle">{subjectLabel[row.subject]} · </span>
                        {subjectNameOf(row)}
                      </Td>
                      <Td className="text-ink-muted">
                        <DateOnly value={row.period_start} /> – <DateOnly value={row.period_end} />
                      </Td>
                      <Td className="tnum text-end text-ink-muted">{row.target_value ?? '—'}</Td>
                      <Td className="tnum text-end">{row.actual_value ?? '—'}</Td>
                      <Td className="tnum text-end font-medium">
                        {row.achievement_pct != null ? `${row.achievement_pct}%` : '—'}
                      </Td>
                      <Td>
                        <Badge tone={statusTone(row.status)}>{t.kpiStatus[row.status]}</Badge>
                      </Td>
                      <Td className="max-w-56 truncate text-xs text-ink-subtle">{row.note ?? ''}</Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>
            )}
          </Card>
        </>
      ) : null}

      {tab === 'import' && canRecord ? (
        <Card>
          <CardHeaderRow title={t.kpiMgmt.importTitle} hint={t.kpiMgmt.importHint}>
            <ButtonLink href="/kpis/template" variant="secondary" size="sm" prefetch={false}>
              <Download className="size-4" aria-hidden />
              {t.kpiMgmt.downloadTemplate}
            </ButtonLink>
          </CardHeaderRow>
          <CardBody>
            <ImportResultsForm />
          </CardBody>
        </Card>
      ) : null}
    </>
  );
}
