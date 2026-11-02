'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { AlertCircle, Check, CheckCircle2, CloudUpload, Download, FileSpreadsheet, ImageIcon, Loader2, X } from 'lucide-react';
import { useI18n } from '@/i18n/provider';
import { Badge, Button, ButtonLink, Card, Field, Select } from '@/components/ui';
import { cn } from '@/lib/utils';
import { IMPORT_ACCEPT, IMPORT_MAX_BYTES } from '@/lib/orders/import-columns';

type Summary = {
  totalRows: number;
  errorRows: number;
  errors: { row: number; field: string; code: 'missing' | 'invalid'; message: string }[];
  errorCount: number;
  products: number;
  units: number;
  skipped: number;
  preview: { sku: string; name_en: string; name_ar: string; variants: number; price: number; image: string | null }[];
  result?: { created: number; variants: number; failed: { sku: string; message: string }[] };
};

export function ProductImportWizard({
  companies,
  columns,
  fieldHeaders,
}: {
  companies: { id: string; name: string }[];
  columns: { header: string; required: boolean; note: string }[];
  fieldHeaders: Record<string, string>;
}) {
  const { t, locale, formatNumber } = useI18n();
  const tp = t.productImport;
  const ti = t.orderImport;
  const router = useRouter();
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [file, setFile] = useState<File | null>(null);
  const [companyId, setCompanyId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const steps = [ti.step1, ti.step2, tp.review, ti.step5];

  function pick(candidate: File | undefined | null) {
    setError(null);
    if (!candidate) return;
    if (!/\.(xlsx|xls|csv)$/i.test(candidate.name)) return setError(ti.wrongType);
    if (candidate.size > IMPORT_MAX_BYTES) return setError(ti.tooLarge);
    setFile(candidate);
  }

  async function send(mode: 'validate' | 'import') {
    if (!file) return;
    if (companies.length > 0 && !companyId) return setError(ti.pickCompany);
    setBusy(true);
    setError(null);
    const body = new FormData();
    body.set('file', file);
    body.set('mode', mode);
    if (companyId) body.set('company_id', companyId);
    try {
      const response = await fetch('/products/import/upload', { method: 'POST', body });
      const json = (await response.json().catch(() => ({}))) as Summary & { error?: string };
      if (!response.ok) {
        setError(json.error ?? ti.uploadFailed);
        return;
      }
      setSummary(json);
      if (mode === 'validate') setStep(3);
      else {
        setStep(4);
        toast.success(tp.doneTitle);
        router.refresh();
      }
    } catch {
      setError(ti.uploadFailed);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="overflow-hidden">
      <ol className="flex flex-wrap items-center gap-2 border-b border-border px-5 py-4">
        {steps.map((label, index) => {
          const n = index + 1;
          return (
            <li key={label} className="flex flex-1 items-center gap-2">
              <span
                className={cn(
                  'flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold',
                  n <= step ? 'bg-brand text-brand-contrast' : 'bg-surface-muted text-ink-muted',
                )}
              >
                {n < step ? <Check className="size-4" /> : n}
              </span>
              <span className={cn('whitespace-nowrap text-sm', n === step ? 'font-semibold text-ink' : 'text-ink-muted')}>{label}</span>
              {index < steps.length - 1 ? <span className="hidden h-px flex-1 bg-border md:block" /> : null}
            </li>
          );
        })}
      </ol>

      <div className="p-5">
        {step === 1 ? (
          <div className="grid gap-5 lg:grid-cols-[1fr_1.2fr]">
            <div>
              <h2 className="text-lg font-semibold text-ink">{tp.templateTitle}</h2>
              <p className="mt-1 text-sm text-ink-muted">{tp.templateHint}</p>
              <div className="mt-4 flex flex-wrap gap-2">
                {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- a file download, not a page */}
                <a href="/products/import/template" className="inline-flex items-center gap-2 rounded-lg bg-brand px-3.5 py-2 text-sm font-medium text-brand-contrast hover:bg-brand-hover">
                  <Download className="size-4" />
                  {ti.downloadExcel}
                </a>
                {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- a file download, not a page */}
                <a href="/products/import/template?format=csv" className="inline-flex items-center gap-2 rounded-lg border border-border-strong px-3.5 py-2 text-sm font-medium text-ink hover:bg-surface-muted">
                  <Download className="size-4" />
                  {ti.downloadCsv}
                </a>
              </div>
              <ul className="mt-4 list-disc space-y-1 ps-5 text-sm text-ink-muted">
                {tp.notes.map((note) => (
                  <li key={note}>{note}</li>
                ))}
              </ul>
            </div>
            <div className="overflow-x-auto rounded-lg border border-border">
              <table className="w-full text-sm">
                <tbody>
                  {columns.map((column) => (
                    <tr key={column.header} className="border-t border-border first:border-t-0">
                      <td className="whitespace-nowrap px-3 py-1.5 font-medium text-ink">
                        {column.header}
                        {column.required ? <span className="ms-1 text-danger">*</span> : null}
                      </td>
                      <td className="px-3 py-1.5 text-xs text-ink-muted">{column.note}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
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
                'flex w-full flex-col items-center gap-2 rounded-lg border-2 border-dashed px-6 py-10 text-center',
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
                <span className="min-w-0 flex-1 truncate text-sm font-medium text-ink">{file.name}</span>
                <button type="button" onClick={() => setFile(null)} className="rounded p-1 text-ink-subtle hover:text-ink" aria-label={ti.remove}>
                  <X className="size-4" />
                </button>
              </div>
            ) : null}
          </div>
        ) : null}

        {step === 3 && summary ? (
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-4">
              <Stat label={ti.totalRows} value={formatNumber(summary.totalRows)} />
              <Stat label={ti.errorRows} value={formatNumber(summary.errorRows)} tone="danger" />
              <Stat label={tp.productsToCreate} value={formatNumber(summary.products)} tone="success" />
              <Stat label={tp.unitsToCreate} value={formatNumber(summary.units)} />
            </div>
            {summary.skipped > 0 ? <p className="text-sm text-warning">{tp.skipped.replace('{n}', formatNumber(summary.skipped))}</p> : null}
            {summary.errors.length > 0 ? (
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
                    {summary.errors.map((e, index) => (
                      <tr key={`${e.row}-${index}`} className="border-t border-border">
                        <td className="tnum px-3 py-2 text-danger">{e.row}</td>
                        <td className="px-3 py-2 font-medium text-ink">
                          {(e.code === 'missing' ? ti.missingField : ti.invalidField).replace('{field}', fieldHeaders[e.field] ?? e.field)}
                        </td>
                        <td className="px-3 py-2 text-ink-muted">{e.message}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
            {summary.preview.length > 0 ? (
              <div className="overflow-x-auto rounded-lg border border-border">
                <table className="w-full text-sm">
                  <thead className="bg-surface-muted text-xs text-ink-muted">
                    <tr>
                      <th className="px-3 py-2 text-start font-medium">{t.orderEntry.colProduct}</th>
                      <th className="px-3 py-2 text-start font-medium">{t.orderEntry.skuLabel}</th>
                      <th className="px-3 py-2 text-start font-medium">{tp.variants}</th>
                      <th className="px-3 py-2 text-end font-medium">{tp.price}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {summary.preview.map((p) => (
                      <tr key={p.sku} className="border-t border-border">
                        <td className="px-3 py-2">
                          <div className="flex items-center gap-3">
                            {p.image ? (
                              // eslint-disable-next-line @next/next/no-img-element -- merchant-hosted images
                              <img src={p.image} alt="" className="size-9 rounded-md border border-border object-cover" />
                            ) : (
                              <span className="flex size-9 items-center justify-center rounded-md border border-border bg-surface-muted text-ink-subtle">
                                <ImageIcon className="size-4" />
                              </span>
                            )}
                            <span className="font-medium text-ink">{locale === 'ar' ? p.name_ar : p.name_en}</span>
                          </div>
                        </td>
                        <td className="px-3 py-2" dir="ltr">
                          {p.sku}
                        </td>
                        <td className="px-3 py-2">{p.variants > 0 ? <Badge tone="info">{formatNumber(p.variants)}</Badge> : '—'}</td>
                        <td className="tnum px-3 py-2 text-end">{formatNumber(p.price)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </div>
        ) : null}

        {step === 4 && summary?.result ? (
          <div className="mx-auto max-w-xl space-y-4 py-4 text-center">
            <span className="mx-auto flex size-16 items-center justify-center rounded-full bg-success-soft text-success">
              <CheckCircle2 className="size-9" />
            </span>
            <h2 className="text-lg font-semibold text-ink">{tp.doneTitle}</h2>
            <div className="grid gap-3 sm:grid-cols-3">
              <Stat label={tp.createdProducts} value={formatNumber(summary.result.created)} tone="success" />
              <Stat label={tp.createdUnits} value={formatNumber(summary.result.variants)} />
              <Stat label={ti.failed} value={formatNumber(summary.result.failed.length + summary.skipped)} tone="danger" />
            </div>
            {summary.result.failed.length > 0 ? (
              <ul className="space-y-1 text-start text-sm text-danger">
                {summary.result.failed.map((f) => (
                  <li key={f.sku}>
                    <span dir="ltr">{f.sku}</span>: {f.message}
                  </li>
                ))}
              </ul>
            ) : null}
            <ButtonLink href="/products" variant="secondary">
              {tp.viewProducts}
            </ButtonLink>
          </div>
        ) : null}

        {error ? (
          <p className="mx-auto mt-4 flex max-w-xl items-center gap-2 text-sm text-danger">
            <AlertCircle className="size-4" />
            {error}
          </p>
        ) : null}
      </div>

      <div className="flex items-center justify-between gap-2 border-t border-border px-5 py-3">
        <div>
          {step === 1 ? (
            <ButtonLink href="/products" variant="secondary">
              {ti.cancel}
            </ButtonLink>
          ) : step === 2 || step === 3 ? (
            <Button type="button" variant="secondary" onClick={() => setStep(step === 2 ? 1 : 2)} disabled={busy}>
              {ti.back}
            </Button>
          ) : null}
        </div>
        <div>
          {step === 1 ? (
            <Button type="button" onClick={() => setStep(2)}>
              {ti.next}
            </Button>
          ) : step === 2 ? (
            <Button type="button" onClick={() => void send('validate')} disabled={!file || busy}>
              {busy ? <Loader2 className="size-4 animate-spin" /> : null}
              {busy ? ti.validating : ti.validate}
            </Button>
          ) : step === 3 && summary ? (
            <Button type="button" onClick={() => void send('import')} disabled={busy || summary.products === 0}>
              {busy ? <Loader2 className="size-4 animate-spin" /> : null}
              {busy ? ti.importing : tp.importN.replace('{n}', formatNumber(summary.products))}
            </Button>
          ) : step === 4 ? (
            <Button type="button" onClick={() => router.push('/products')}>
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
      <div className={cn('tnum text-2xl font-semibold', tone === 'success' ? 'text-success' : tone === 'danger' ? 'text-danger' : 'text-ink')}>
        {value}
      </div>
      <div className="text-xs text-ink-muted">{label}</div>
    </div>
  );
}
