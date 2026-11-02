'use client';

import { useMemo, useState, type ReactNode } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import {
  Calendar,
  CircleDot,
  Filter,
  Hash,
  ListChecks,
  Search,
  ToggleLeft,
  Type,
  X,
} from 'lucide-react';
import { Button, Input } from '@/components/ui';
import { cn } from '@/lib/utils';
import { Popover } from './popover';

/**
 * §7 Dynamic Advanced Filters.
 *
 * The catalogue arrives already flattened by the server: labels resolved,
 * forbidden fields removed, options filled in (including stores, users and
 * couriers, which are loaded per company). The server decides what may be
 * filtered; shipping the raw definitions and hiding some in the browser would
 * not be the same thing.
 *
 * The builder is the three panes the brief shows — field, condition, values —
 * and every Apply is a navigation. Filters live in the URL so a filtered list
 * can be bookmarked, shared and saved as a view.
 */

export type ClientFilterField = {
  key: string;
  label: string;
  type: 'select' | 'text' | 'number' | 'date' | 'boolean';
  operators: { value: string; label: string }[];
  options?: { value: string; label: string }[];
  isDateField?: boolean;
};

export type ClientChip = {
  /** The exact `f` value, so removing it is an array filter rather than a re-encode. */
  raw: string;
  fieldKey: string;
  label: string;
};

const VALUELESS = new Set(['is_empty']);
const MULTI_FOR = { is: 'is_any_of', is_not: 'is_none_of' } as Record<string, string>;
const SINGLE_FOR = { is_any_of: 'is', is_none_of: 'is_not' } as Record<string, string>;

const TYPE_ICON = {
  select: ListChecks,
  text: Type,
  number: Hash,
  date: Calendar,
  boolean: ToggleLeft,
} as const;

