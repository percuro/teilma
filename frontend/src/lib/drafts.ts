/**
 * New expenses waiting on this device: entered without a connection and sent as soon as there is
 * one, each exactly once (lib/outbox.ts). Changes to saved entries are not kept: someone else may
 * have changed them in the meantime.
 */
import { apiFetch, apiRequest } from './api';
import { saysTheSame } from './expense';
import { createOutbox, type Queued } from './outbox';
import type { Entry, ExpenseWrite } from './types';

export type Draft = Queued<ExpenseWrite>;

export const drafts = createOutbox<ExpenseWrite>('app:drafts');

export const findDraft = (id: string): Draft | undefined => drafts.all().find((draft) => draft.id === id);

/**
 * Save a new expense. If the request had arrived before and only its answer got lost, the server
 * says so and returns what it saved then; what was changed here since is saved on top, unless
 * someone else already changed or deleted the entry.
 */
export async function sendExpense(groupId: number, body: ExpenseWrite, key: string, signal?: AbortSignal): Promise<Entry> {
  const { data, response } = await apiRequest<Entry>(`/v1/groups/${groupId}/expenses`, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'Idempotency-Key': key },
    signal,
  });
  if (response.headers.get('Idempotent-Replayed') !== 'true') return data;
  if (data.version !== 1 || data.deleted_at || saysTheSame(data, body, body.date)) return data;
  return apiFetch<Entry>(`/v1/groups/${groupId}/expenses/${data.id}`, {
    method: 'PUT',
    body: JSON.stringify({ ...body, version: data.version }),
    signal,
  });
}
