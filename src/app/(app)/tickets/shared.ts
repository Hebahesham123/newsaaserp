import type { Tone } from '@/components/ui';

/** Severity colour, shared by the list, board, detail and raise dialog. */
export function priorityTone(priority: string): Tone {
  switch (priority) {
    case 'urgent':
      return 'danger';
    case 'high':
      return 'warning';
    case 'medium':
      return 'info';
    default:
      return 'neutral';
  }
}

/** "3h 20m" / "2d 4h" — enough precision to act on, no more. */
export function formatHours(hours: number | null | undefined): string {
  if (hours == null || !Number.isFinite(hours)) return '—';
  const abs = Math.abs(hours);
  if (abs >= 48) return `${Math.floor(abs / 24)}d ${Math.round(abs % 24)}h`;
  const h = Math.floor(abs);
  const m = Math.round((abs - h) * 60);
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

/**
 * Where a ticket stands against its SLA right now. The due time is fixed when
 * the ticket is raised; a ticket that is resolved stops the clock.
 */
export function slaState(row: {
  sla_due_at: string | null;
  sla_breached: boolean;
  resolved_at: string | null;
}, now: number): { kind: 'none' | 'ok' | 'overdue'; hours: number | null } {
  if (!row.sla_due_at) return { kind: row.sla_breached ? 'overdue' : 'none', hours: null };
  const end = row.resolved_at ? new Date(row.resolved_at).getTime() : now;
  const diff = (new Date(row.sla_due_at).getTime() - end) / 3_600_000;
  return { kind: diff < 0 || row.sla_breached ? 'overdue' : 'ok', hours: diff };
}
