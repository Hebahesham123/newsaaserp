'use client';

import { useRef, useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  CloudUpload,
  Download,
  FileSpreadsheet,
  FileText,
  Loader2,
  TriangleAlert,
  X,
} from 'lucide-react';
import { useI18n } from '@/i18n/provider';
import { Button, ButtonLink, Card, Field, Select } from '@/components/ui';
import { cn } from '@/lib/utils';
import { IMPORT_ACCEPT, IMPORT_MAX_BYTES } from '@/lib/orders/import-columns';
import { cancelOrderImport, runOrderImport } from './actions';

export type WizardBatch = {
  id: string;
  fileName: string;
  status: string;
  totalRows: number;
  validRows: number;
  errorRows: number;
  totalItems: number;
  createdOrders: number;
  currency: string;
  errors: { row: number; title: string; message: string }[];
  errorCount: number;
  groups: {
    reference: string;
    customer: string;
    phone: string;
    items: number;
    total: number;
    orderId: string | null;
    orderNumber: string | null;
  }[];
  orderCount: number;
  skippedOrders: number;
  orderValue: number;
  importItems: number;
  failedOrders: number;
  createdItems: number;
};

type Step = 1 | 2 | 3 | 4 | 5;

export function ImportWizard({
  batch,
  initialStep,
  companies,
}: {
  batch: WizardBatch | null;
  initialStep: 1 | 3 | 4 | 5;
  companies: { id: string; name: string }[];
}) {
  const { t, formatNumber } = useI18n();
  const ti = t.orderImport;
  const router = useRouter();
  const [step, setStep] = useState<Step>(initialStep);
  const [file, setFile] = useState<File | null>(null);
  const [companyId, setCompanyId] = useState('');
  const [dragging, setDragging] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [importing, startImport] = useTransition();
  const inputRef = useRef<HTMLInputElement>(null);

  const steps = [ti.step1, ti.step2, ti.step3, ti.step4, ti.step5];

  function pick(candidate: File | undefined | null) {
    setUploadError(null);
    if (!candidate) return;
    if (!/\.(xlsx|xls|csv)$/i.test(candidate.name)) {
      setUploadError(ti.wrongType);
      return;
    }
    if (candidate.size > IMPORT_MAX_BYTES) {
      setUploadError(ti.tooLarge);
      return;
    }
    setFile(candidate);
  }

  async function validate() {
    if (!file) return;
    if (companies.length > 0 && !companyId) {
      setUploadError(ti.pickCompany);
      return;
    }
    setUploading(true);
    setUploadError(null);
    const body = new FormData();
    body.set('file', file);
    if (companyId) body.set('company_id', companyId);
    try {
      const response = await fetch('/orders/import/upload', { method: 'POST', body });
      const json = (await response.json().catch(() => ({}))) as { importId?: string; error?: string };
      if (!response.ok || !json.importId) {
        setUploadError(json.error ?? ti.uploadFailed);
        return;
      }
      router.push(`/orders/import?id=${json.importId}`);
      router.refresh();
    } catch {
      setUploadError(ti.uploadFailed);
    } finally {
      setUploading(false);
    }
  }

  function runImport() {
    if (!batch) return;
    startImport(async () => {
      const result = await runOrderImport(batch.id);
      if (result.error) {
        toast.error(result.error);
        return;
      }
      toast.success(ti.doneTitle);
      router.push(`/orders/import?id=${batch.id}`);
      router.refresh();
    });
  }

  function startOver() {
    if (batch && batch.status === 'validated') void cancelOrderImport(batch.id);
    router.push('/orders/import');
    setFile(null);
    setStep(2);
  }

  const money = (value: number) => `${batch?.currency ?? 'EGP'} ${formatNumber(Math.round(value * 100) / 100)}`;

  return (
    <Card className="overflow-hidden">
      {/* Stepper */}
      <ol className="flex flex-wrap items-center gap-2 border-b border-border px-5 py-4">
        {steps.map((label, index) => {
          const number = (index + 1) as Step;
          const done = number < step;
          const current = number === step;
          return (
            <li key={label} className="flex flex-1 items-center gap-2">
              <span
                className={cn(
                  'flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold',
                  done ? 'bg-brand text-brand-contrast' : current ? 'bg-brand text-brand-contrast ring-4 ring-brand/20' : 'bg-surface-muted text-ink-muted',
                )}
              >
                {done ? <Check className="size-4" /> : number}
              </span>
              <span className={cn('whitespace-nowrap text-sm', current ? 'font-semibold text-ink' : 'text-ink-muted')}>{label}</span>
              {index < steps.length - 1 ? <span className="hidden h-px flex-1 bg-border md:block" /> : null}
            </li>
          );
        })}
      </ol>

      <div className="p-5">
        {step === 1 ? (
          <div className="grid gap-5 lg:grid-cols-[1.4fr_1fr_1fr]">
            <div className="flex gap-4">
              <span className="flex size-14 shrink-0 items-center justify-center rounded-full bg-brand/10 text-brand">
                <FileText className="size-7" />
              </span>
              <div>
                <h2 className="text-lg font-semibold text-ink">{ti.templateTitle}</h2>
                <p className="mt-1 text-sm text-ink-muted">{ti.templateHint}</p>
                <div className="mt-4 flex flex-wrap gap-2">
                  {/* A file download from a route handler, not a page: Link would try to navigate. */}
                  {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
                  <a
                    href="/orders/import/template"
                    className="inline-flex items-center gap-2 rounded-lg bg-brand px-3.5 py-2 text-sm font-medium text-brand-contrast hover:bg-brand-hover"
                  >
                    <Download className="size-4" />
                    {ti.downloadExcel}
                  </a>
                  {/* A file download from a route handler, not a page: Link would try to navigate. */}
                  {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
                  <a
                    href="/orders/import/template?format=csv"
                    className="inline-flex items-center gap-2 rounded-lg border border-border-strong px-3.5 py-2 text-sm font-medium text-ink hover:bg-surface-muted"
                  >
                    <Download className="size-4" />
                    {ti.downloadCsv}
                  </a>
                </div>
              </div>
            </div>
            <div className="rounded-lg bg-surface-muted p-4">
              <h3 className="mb-2 text-sm font-semibold text-ink">{ti.includesTitle}</h3>
              <ul className="space-y-1.5 text-sm text-ink-muted">
                {ti.includes.map((item) => (
                  <li key={item} className="flex items-start gap-2">
                    <Check className="mt-0.5 size-4 shrink-0 text-brand" />
                    {item}
                  </li>
                ))}
              </ul>
            </div>
            <div className="rounded-lg border border-warning/30 bg-warning-soft p-4">
              <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold text-ink">
                <TriangleAlert className="size-4 text-warning" />
                {ti.notesTitle}
              </h3>
              <ul className="list-disc space-y-1 ps-5 text-sm text-ink-muted">
                {ti.notes.map((note) => (
                  <li key={note}>{note}</li>
                ))}
              </ul>
            </div>
          </div>
        ) : null}

        {step === 2 ? (
          <div className="mx-auto max-w-xl space-y-4">
            {companies.length > 0 ? (
              <Field label={ti.company} required>
                <Select value={companyId} onChange={(ev) => setCompanyId(ev.target.value)}>
                  <option value="">{t.orderEntry.select}</option>
                  {companies.map((row) => (
                    <option key={row.id} value={row.id}>
                      {row.name}
                    </option>
                  ))}
                </Select>
              </Field>
            ) : null}
            <button
              type="button"
              onClick={() => inputRef.current?.click()}
              onDragOver={(ev) => {
                ev.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(ev) => {
                ev.preventDefault();
                setDragging(false);
                pick(ev.dataTransfer.files?.[0]);
              }}
              className={cn(
                'flex w-full flex-col items-center gap-2 rounded-lg border-2 border-dashed px-6 py-10 text-center transition-colors',
                dragging ? 'border-brand bg-brand/5' : 'border-border-strong hover:bg-surface-muted',
              )}
            >
              <CloudUpload className="size-9 text-ink-muted" />
              <span className="font-semibold text-ink">{ti.uploadTitle}</span>
              <span className="text-sm text-ink-muted">{ti.uploadHint}</span>
              <span className="text-xs text-ink-subtle">{ti.uploadFormats}</span>
            </button>
            <input
              ref={inputRef}
              type="file"
              accept={IMPORT_ACCEPT}
              className="hidden"
              onChange={(ev) => {
                pick(ev.target.files?.[0]);
                ev.target.value = '';
              }}
            />
            {file ? (
              <div className="flex items-center gap-3 rounded-lg border border-border px-3 py-2">
                <FileSpreadsheet className="size-6 text-brand" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium text-ink">{file.name}</div>
                  <div className="text-xs text-ink-subtle">{(file.size / 1024 / 1024).toFixed(2)} MB</div>
                </div>
                <button type="button" onClick={() => setFile(null)} className="rounded p-1 text-ink-subtle hover:text-ink" aria-label={ti.remove}>
                  <X className="size-4" />
                </button>
              </div>
            ) : null}
            {uploadError ? (
              <p className="flex items-center gap-2 text-sm text-danger">
                <AlertCircle className="size-4" />
                {uploadError}
              </p>
            ) : null}
          </div>
        ) : null}

        {step === 3 && batch ? (
          <div className="space-y-4">
            {batch.errorRows > 0 ? (
              <div className="flex items-start gap-3 rounded-lg border border-danger/30 bg-danger-soft px-4 py-3">
                <AlertCircle className="mt-0.5 size-5 shrink-0 text-danger" />
                <div>
                  <div className="font-semibold text-danger">{ti.issuesTitle}</div>
                  <div className="text-sm text-ink-muted">{ti.issuesHint}</div>
                </div>
              </div>
            ) : (
              <div className="flex items-center gap-3 rounded-lg border border-success/30 bg-success-soft px-4 py-3 text-sm font-medium text-success">
                <CheckCircle2 className="size-5" />
                {ti.allValid}
              </div>
            )}
            <div className="grid gap-3 sm:grid-cols-3">
              <Stat label={ti.totalRows} value={formatNumber(batch.totalRows)} />
              <Stat label={ti.validRows} value={formatNumber(batch.validRows)} tone="success" />
              <Stat label={ti.errorRows} value={formatNumber(batch.errorRows)} tone="danger" />
            </div>
            {batch.errors.length > 0 ? (
              <div className="overflow-x-auto rounded-lg border border-border">
                <table className="w-full text-sm">
                  <thead className="bg-surface-muted text-xs text-ink-muted">
                    <tr>
                      <th className="px-3 py-2 text-start font-medium">{ti.row}</th>
                      <th className="px-3 py-2 text-start font-medium">{ti.error}</th>
                      <th className="px-3 py-2 text-start font-medium">{ti.details}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {batch.errors.map((error, index) => (
                      <tr key={`${error.row}-${index}`} className="border-t border-border">
                        <td className="tnum px-3 py-2 text-danger">{error.row}</td>
                        <td className="px-3 py-2">
                          <span className="inline-flex items-center gap-1.5 font-medium text-ink">
                            <TriangleAlert className="size-3.5 text-danger" />
                            {error.title}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-ink-muted">{error.message}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {batch.errorCount > batch.errors.length ? (
                  <p className="border-t border-border px-3 py-2 text-xs text-ink-subtle">
                    {ti.moreErrors.replace('{n}', formatNumber(batch.errorCount - batch.errors.length))}
                  </p>
                ) : null}
              </div>
            ) : null}
            {batch.errorRows > 0 ? (
              <a href={`/orders/import/${batch.id}/report`} className="inline-flex items-center gap-1.5 text-sm font-medium text-brand hover:underline">
                <Download className="size-4" />
                {ti.downloadErrors}
              </a>
            ) : null}
          </div>
        ) : null}

        {step === 4 && batch ? (
          <div className="space-y-4">
            <div>
              <h2 className="text-base font-semibold text-ink">{ti.previewTitle}</h2>
              <p className="text-sm text-ink-muted">{ti.previewHint}</p>
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <Stat label={ti.ordersToCreate} value={formatNumber(batch.orderCount)} />
              <Stat label={ti.totalItems} value={formatNumber(batch.importItems)} />
              <Stat label={ti.totalValue} value={money(batch.orderValue)} />
            </div>
            {batch.skippedOrders > 0 ? (
              <p className="text-sm text-warning">{ti.skippedOrders.replace('{n}', formatNumber(batch.skippedOrders))}</p>
            ) : null}
            <GroupTable batch={batch} money={money} />
          </div>
        ) : null}

        {step === 5 && batch ? (
          <div className="mx-auto max-w-2xl space-y-5 py-4 text-center">
            <span className="mx-auto flex size-16 items-center justify-center rounded-full bg-success-soft text-success">
              <CheckCircle2 className="size-9" />
            </span>
            <div>
              <h2 className="text-lg font-semibold text-ink">{ti.doneTitle}</h2>
              <p className="text-sm text-ink-muted">{ti.doneHint.replace('{n}', formatNumber(batch.createdOrders))}</p>
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <Stat label={ti.created} value={formatNumber(batch.createdOrders)} tone="success" />
              <Stat label={ti.failed} value={formatNumber(batch.failedOrders)} tone="danger" />
              <Stat label={ti.totalItems} value={formatNumber(batch.createdItems)} />
            </div>
            {batch.groups.some((g) => g.orderId) ? (
              <div className="flex flex-wrap justify-center gap-2">
                {batch.groups
                  .filter((g) => g.orderId)
                  .slice(0, 30)
                  .map((g) => (
                    <Link
                      key={g.reference}
                      href={`/orders/${g.orderId}`}
                      className="rounded-md border border-border px-2 py-1 text-xs font-medium text-brand hover:bg-surface-muted"
                    >
                      {g.orderNumber ?? g.reference}
                    </Link>
                  ))}
              </div>
            ) : null}
            <div className="flex flex-col items-center gap-2">
              <ButtonLink href="/orders" variant="secondary">
                {ti.viewOrders}
              </ButtonLink>
              {batch.failedOrders > 0 ? (
                <a href={`/orders/import/${batch.id}/report`} className="inline-flex items-center gap-1.5 text-sm font-medium text-brand hover:underline">
                  <Download className="size-4" />
                  {ti.downloadErrors}
                </a>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>

      {/* Footer */}
      <div className="flex items-center justify-between gap-2 border-t border-border px-5 py-3">
        <div>
          {step === 1 ? (
            <ButtonLink href="/orders" variant="secondary">
              {ti.cancel}
            </ButtonLink>
          ) : step === 2 ? (
            <Button type="button" variant="secondary" onClick={() => setStep(1)}>
              {ti.back}
            </Button>
          ) : step === 3 ? (
            <Button type="button" variant="secondary" onClick={startOver}>
              {ti.back}
            </Button>
          ) : step === 4 ? (
            <Button type="button" variant="secondary" onClick={() => setStep(3)} disabled={importing}>
              {ti.back}
            </Button>
          ) : null}
        </div>
        <div className="flex gap-2">
          {step === 1 ? (
            <Button type="button" onClick={() => setStep(2)}>
              {ti.next}
            </Button>
          ) : step === 2 ? (
            <Button type="button" onClick={() => void validate()} disabled={!file || uploading}>
              {uploading ? <Loader2 className="size-4 animate-spin" /> : null}
              {uploading ? ti.validating : ti.validate}
            </Button>
          ) : step === 3 && batch ? (
            <>
              {batch.errorRows > 0 ? (
                <Button type="button" variant={batch.orderCount > 0 ? 'secondary' : 'primary'} onClick={startOver}>
                  {ti.uploadNew}
                </Button>
              ) : null}
              {batch.orderCount > 0 ? (
                <Button type="button" onClick={() => setStep(4)}>
                  {ti.next}
                </Button>
              ) : null}
            </>
          ) : step === 4 && batch ? (
            <Button type="button" onClick={runImport} disabled={importing || batch.orderCount === 0}>
              {importing ? <Loader2 className="size-4 animate-spin" /> : null}
              {importing ? ti.importing : ti.importN.replace('{n}', formatNumber(batch.orderCount))}
            </Button>
          ) : step === 5 ? (
            <Button type="button" onClick={() => router.push('/orders')}>
              {ti.done}
            </Button>
          ) : null}
        </div>
      </div>
    </Card>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: 'success' | 'danger' }) {
  return (
    <div className="rounded-lg border border-border px-4 py-3 text-start">
      <div
        className={cn(
          'tnum text-2xl font-semibold',
          tone === 'success' ? 'text-success' : tone === 'danger' ? 'text-danger' : 'text-ink',
        )}
      >
        {value}
      </div>
      <div className="text-xs text-ink-muted">{label}</div>
    </div>
  );
}

function GroupTable({ batch, money }: { batch: WizardBatch; money: (value: number) => string }) {
  const { t, formatNumber } = useI18n();
  const ti = t.orderImport;
  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <table className="w-full text-sm">
        <thead className="bg-surface-muted text-xs text-ink-muted">
          <tr>
            <th className="px-3 py-2 text-start font-medium">#</th>
            <th className="px-3 py-2 text-start font-medium">{ti.reference}</th>
            <th className="px-3 py-2 text-start font-medium">{ti.customer}</th>
            <th className="px-3 py-2 text-start font-medium">{ti.phone}</th>
            <th className="px-3 py-2 text-end font-medium">{ti.items}</th>
            <th className="px-3 py-2 text-end font-medium">{ti.total}</th>
          </tr>
        </thead>
        <tbody>
          {batch.groups.map((group, index) => (
            <tr key={group.reference} className="border-t border-border">
              <td className="px-3 py-2 text-ink-subtle">{index + 1}</td>
              <td className="px-3 py-2 font-medium text-ink" dir="ltr">
                {group.reference}
              </td>
              <td className="px-3 py-2">{group.customer}</td>
              <td className="px-3 py-2" dir="ltr">
                {group.phone}
              </td>
              <td className="tnum px-3 py-2 text-end">{formatNumber(group.items)}</td>
              <td className="tnum px-3 py-2 text-end">{money(group.total)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {batch.orderCount > batch.groups.length ? (
        <p className="border-t border-border px-3 py-2 text-xs text-ink-subtle">
          {ti.moreOrders.replace('{n}', formatNumber(batch.orderCount - batch.groups.length))}
        </p>
      ) : null}
    </div>
  );
}
