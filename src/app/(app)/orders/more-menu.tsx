'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import {
  Check,
  ChevronRight,
  Columns3,
  Download,
  MoreHorizontal,
  Rows3,
  RefreshCw,
  Upload,
} from 'lucide-react';
import { Button } from '@/components/ui';
import { MenuItem, Popover } from './popover';
import { ColumnPicker } from './column-picker';
import { requestExport } from './export-wizard';
import { saveDensity } from './preferences';

/**
 * The "…" menu: Export, Import, Customize columns, Density, Refresh.
 *
 * Each entry is offered only when the server says the viewer may use it, so
 * the menu never holds an item that would only fail on click.
 */
export function OrdersMoreMenu({
  canExport,
  canImport,
  density,
  columnPicker,
  labels,
}: {
  canExport: boolean;
  canImport: boolean;
  density: 'compact' | 'comfortable';
  columnPicker: Omit<Parameters<typeof ColumnPicker>[0], 'open' | 'onClose'>;
  labels: {
    menu: string;
    exportOrders: string;
    importOrders: string;
    customizeColumns: string;
    density: string;
    compact: string;
    comfortable: string;
    refresh: string;
  };
}) {
  const router = useRouter();
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [densityOpen, setDensityOpen] = useState(false);
  const [, startTransition] = useTransition();

  const chooseDensity = (value: 'compact' | 'comfortable', close: () => void) => {
    close();
    startTransition(async () => {
      const result = await saveDensity(value);
      if (result.error) toast.error(result.error);
    });
  };

  return (
    <>
      <Popover
        align="end"
        panelClassName="w-56 p-1.5"
        onOpenChange={(next) => {
          if (!next) setDensityOpen(false);
        }}
        trigger={({ toggle }) => (
          <Button type="button" variant="secondary" size="sm" onClick={toggle} aria-label={labels.menu} title={labels.menu}>
            <MoreHorizontal className="size-4" aria-hidden />
          </Button>
        )}
      >
        {(close) => (
          <>
            {canExport ? (
              <MenuItem
                icon={<Download />}
                onClick={() => {
                  close();
                  requestExport('current');
                }}
              >
                {labels.exportOrders}
              </MenuItem>
            ) : null}
            {canImport ? (
              <MenuItem
                icon={<Upload />}
                onClick={() => {
                  close();
                  router.push('/orders/import');
                }}
              >
                {labels.importOrders}
              </MenuItem>
            ) : null}
            <MenuItem
              icon={<Columns3 />}
              onClick={() => {
                close();
                setColumnsOpen(true);
              }}
            >
              {labels.customizeColumns}
            </MenuItem>
            <MenuItem
              icon={<Rows3 />}
              onClick={() => setDensityOpen((value) => !value)}
              trailing={<ChevronRight className="size-3.5 text-ink-subtle rtl:rotate-180" aria-hidden />}
            >
              {labels.density}
            </MenuItem>
            {densityOpen ? (
              <div className="ms-6 border-s border-border ps-1">
                {(['comfortable', 'compact'] as const).map((value) => (
                  <MenuItem
                    key={value}
                    onClick={() => chooseDensity(value, close)}
                    active={density === value}
                    trailing={density === value ? <Check className="size-3.5 text-brand" aria-hidden /> : null}
                  >
                    {labels[value]}
                  </MenuItem>
                ))}
              </div>
            ) : null}
            <MenuItem
              icon={<RefreshCw />}
              onClick={() => {
                close();
                router.refresh();
              }}
            >
              {labels.refresh}
            </MenuItem>
          </>
        )}
      </Popover>

      {columnsOpen ? (
        <ColumnPicker {...columnPicker} open onClose={() => setColumnsOpen(false)} />
      ) : null}
    </>
  );
}
