'use server';

import { revalidatePath } from 'next/cache';
import { can, requirePermission } from '@/lib/auth/session';
import { createServerSupabase } from '@/lib/supabase/server';
import { describeDbError, type ActionState } from '@/lib/forms';
import { allowedOrderColumns, serializeSort } from '@/lib/orders/columns';
import { parseFilters, serializeFilter } from '@/lib/orders/filters';
import { readListState } from '@/lib/orders/list-state';
import type { SavedFilterRow } from '@/lib/supabase/database.types';

/**
 * §8 Saved Views — filters, columns, sort and date range saved as one thing.
 *
 * Everything submitted is re-validated against the viewer's permissions before
 * it is stored, exactly as column preferences are: a view is replayed on every
 * open, so a forbidden filter or column written once would be honoured forever.
 * Sharing needs `orders.views.share`; the database enforces the same rule.
 */

const SCOPE = 'orders';

export type ViewInput = {
  id?: string;
  name?: string;
  shared?: boolean;
  state: {
    q?: string;
    f?: string[];
    preset?: string;
    from?: string;
    to?: string;
    dateField?: string;
    sort?: string;
  };
  columns: string[];
};

export async function saveView(input: ViewInput): Promise<ActionState & { id?: string }> {
  const session = await requirePermission('orders.view');
  const companyId = session.profile.company_id;
  if (!companyId) return { error: 'Saved views belong to a company; pick one first.' };

  const name = input.name?.trim();
  if (!input.id && !name) return { error: 'Give the view a name.' };
  if (name && name.length > 80) return { error: 'Keep the name under 80 characters.' };

  const state = readListState(input.state, session);
  const allowed = new Set(allowedOrderColumns(session).map((column) => column.key as string));
  const columns = input.columns.filter((key) => allowed.has(key));

  const dateRange = state.range
    ? state.range.preset
      ? { field: state.range.field, preset: state.range.preset }
      : { field: state.range.field, from: state.range.from, to: state.range.to }
    : input.state.dateField
      ? { field: input.state.dateField }
      : {};

  type JsonValue = SavedFilterRow['filters'];
  const definition = {
    filters: {
      f: parseFilters(input.state.f, session).map(serializeFilter),
      ...(state.term ? { q: state.term } : {}),
    } as JsonValue,
    columns: columns as JsonValue,
    sort: { value: serializeSort(state.sort) } as JsonValue,
    date_range: dateRange as JsonValue,
  };

  const shared = Boolean(input.shared) && can(session, 'orders.views.share');
  const supabase = await createServerSupabase();

  if (input.id) {
    const { error } = await supabase
      .from('saved_filters')
      .update({
        ...definition,
        ...(name ? { name } : {}),
        ...(input.shared !== undefined ? { is_shared: shared } : {}),
      })
      .eq('id', input.id)
      .eq('user_id', session.profile.id);

    if (error) return describeDbError(error);
    revalidatePath('/orders');
    return { ok: true, message: 'View saved', id: input.id };
  }

  const { data, error } = await supabase
    .from('saved_filters')
    .insert({
      company_id: companyId,
      user_id: session.profile.id,
      scope: SCOPE,
      name: name!,
      is_shared: shared,
      ...definition,
    })
    .select('id')
    .single();

  if (error) {
    if (error.code === '23505') return { error: 'You already have a view with that name.' };
    return describeDbError(error);
  }

  revalidatePath('/orders');
  return { ok: true, message: 'View saved', id: data.id };
}

export async function renameView(id: string, name: string, shared: boolean): Promise<ActionState> {
  const session = await requirePermission('orders.view');
  const trimmed = name.trim();
  if (!trimmed) return { error: 'Give the view a name.' };

  const supabase = await createServerSupabase();
  const { error } = await supabase
    .from('saved_filters')
    .update({ name: trimmed, is_shared: shared && can(session, 'orders.views.share') })
    .eq('id', id)
    .eq('user_id', session.profile.id);

  if (error) {
    if (error.code === '23505') return { error: 'You already have a view with that name.' };
    return describeDbError(error);
  }

  revalidatePath('/orders');
  return { ok: true, message: 'View saved' };
}

export async function deleteView(id: string): Promise<ActionState> {
  const session = await requirePermission('orders.view');
  const supabase = await createServerSupabase();

  const { error } = await supabase
    .from('saved_filters')
    .delete()
    .eq('id', id)
    .eq('user_id', session.profile.id);

  if (error) return describeDbError(error);

  revalidatePath('/orders');
  return { ok: true, message: 'View deleted' };
}
