import Link from 'next/link';
import type { Route } from 'next';
import { ChevronRight } from 'lucide-react';
import { requirePermission } from '@/lib/auth/session';
import { getDictionary, getLocale } from '@/i18n/server';
import { createServerSupabase } from '@/lib/supabase/server';
import type { Dictionary } from '@/i18n/dictionaries/en';
import {
  Avatar,
  Badge,
  Breadcrumb,
  Card,
  CardBody,
  CardHeaderRow,
  EmptyState,
  Notice,
  PageHeader,
  StatTile,
  Tabs,
  type Tone,
} from '@/components/ui';

/**
 * §Organization Hierarchy — Company → Managers → Team leads → Agents.
 *
 * A person's place in the chart comes from three lines of authority, in this
 * order of precedence: their direct manager, the leader of their team, and the
 * manager of their department (or the nearest department above it that has
 * one). That is the same relation `app.manages_user` uses in the database to
 * decide which orders a supervisor sees with `orders.view.team`, so this chart
 * is a faithful picture of who can see whose work.
 */

type Level = 'admin' | 'manager' | 'lead' | 'agent';
type Via = 'manager' | 'team' | 'department';

type Person = {
  id: string;
  company_id: string | null;
  full_name: string;
  job_title: string | null;
  status: string;
  manager_id: string | null;
  department_id: string | null;
  team_id: string | null;
  roles: { code: string; name: string }[];
};

type Node = {
  person: Person;
  via: Via | null;
  children: Node[];
  total: number;
  level: Level;
};

const ADMIN_ROLES = new Set(['super_admin', 'system_admin', 'company_admin']);

const LEVEL_TONE: Record<Level, Tone> = {
  admin: 'brand',
  manager: 'info',
  lead: 'warning',
  agent: 'neutral',
};

