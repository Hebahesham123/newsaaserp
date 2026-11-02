/**
 * KPI scorecards — how a person, team or department is doing over a period.
 *
 * Achievement per result comes from `kpi_performance`, which already accounts
 * for direction. This module only combines results: a weighted average where
 * each KPI's weight decides how much it counts, and each result is capped at
 * 150% so one runaway number cannot hide a miss elsewhere.
 *
 * Teams and departments roll up their people. "How is the team performing?"
 * is answered by what its members achieved as well as by any result recorded
 * against the team itself.
 */

export type PeriodKey = 'this_month' | 'last_month' | 'this_quarter' | 'last_quarter' | 'this_year' | 'custom';

export const PERIOD_KEYS: PeriodKey[] = [
  'this_month',
  'last_month',
  'this_quarter',
  'last_quarter',
  'this_year',
  'custom',
];

export type Period = {
  key: PeriodKey;
  from: string;
  to: string;
  /** The equal-length window just before, for the trend arrow. */
  prevFrom: string;
  prevTo: string;
};

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function iso(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function parseIso(value: string): Date {
  const [y, m, d] = value.split('-').map(Number);
  return new Date(y, m - 1, d);
}

/** Resolves a period from the URL. `now` is a parameter so it is read once. */
export function resolvePeriod(
  key: string | undefined,
  now: Date,
  customFrom?: string,
  customTo?: string,
): Period {
  const y = now.getFullYear();
  const m = now.getMonth();
  const quarterStart = Math.floor(m / 3) * 3;

  let resolved: PeriodKey = (PERIOD_KEYS as string[]).includes(key ?? '') ? (key as PeriodKey) : 'this_month';
  let from: Date;
  let to: Date;

  switch (resolved) {
    case 'last_month':
      from = new Date(y, m - 1, 1);
      to = new Date(y, m, 0);
      break;
    case 'this_quarter':
      from = new Date(y, quarterStart, 1);
      to = new Date(y, quarterStart + 3, 0);
      break;
    case 'last_quarter':
      from = new Date(y, quarterStart - 3, 1);
      to = new Date(y, quarterStart, 0);
      break;
    case 'this_year':
      from = new Date(y, 0, 1);
      to = new Date(y, 11, 31);
      break;
    case 'custom':
      if (customFrom && customTo && ISO_DATE.test(customFrom) && ISO_DATE.test(customTo) && customFrom <= customTo) {
        from = parseIso(customFrom);
        to = parseIso(customTo);
        break;
      }
      resolved = 'this_month';
      from = new Date(y, m, 1);
      to = new Date(y, m + 1, 0);
      break;
    default:
      from = new Date(y, m, 1);
      to = new Date(y, m + 1, 0);
  }

  const days = Math.round((to.getTime() - from.getTime()) / 86_400_000) + 1;
  const prevTo = new Date(from.getFullYear(), from.getMonth(), from.getDate() - 1);
  const prevFrom = new Date(prevTo.getFullYear(), prevTo.getMonth(), prevTo.getDate() - days + 1);

  return { key: resolved, from: iso(from), to: iso(to), prevFrom: iso(prevFrom), prevTo: iso(prevTo) };
}

/** The first day of each of the last `count` months, oldest first. */
export function recentMonths(now: Date, count: number): { start: string; end: string; label: string }[] {
  const out: { start: string; end: string; label: string }[] = [];
  for (let i = count - 1; i >= 0; i--) {
    const start = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const end = new Date(start.getFullYear(), start.getMonth() + 1, 0);
    out.push({ start: iso(start), end: iso(end), label: `${start.getMonth() + 1}/${String(start.getFullYear()).slice(2)}` });
  }
  return out;
}

export type ScoredResult = {
  kpi_id: string;
  subject: 'department' | 'team' | 'user' | 'role';
  department_id: string | null;
  team_id: string | null;
  user_id: string | null;
  role_id: string | null;
  achievement_pct: number | null;
  weight: number | null;
  status: string;
};

export type Score = {
  id: string;
  /** Weighted achievement, or null when nothing in the window was scorable. */
  score: number | null;
  results: number;
  kpis: number;
  achieved: number;
  atRisk: number;
  missed: number;
};

const CAP = 150;

/** Weighted, capped average across a set of results. */
export function combine(id: string, rows: ScoredResult[]): Score {
  let weighted = 0;
  let weights = 0;
  const kpis = new Set<string>();
  let achieved = 0;
  let atRisk = 0;
  let missed = 0;

  for (const row of rows) {
    kpis.add(row.kpi_id);
    if (row.status === 'achieved') achieved++;
    else if (row.status === 'at_risk') atRisk++;
    else if (row.status === 'missed') missed++;

    if (row.achievement_pct == null) continue;
    const w = Number(row.weight ?? 1) || 1;
    weighted += Math.min(Number(row.achievement_pct), CAP) * w;
    weights += w;
  }

  return {
    id,
    score: weights > 0 ? Math.round((weighted / weights) * 10) / 10 : null,
    results: rows.length,
    kpis: kpis.size,
    achieved,
    atRisk,
    missed,
  };
}

/** Groups results under every subject id `keysOf` returns for them, then scores each group. */
export function scoreBy(rows: ScoredResult[], keysOf: (row: ScoredResult) => string[]): Map<string, Score> {
  const groups = new Map<string, ScoredResult[]>();
  for (const row of rows) {
    for (const key of keysOf(row)) {
      const list = groups.get(key);
      if (list) list.push(row);
      else groups.set(key, [row]);
    }
  }
  const out = new Map<string, Score>();
  for (const [key, list] of groups) out.set(key, combine(key, list));
  return out;
}

/** Highest score first; unscored subjects last, then by name. */
export function rank<T extends { score: Score; name: string }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => {
    const sa = a.score.score;
    const sb = b.score.score;
    if (sa == null && sb == null) return a.name.localeCompare(b.name);
    if (sa == null) return 1;
    if (sb == null) return -1;
    return sb - sa;
  });
}

export function toneFor(score: number | null): 'success' | 'warning' | 'danger' | 'neutral' {
  if (score == null) return 'neutral';
  if (score >= 100) return 'success';
  if (score >= 80) return 'warning';
  return 'danger';
}

/* -------------------------------------------------------------------------- */
/* CSV                                                                        */
/* -------------------------------------------------------------------------- */

export const KPI_IMPORT_COLUMNS = [
  'kpi_code',
  'subject_type',
  'subject',
  'period_start',
  'period_end',
  'target',
  'actual',
  'note',
] as const;

/** Minimal RFC 4180 reader: quoted fields, escaped quotes, CRLF or LF. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const src = text.replace(/^﻿/, '');

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.some((cell) => cell.trim() !== '')) rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.some((cell) => cell.trim() !== '')) rows.push(row);
  return rows;
}