export function OrderFilterBar({
  fields,
  chips,
  labels,
  searchValue,
  leading,
  trailing,
  chipsTrailing,
}: {
  fields: ClientFilterField[];
  chips: ClientChip[];
  labels: {
    addFilter: string;
    searchFilters: string;
    apply: string;
    clearAll: string;
    search: string;
    value: string;
    searchValues: string;
    noValues: string;
    pickField: string;
    remove: string;
  };
  searchValue: string;
  /** Rendered before the search box — the saved-views menu. */
  leading?: ReactNode;
  /** Rendered after the builder — date range, save view, "…". */
  trailing?: ReactNode;
  /** Rendered at the end of the chip row — "Save as new view". */
  chipsTrailing?: ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();

  const [fieldKey, setFieldKey] = useState('');
  const [operator, setOperator] = useState('');
  const [values, setValues] = useState<string[]>([]);
  const [text, setText] = useState('');
  const [secondText, setSecondText] = useState('');
  const [fieldQuery, setFieldQuery] = useState('');
  const [valueQuery, setValueQuery] = useState('');

  const field = useMemo(() => fields.find((candidate) => candidate.key === fieldKey), [fields, fieldKey]);

  const matchingFields = useMemo(() => {
    const term = fieldQuery.trim().toLowerCase();
    return term ? fields.filter((f) => f.label.toLowerCase().includes(term)) : fields;
  }, [fields, fieldQuery]);

  const matchingOptions = useMemo(() => {
    const term = valueQuery.trim().toLowerCase();
    const options = field?.options ?? [];
    return term ? options.filter((o) => o.label.toLowerCase().includes(term)) : options;
  }, [field, valueQuery]);

  const navigate = (mutate: (next: URLSearchParams) => void) => {
    const next = new URLSearchParams(params.toString());
    mutate(next);
    next.delete('page');
    const search = next.toString();
    router.push(search ? `${pathname}?${search}` : pathname);
  };

  /** Pre-fills the panes from an existing clause on the same field, if any. */
  const chooseField = (key: string) => {
    const next = fields.find((f) => f.key === key);
    setFieldKey(key);
    setValueQuery('');

    const existing = params.getAll('f').find((entry) => entry.startsWith(`${key}:`));
    if (existing && next) {
      // field:operator[:value] — the value may itself contain colons.
      const body = existing.slice(key.length + 1);
      const separator = body.indexOf(':');
      const parsedOp = separator === -1 ? body : body.slice(0, separator);
      const parsedRest = separator === -1 ? '' : body.slice(separator + 1);
      const displayOp = next.options ? (SINGLE_FOR[parsedOp] ?? parsedOp) : parsedOp;
      setOperator(next.operators.some((o) => o.value === displayOp) ? displayOp : next.operators[0]?.value ?? '');
      if (next.options) {
        setValues(parsedRest ? parsedRest.split(',') : []);
        setText('');
        setSecondText('');
      } else if (parsedOp === 'between') {
        const [a = '', b = ''] = parsedRest.split('..');
        setText(a);
        setSecondText(b);
        setValues([]);
      } else {
        setText(parsedRest);
        setSecondText('');
        setValues([]);
      }
      return;
    }

    // Default to the first condition the type allows, so the commonest case
    // is one choice rather than three.
    setOperator(next?.operators[0]?.value ?? '');
    setValues([]);
    setText('');
    setSecondText('');
  };

  const encoded = (): string | null => {
    if (!field || !operator) return null;
    if (VALUELESS.has(operator)) return `${field.key}:${operator}`;

    if (field.options) {
      if (values.length === 0) return null;
      const op =
        values.length > 1 ? (MULTI_FOR[operator] ?? operator) : (SINGLE_FOR[operator] ?? operator);
      return `${field.key}:${op}:${values.join(',')}`;
    }

    const first = text.trim();
    if (!first) return null;
    if (operator === 'between') {
      const second = secondText.trim();
      if (!second) return null;
      return `${field.key}:between:${first}..${second}`;
    }
    return `${field.key}:${operator}:${first.replace(/,/g, ' ')}`;
  };

  const apply = (close: () => void) => {
    const value = encoded();
    if (!value || !field) return;

    navigate((next) => {
      // One clause per field: applying again replaces rather than stacks.
      const kept = next.getAll('f').filter((entry) => !entry.startsWith(`${field.key}:`));
      next.delete('f');
      for (const entry of kept) next.append('f', entry);
      next.append('f', value);
    });

    close();
    setFieldKey('');
  };

  const removeChip = (raw: string) => {
    navigate((next) => {
      const kept = next.getAll('f').filter((entry) => entry !== raw);
      next.delete('f');
      for (const entry of kept) next.append('f', entry);
    });
  };

  const clearAll = () => {
    navigate((next) => {
      next.delete('f');
      next.delete('preset');
      next.delete('from');
      next.delete('to');
      next.delete('q');
    });
  };

  const submitSearch = (term: string) => {
    navigate((next) => {
      if (term) next.set('q', term);
      else next.delete('q');
    });
  };

  const optionsMode = Boolean(field?.options);
  const hasAnything = chips.length > 0 || Boolean(params.get('q')) || Boolean(params.get('preset') || params.get('from'));

  return (
    <div className="mb-4 space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {leading}

        <form
          className="relative min-w-[14rem] flex-1"
          onSubmit={(event) => {
            event.preventDefault();
            const input = event.currentTarget.elements.namedItem('q') as HTMLInputElement | null;
            submitSearch(input?.value.trim() ?? '');
          }}
        >
          <Search
            className="pointer-events-none absolute top-1/2 size-4 -translate-y-1/2 text-ink-subtle"
            style={{ insetInlineStart: '0.75rem' }}
            aria-hidden
          />
          <Input name="q" defaultValue={searchValue} placeholder={labels.search} className="ps-9" />
        </form>

        <Popover
          panelClassName="w-[min(46rem,calc(100vw-2rem))] p-0"
          trigger={({ toggle, open }) => (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={toggle}
              className={cn(open && 'border-brand text-brand')}
            >
              <Filter className="me-1.5 size-4" aria-hidden />
              {labels.addFilter}
            </Button>
          )}
        >
          {(close) => (
            <div className="grid min-h-[18rem] grid-cols-1 sm:grid-cols-[1.2fr_0.8fr_1.2fr]">
              {/* Pane 1 — fields */}
              <div className="flex flex-col border-b border-border sm:border-b-0 sm:border-e">
                <div className="relative border-b border-border p-2">
                  <Search
                    className="pointer-events-none absolute top-1/2 size-3.5 -translate-y-1/2 text-ink-subtle"
                    style={{ insetInlineStart: '1.1rem' }}
                    aria-hidden
                  />
                  <Input
                    value={fieldQuery}
                    onChange={(event) => setFieldQuery(event.currentTarget.value)}
                    placeholder={labels.searchFilters}
                    className="ps-8 text-xs"
                    autoFocus
                  />
                </div>
                <div className="max-h-72 flex-1 overflow-y-auto p-1.5">
                  {matchingFields.map((f) => {
                    const Icon = TYPE_ICON[f.type];
                    const active = params.getAll('f').some((entry) => entry.startsWith(`${f.key}:`));
                    return (
                      <button
                        key={f.key}
                        type="button"
                        onClick={() => chooseField(f.key)}
                        className={cn(
                          'flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-start text-sm transition-colors',
                          fieldKey === f.key ? 'bg-brand/10 text-brand' : 'text-ink hover:bg-surface-muted',
                        )}
                      >
                        <Icon className="size-3.5 shrink-0 text-ink-subtle" aria-hidden />
                        <span className="flex-1 truncate">{f.label}</span>
                        {active ? <CircleDot className="size-3 text-brand" aria-hidden /> : null}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Pane 2 — condition */}
              <div className="border-b border-border p-1.5 sm:border-b-0 sm:border-e">
                {field
                  ? field.operators
                      .filter((op) => !optionsMode || !SINGLE_FOR[op.value])
                      .map((op) => (
                        <button
                          key={op.value}
                          type="button"
                          onClick={() => setOperator(op.value)}
                          className={cn(
                            'flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-start text-sm transition-colors',
                            operator === op.value ? 'bg-brand/10 font-medium text-brand' : 'text-ink hover:bg-surface-muted',
                          )}
                        >
                          {op.label}
                          {operator === op.value ? <span aria-hidden>✓</span> : null}
                        </button>
                      ))
                  : null}
              </div>

              {/* Pane 3 — values */}
              <div className="flex flex-col">
                {!field ? (
                  <p className="p-4 text-xs text-ink-subtle">{labels.pickField}</p>
                ) : VALUELESS.has(operator) ? (
                  <div className="flex-1" />
                ) : optionsMode ? (
                  <>
                    {(field.options?.length ?? 0) > 8 ? (
                      <div className="border-b border-border p-2">
                        <Input
                          value={valueQuery}
                          onChange={(event) => setValueQuery(event.currentTarget.value)}
                          placeholder={labels.searchValues}
                          className="text-xs"
                        />
                      </div>
                    ) : null}
                    <div className="max-h-64 flex-1 overflow-y-auto p-1.5">
                      {matchingOptions.length === 0 ? (
                        <p className="p-3 text-xs text-ink-subtle">{labels.noValues}</p>
                      ) : (
                        matchingOptions.map((option) => (
                          <label
                            key={option.value}
                            className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-sm text-ink hover:bg-surface-muted"
                          >
                            <input
                              type="checkbox"
                              className="size-4 rounded border-border"
                              checked={values.includes(option.value)}
                              onChange={(event) => {
                                const checked = event.currentTarget.checked;
                                setValues((current) =>
                                  checked
                                    ? [...current, option.value]
                                    : current.filter((value) => value !== option.value),
                                );
                              }}
                            />
                            <span className="truncate">{option.label}</span>
                          </label>
                        ))
                      )}
                    </div>
                  </>
                ) : (
                  <div className="space-y-2 p-3">
                    <label className="block text-xs text-ink-subtle">{labels.value}</label>
                    <Input
                      type={field.type === 'date' ? 'date' : field.type === 'number' ? 'number' : 'text'}
                      value={text}
                      onChange={(event) => setText(event.currentTarget.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault();
                          apply(close);
                        }
                      }}
                    />
                    {operator === 'between' ? (
                      <Input
                        type={field.type === 'date' ? 'date' : 'number'}
                        value={secondText}
                        onChange={(event) => setSecondText(event.currentTarget.value)}
                      />
                    ) : null}
                  </div>
                )}

                <div className="flex justify-end border-t border-border p-2">
                  <Button type="button" size="sm" onClick={() => apply(close)} disabled={!encoded()}>
                    {labels.apply}
                  </Button>
                </div>
              </div>
            </div>
          )}
        </Popover>

        {trailing}
      </div>

      {chips.length > 0 || chipsTrailing || hasAnything ? (
        <div className="flex flex-wrap items-center gap-2">
          {chips.map((chip) => (
            <span
              key={chip.raw}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface px-2.5 py-1 text-xs text-ink"
            >
              <Filter className="size-3 text-ink-subtle" aria-hidden />
              {chip.label}
              <button
                type="button"
                onClick={() => removeChip(chip.raw)}
                className="text-ink-subtle transition-colors hover:text-danger"
                aria-label={labels.remove}
              >
                <X className="size-3" aria-hidden />
              </button>
            </span>
          ))}

          {hasAnything ? (
            <button type="button" onClick={clearAll} className="text-xs text-brand hover:underline">
              {labels.clearAll}
            </button>
          ) : null}

          {chipsTrailing ? <div className="ms-auto">{chipsTrailing}</div> : null}
        </div>
      ) : null}
    </div>
  );
}