export default async function HierarchyPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string }>;
}) {
  const session = await requirePermission('users.view');
  const { view: viewParam } = await searchParams;
  const view = viewParam === 'department' ? 'department' : 'reporting';
  const t = await getDictionary();
  const locale = await getLocale();
  const supabase = await createServerSupabase();

  const [{ data: userRows }, { data: departmentRows }, { data: teamRows }, { data: memberRows }, companiesResult] =
    await Promise.all([
      supabase
        .from('app_users')
        .select('id, company_id, full_name, job_title, status, manager_id, department_id, team_id, user_roles(roles(code, name_en, name_ar))')
        .is('archived_at', null)
        .eq('user_type', 'company')
        .eq('is_platform_admin', false)
        .order('full_name'),
      supabase
        .from('department_tree')
        .select('id, company_id, name_en, name_ar, code, depth, manager_id, ancestry, user_count')
        .is('archived_at', null)
        .order('path'),
      supabase.from('teams').select('id, name, department_id, leader_id').is('archived_at', null).order('name'),
      supabase.from('team_members').select('team_id, user_id'),
      session.profile.company_id
        ? Promise.resolve({ data: null })
        : supabase.from('companies').select('id, name_en, name_ar').is('archived_at', null).order('name_en'),
    ]);

  const localeName = (row: { name_en: string; name_ar: string }) => (locale === 'ar' ? row.name_ar : row.name_en);

  type RoleJoin = { roles: { code: string; name_en: string; name_ar: string } | null };
  const people: Person[] = (userRows ?? []).map((row) => ({
    id: row.id,
    company_id: row.company_id,
    full_name: row.full_name,
    job_title: row.job_title,
    status: row.status,
    manager_id: row.manager_id,
    department_id: row.department_id,
    team_id: row.team_id,
    roles: ((row.user_roles ?? []) as unknown as RoleJoin[])
      .map((ur) => ur.roles)
      .filter((r): r is NonNullable<RoleJoin['roles']> => r != null)
      .map((r) => ({ code: r.code, name: localeName(r) })),
  }));

  const departments = departmentRows ?? [];
  const teams = teamRows ?? [];
  const members = memberRows ?? [];
  const personById = new Map(people.map((p) => [p.id, p]));
  const departmentById = new Map(departments.map((d) => [d.id, d]));

  /* ------------------------------------------------------------------------ */
  /* Effective parent: manager → team leader → department manager              */
  /* ------------------------------------------------------------------------ */

  const teamsOf = (person: Person): string[] => {
    const ids = new Set<string>();
    if (person.team_id) ids.add(person.team_id);
    for (const m of members) if (m.user_id === person.id) ids.add(m.team_id);
    return [...ids];
  };

  const parentOf = new Map<string, { id: string; via: Via }>();
  for (const person of people) {
    if (person.manager_id && person.manager_id !== person.id && personById.has(person.manager_id)) {
      parentOf.set(person.id, { id: person.manager_id, via: 'manager' });
      continue;
    }
    const leader = teamsOf(person)
      .map((teamId) => teams.find((x) => x.id === teamId)?.leader_id)
      .find((id) => id && id !== person.id && personById.has(id));
    if (leader) {
      parentOf.set(person.id, { id: leader, via: 'team' });
      continue;
    }
    const chain = person.department_id ? [...(departmentById.get(person.department_id)?.ancestry ?? [])].reverse() : [];
    const deptManager = chain
      .map((deptId) => departmentById.get(deptId)?.manager_id)
      .find((id) => id && id !== person.id && personById.has(id));
    if (deptManager) parentOf.set(person.id, { id: deptManager, via: 'department' });
  }

  // Break any loop the three lines create together (A manages B's department
  // while B is A's direct manager): the first person found on a cycle becomes
  // a root rather than disappearing from the chart.
  for (const person of people) {
    const seen = new Set<string>([person.id]);
    let cursor = parentOf.get(person.id)?.id;
    while (cursor) {
      if (seen.has(cursor)) {
        parentOf.delete(person.id);
        break;
      }
      seen.add(cursor);
      cursor = parentOf.get(cursor)?.id;
    }
  }

  const childrenOf = new Map<string, Person[]>();
  const roots: Person[] = [];
  for (const person of people) {
    const parent = parentOf.get(person.id);
    if (parent) {
      const list = childrenOf.get(parent.id) ?? [];
      list.push(person);
      childrenOf.set(parent.id, list);
    } else roots.push(person);
  }

  const build = (person: Person): Node => {
    const children = (childrenOf.get(person.id) ?? []).map(build);
    // Larger branches first, so managers sit above individual contributors.
    children.sort((a, b) => b.total - a.total || a.person.full_name.localeCompare(b.person.full_name));
    const total = children.reduce((sum, child) => sum + 1 + child.total, 0);
    const level: Level = person.roles.some((r) => ADMIN_ROLES.has(r.code))
      ? 'admin'
      : children.some((child) => child.children.length > 0)
        ? 'manager'
        : children.length > 0
          ? 'lead'
          : 'agent';
    return { person, via: parentOf.get(person.id)?.via ?? null, children, total, level };
  };

  const forest = roots.map(build).sort((a, b) => {
    const order: Level[] = ['admin', 'manager', 'lead', 'agent'];
    return order.indexOf(a.level) - order.indexOf(b.level) || b.total - a.total;
  });

  const levelCounts: Record<Level, number> = { admin: 0, manager: 0, lead: 0, agent: 0 };
  const countLevels = (node: Node) => {
    levelCounts[node.level]++;
    node.children.forEach(countLevels);
  };
  forest.forEach(countLevels);

  const companies = companiesResult.data ?? [];
  const companyName = (id: string | null) => {
    const row = companies.find((c) => c.id === id);
    return row ? localeName(row) : (session.company ? localeName(session.company) : '');
  };

  const companyIds = [...new Set(people.map((p) => p.company_id))];

  return (
    <>
      <PageHeader
        breadcrumb={<Breadcrumb items={[{ label: t.nav.users, href: '/users' }, { label: t.hierarchy.title }]} />}
        title={t.hierarchy.title}
        subtitle={t.hierarchy.subtitle}
      />

      <Tabs
        active={`/users/hierarchy?view=${view}`}
        items={[
          { href: '/users/hierarchy?view=reporting', label: t.hierarchy.byReporting },
          { href: '/users/hierarchy?view=department', label: t.hierarchy.byDepartment },
        ]}
      />

      <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile label={t.hierarchy.levelAdmin} value={levelCounts.admin} tone="brand" hint={t.hierarchy.seesAll} />
        <StatTile label={t.hierarchy.levelManager} value={levelCounts.manager} tone="info" hint={t.hierarchy.seesDepartment} />
        <StatTile label={t.hierarchy.levelLead} value={levelCounts.lead} tone="warning" hint={t.hierarchy.seesTeam} />
        <StatTile label={t.hierarchy.levelAgent} value={levelCounts.agent} tone="neutral" hint={t.hierarchy.seesOwn} />
      </div>

      <Notice tone="info">{t.hierarchy.visibilityNote}</Notice>

      <div className="mt-4 space-y-4">
        {people.length === 0 ? (
          <Card>
            <EmptyState title={t.hierarchy.noUsers} />
          </Card>
        ) : view === 'reporting' ? (
          companyIds.map((companyId) => {
            const trees = forest.filter((node) => node.person.company_id === companyId);
            return (
              <Card key={companyId ?? 'none'}>
                <CardHeaderRow
                  title={companyName(companyId) || t.hierarchy.topLevel}
                  hint={`${people.filter((p) => p.company_id === companyId).length} ${t.hierarchy.people}`}
                />
                <CardBody>
                  <ul className="space-y-2">
                    {trees.map((node) => (
                      <TreeNode key={node.person.id} node={node} depth={0} t={t} />
                    ))}
                  </ul>
                </CardBody>
              </Card>
            );
          })
        ) : (
          <>
            {departments.map((dept) => {
              const deptTeams = teams.filter((x) => x.department_id === dept.id);
              const inTeams = new Set(deptTeams.flatMap((x) => [
                ...people.filter((p) => p.team_id === x.id).map((p) => p.id),
                ...members.filter((m) => m.team_id === x.id).map((m) => m.user_id),
              ]));
              const loose = people.filter((p) => p.department_id === dept.id && !inTeams.has(p.id) && p.id !== dept.manager_id);
              const manager = dept.manager_id ? personById.get(dept.manager_id) : undefined;
              return (
                <Card key={dept.id} style={{ marginInlineStart: `${dept.depth * 1.5}rem` }}>
                  <CardHeaderRow
                    title={localeName(dept)}
                    hint={`${dept.code} · ${dept.user_count} ${t.hierarchy.people}`}
                  >
                    {manager ? (
                      <span className="flex items-center gap-2 text-xs text-ink-muted">
                        {t.hierarchy.manager}:
                        <Avatar name={manager.full_name} />
                        <span className="font-medium text-ink">{manager.full_name}</span>
                      </span>
                    ) : null}
                    <Link href={`/departments/${dept.id}` as Route} className="text-xs text-brand hover:underline">
                      {t.common.view}
                    </Link>
                  </CardHeaderRow>
                  <CardBody className="space-y-3">
                    {deptTeams.map((team) => {
                      const leader = team.leader_id ? personById.get(team.leader_id) : undefined;
                      const teamPeople = people.filter(
                        (p) =>
                          p.id !== team.leader_id &&
                          (p.team_id === team.id || members.some((m) => m.team_id === team.id && m.user_id === p.id)),
                      );
                      return (
                        <div key={team.id} className="rounded-lg border border-border p-3">
                          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                            <p className="text-sm font-medium text-ink">{team.name}</p>
                            {leader ? (
                              <span className="flex items-center gap-1.5 text-xs text-ink-muted">
                                {t.hierarchy.leader}: <span className="font-medium text-ink">{leader.full_name}</span>
                              </span>
                            ) : null}
                          </div>
                          <PeopleChips people={teamPeople} />
                        </div>
                      );
                    })}
                    {loose.length > 0 ? <PeopleChips people={loose} /> : null}
                    {deptTeams.length === 0 && loose.length === 0 ? (
                      <p className="text-xs text-ink-subtle">{t.common.noResults}</p>
                    ) : null}
                  </CardBody>
                </Card>
              );
            })}
            {(() => {
              const orphans = people.filter((p) => !p.department_id);
              return orphans.length > 0 ? (
                <Card>
                  <CardHeaderRow title={t.hierarchy.noDepartment} hint={`${orphans.length} ${t.hierarchy.people}`} />
                  <CardBody>
                    <PeopleChips people={orphans} />
                  </CardBody>
                </Card>
              ) : null;
            })()}
          </>
        )}
      </div>
    </>
  );
}

