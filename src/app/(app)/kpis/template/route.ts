import { NextResponse } from 'next/server';
import { requirePermission } from '@/lib/auth/session';
import { KPI_IMPORT_COLUMNS } from '@/lib/kpi/scorecard';

/** The CSV the KPI import expects, with one example row per subject type. */
export async function GET() {
  await requirePermission('kpi.record');

  const lines = [
    KPI_IMPORT_COLUMNS.join(','),
    'confirmation_rate,user,agent@example.com,2026-11-01,2026-11-30,85,88,',
    'confirmation_rate,team,CONF-A,2026-11-01,2026-11-30,85,82,',
    'avg_response_minutes,department,OPS,2026-11-01,2026-11-30,15,18,"Lower is better"',
  ];

  // BOM so Excel opens it as UTF-8 and Arabic notes survive.
  return new NextResponse('﻿' + lines.join('\r\n') + '\r\n', {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="kpi-results-template.csv"',
    },
  });
}
