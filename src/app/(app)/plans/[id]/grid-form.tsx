'use client';

import { useState, useTransition } from 'react';
import { toast } from 'sonner';
import { useI18n } from '@/i18n/provider';
import { Button, Input, Select } from '@/components/ui';
import type { ActionState } from '@/lib/forms';
import { EMPTY_STATE } from '@/lib/forms';
import { savePlanGrid } from '../actions';

export type GridRow = {
  id: string;
  name: string;
  kind: 'module' | 'feature' | 'limit';
  choice: string;
  limit: number | null;
};

/**
 * One plan's column of the comparison grid as an editable form. Every row is a
 * select of the five cell shapes 0023 models; limits add a number, blank for
 * unlimited.
 */
export function PlanGridForm({
  planId,
  groups,
}: {
  planId: string;
  groups: { label: string; rows: GridRow[] }[];
}) {
  const { t } = useI18n();
  const s = t.subscriptions;
  const [pending, startTransition] = useTransition();
  const [state, setState] = useState<ActionState>(EMPTY_STATE);
  const [choices, setChoices] = useState<Record<string, string>>(() =>
    Object.fromEntries(groups.flatMap((group) => group.rows.map((row) => [row.id, row.choice]))),
  );

  function submit(formData: FormData) {
    startTransition(async () => {
      const result = await savePlanGrid(EMPTY_STATE, formData);
      setState(result);
      if (result.ok) toast.success(s.gridSaved);
      else if (result.error) toast.error(result.error);
    });
  }

  const options = (kind: GridRow['kind']) => [
    { value: 'yes', label: s.included },
    { value: 'no', label: s.notIncluded },
    { value: 'addon', label: s.addon },
    ...(kind === 'limit'
      ? []
      : [
          { value: 'basic', label: s.tierBasic },
          { value: 'standard', label: s.tierStandard },
          { value: 'advanced', label: s.tierAdvanced },
        ]),
  ];

  return (
    <form action={submit}>
      <input type="hidden" name="plan_id" value={planId} />
      <div className="overflow-x-auto">
        <table className="w-full min-w-[520px] text-sm">
          <tbody>
            {groups.map((group) => (
              <GroupRows key={group.label} label={group.label}>
                {group.rows.map((row) => {
                  const error = state.fieldErrors?.[`limit:${row.id}`];
                  return (
                    <tr key={row.id} className="border-b border-border last:border-0">
                      <td className="px-4 py-2 text-ink">{row.name}</td>
                      <td className="w-48 px-4 py-2">
                        <Select
                          name={`cell:${row.id}`}
                          value={choices[row.id]}
                          onChange={(event) => setChoices((prev) => ({ ...prev, [row.id]: event.target.value }))}
                          aria-label={row.name}
                        >
                          {options(row.kind).map((option) => (
                            <option key={option.value} value={option.value}>
                              {option.label}
                            </option>
                          ))}
                        </Select>
                      </td>
                      <td className="w-40 px-4 py-2">
                        {row.kind === 'limit' && choices[row.id] === 'yes' ? (
                          <>
                            <Input
                              type="number"
                              min={0}
                              step={1}
                              dir="ltr"
                              name={`limit:${row.id}`}
                              defaultValue={row.limit ?? ''}
                              placeholder={s.unlimited}
                              aria-label={`${row.name} — ${s.unlimited}`}
                              aria-invalid={error ? true : undefined}
                            />
                            {error ? <p className="mt-1 text-xs text-danger">{error}</p> : null}
                          </>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </GroupRows>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex justify-end border-t border-border px-4 py-3">
        <Button type="submit" disabled={pending}>
          {pending ? t.common.saving : t.common.saveChanges}
        </Button>
      </div>
    </form>
  );
}

function GroupRows({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <tr className="bg-surface-muted">
        <td colSpan={3} className="px-4 py-2 text-xs font-semibold uppercase tracking-wide text-ink-muted">
          {label}
        </td>
      </tr>
      {children}
    </>
  );
}