function levelLabel(t: Dictionary, level: Level): string {
  return level === 'admin'
    ? t.hierarchy.levelAdmin
    : level === 'manager'
      ? t.hierarchy.levelManager
      : level === 'lead'
        ? t.hierarchy.levelLead
        : t.hierarchy.levelAgent;
}

function viaLabel(t: Dictionary, via: Via): string {
  return via === 'manager' ? t.hierarchy.viaManager : via === 'team' ? t.hierarchy.viaTeam : t.hierarchy.viaDepartment;
}

function PersonRow({ node, t }: { node: Node; t: Dictionary }) {
  const { person } = node;
  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
      <Avatar name={person.full_name} />
      <div className="min-w-0">
        <p className="truncate text-sm font-medium text-ink">{person.full_name}</p>
        <p className="truncate text-xs text-ink-subtle">
          {[person.job_title, ...person.roles.map((r) => r.name)].filter(Boolean).join(' · ') || '—'}
        </p>
      </div>
      <Badge tone={LEVEL_TONE[node.level]}>{levelLabel(t, node.level)}</Badge>
      {node.via ? <span className="text-xs text-ink-subtle">({viaLabel(t, node.via)})</span> : null}
      {node.children.length > 0 ? (
        <span className="tnum ms-auto text-xs text-ink-muted">
          {t.hierarchy.directReports}: {node.children.length} · {t.hierarchy.totalReports}: {node.total}
        </span>
      ) : null}
    </div>
  );
}

