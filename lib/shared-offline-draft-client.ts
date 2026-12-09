'use client';

import {
  getOfflineDeviceId,
  mergeSharedOfflineDrafts,
  type SharedOfflineDraft,
} from '@/lib/offline-db';

async function readResponse(response: Response): Promise<Record<string, unknown>> {
  const body: unknown = await response.json();
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new Error('The server returned an invalid draft response.');
  }
  const result = body as Record<string, unknown>;
  if (!response.ok) {
    throw new Error(typeof result.error === 'string' ? result.error : 'Unable to update this Draft.');
  }
  return result;
}

function isSharedOfflineDraft(value: unknown): value is SharedOfflineDraft {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const draft = value as Record<string, unknown>;
  return typeof draft.transactionId === 'string' &&
    (draft.type === 'COLD_INWARD' || draft.type === 'COLD_OUTWARD') &&
    !!draft.payload && typeof draft.payload === 'object' && !Array.isArray(draft.payload) &&
    (draft.status === 'DRAFT' || draft.status === 'CONFLICT') &&
    Number.isInteger(draft.revision);
}

async function cacheDraft(userId: string, draft: SharedOfflineDraft): Promise<void> {
  try {
    await mergeSharedOfflineDrafts(userId, [draft], [draft.type]);
  } catch (error) {
    console.error('The Draft was saved on the server, but its local cache could not be refreshed:', error);
  }
  window.dispatchEvent(new Event('offline-transactions-updated'));
}

export async function fetchSharedOfflineDraft(
  transactionId: string,
  expectedType: SharedOfflineDraft['type'],
): Promise<SharedOfflineDraft> {
  const response = await fetch(`/api/offline/drafts/${encodeURIComponent(transactionId)}`, {
    cache: 'no-store',
  });
  const body = await readResponse(response);
  if (!isSharedOfflineDraft(body.draft) || body.draft.type !== expectedType) {
    throw new Error('This Draft is unavailable or has the wrong transaction type.');
  }
  return body.draft;
}

export async function updateSharedOfflineDraft(
  userId: string,
  draft: SharedOfflineDraft,
  payload: Record<string, unknown>,
): Promise<SharedOfflineDraft> {
  const response = await fetch(`/api/offline/drafts/${encodeURIComponent(draft.transactionId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      type: draft.type,
      payload,
      expectedRevision: draft.revision,
      deviceId: getOfflineDeviceId(),
    }),
  });
  const body = await readResponse(response);
  if (!isSharedOfflineDraft(body.draft)) {
    throw new Error('The server did not return the updated Draft.');
  }
  await cacheDraft(userId, body.draft);
  return body.draft;
}

export async function postSharedOfflineDraft(
  userId: string,
  draft: SharedOfflineDraft,
  payload: Record<string, unknown>,
  onDraftUpdated?: (draft: SharedOfflineDraft) => void,
): Promise<void> {
  const updatedDraft = await updateSharedOfflineDraft(userId, draft, payload);
  onDraftUpdated?.(updatedDraft);
  const response = await fetch('/api/offline/sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      transactionId: updatedDraft.transactionId,
      type: updatedDraft.type,
      payload,
      expectedRevision: updatedDraft.revision,
      deviceId: getOfflineDeviceId(),
    }),
  });
  await readResponse(response);
  try {
    await mergeSharedOfflineDrafts(userId, [], [updatedDraft.type], [updatedDraft.transactionId]);
  } catch (error) {
    console.error('The Draft was submitted, but its local status could not be refreshed:', error);
  }
  window.dispatchEvent(new Event('offline-transactions-updated'));
}