/** Collapsible branch. Native <details>, so it works without client JS. */
function TreeNode({ node, depth, t }: { node: Node; depth: number; t: Dictionary }) {
  if (node.children.length === 0) {
    return (
      <li className="flex items-center gap-2 rounded-lg border border-border px-3 py-2 ps-9">
        <PersonRow node={node} t={t} />
      </li>
    );
  }

  return (
    <li>
      <details open={depth < 2} className="group rounded-lg border border-border">
        <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 hover:bg-surface-muted">
          <ChevronRight className="size-4 shrink-0 text-ink-subtle transition-transform group-open:rotate-90 rtl:-scale-x-100 rtl:group-open:rotate-90" aria-hidden />
          <PersonRow node={node} t={t} />
        </summary>
        <ul className="space-y-2 border-t border-border py-2 pe-2 ps-6">
          {node.children.map((child) => (
            <TreeNode key={child.person.id} node={child} depth={depth + 1} t={t} />
          ))}
        </ul>
      </details>
    </li>
  );
}

function PeopleChips({ people }: { people: Person[] }) {
  if (people.length === 0) return null;
  return (
    <ul className="flex flex-wrap gap-2">
      {people.map((p) => (
        <li key={p.id} className="flex items-center gap-2 rounded-full border border-border py-1 pe-3 ps-1 text-xs">
          <Avatar name={p.full_name} />
          <span className="font-medium text-ink">{p.full_name}</span>
          {p.job_title ? <span className="text-ink-subtle">{p.job_title}</span> : null}
        </li>
      ))}
    </ul>
  );
}
