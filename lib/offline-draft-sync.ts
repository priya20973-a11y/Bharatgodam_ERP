import {
  getOfflineTransactions,
  getOfflineDeviceId,
  markOfflineDraftDeleted,
  mergeSharedOfflineDrafts,
  updateOfflineTransaction,
  type OfflineTransaction,
  type SharedOfflinePendingState,
  type SharedOfflineDraft,
} from '@/lib/offline-db';

interface DraftListResponse {
  allowedTypes?: OfflineTransaction['type'][];
  drafts?: SharedOfflineDraft[];
  pendingSyncStates?: SharedOfflinePendingState[];
  submittedTransactionIds?: string[];
  deletedTransactionIds?: string[];
  error?: string;
}

interface DraftMutationResponse {
  success?: boolean;
  draft?: SharedOfflineDraft;
  error?: string;
}

const activeSyncs = new Map<string, Promise<void>>();

class DraftSyncHttpError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

async function readJson<T>(response: Response): Promise<T> {
  try {
    return await response.json() as T;
  } catch {
    throw new DraftSyncHttpError(
      `The draft server returned an invalid response (${response.status}).`,
      response.status,
    );
  }
}

function isRetryableSyncError(error: unknown): boolean {
  return error instanceof TypeError || (
    error instanceof DraftSyncHttpError &&
    (error.status === 408 || error.status === 425 || error.status === 429 || error.status >= 500)
  );
}

function waitForRetry(delay: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, delay));
}

function getWarehouseId(entry: OfflineTransaction): string {
  const payload = entry.payload as Record<string, unknown>;
  const common = payload.common && typeof payload.common === 'object'
    ? payload.common as Record<string, unknown>
    : {};
  const items = Array.isArray(payload.items) ? payload.items : [];
  const firstItem = items[0] && typeof items[0] === 'object'
    ? items[0] as Record<string, unknown>
    : {};
  return String(
    entry.warehouseId ||
    common.warehouseId ||
    payload.warehouseId ||
    firstItem.warehouseId ||
    '',
  );
}

async function deleteSharedDraft(entry: OfflineTransaction): Promise<void> {
  const response = await fetch('/api/offline/drafts', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    cache: 'no-store',
    credentials: 'same-origin',
    body: JSON.stringify({
      transactionId: entry.transactionId,
      type: entry.type,
      deviceId: entry.deviceId || getOfflineDeviceId(),
    }),
  });
  if (response.status === 404) return;
  const result = await readJson<DraftMutationResponse>(response);
  if (!response.ok || !result.success) {
    throw new DraftSyncHttpError(
      result.error || `Draft deletion failed (${response.status}).`,
      response.status,
    );
  }
}

async function uploadDraft(entry: OfflineTransaction): Promise<SharedOfflineDraft> {
  const response = await fetch('/api/offline/drafts', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    cache: 'no-store',
    credentials: 'same-origin',
    body: JSON.stringify({
      transactionId: entry.transactionId,
      type: entry.type,
      payload: entry.payload,
      deviceId: entry.deviceId,
      ...(entry.serverRevision === undefined ? {} : { expectedRevision: entry.serverRevision }),
    }),
  });
  const result = await readJson<DraftMutationResponse>(response);
  if (!response.ok || !result.success || !result.draft) {
    throw new DraftSyncHttpError(
      result.error || `Draft upload failed (${response.status}).`,
      response.status,
    );
  }
  return result.draft;
}

async function refreshSharedDrafts(userId: string): Promise<void> {
  const response = await fetch('/api/offline/drafts', {
    cache: 'no-store',
    credentials: 'same-origin',
  });
  const result = await readJson<DraftListResponse>(response);
  if (
    !response.ok ||
    !Array.isArray(result.drafts) ||
    !Array.isArray(result.allowedTypes) ||
    !Array.isArray(result.submittedTransactionIds) ||
    !Array.isArray(result.pendingSyncStates) ||
    !Array.isArray(result.deletedTransactionIds)
  ) {
    throw new DraftSyncHttpError(
      result.error || `Shared draft refresh failed (${response.status}).`,
      response.status,
    );
  }
  await mergeSharedOfflineDrafts(
    userId,
    result.drafts,
    result.allowedTypes,
    result.submittedTransactionIds,
    result.pendingSyncStates,
    result.deletedTransactionIds,
  );
}

function metadataForEntry(entry: OfflineTransaction) {
  if (entry.remotePendingOnly || entry.serverSubmitted) return undefined;
  const status = entry.deleted || entry.draftSyncState === 'DELETE_PENDING'
    ? 'DELETED'
    : entry.draftSyncState === 'FAILED'
      ? 'FAILED'
      : entry.draftSyncState === 'SYNCING'
        ? 'SYNCING'
        : 'PENDING';
  return {
    transactionId: entry.transactionId,
    type: entry.type,
    status,
    deviceId: entry.deviceId || getOfflineDeviceId(),
    warehouseId: getWarehouseId(entry),
  };
}

async function publishDraftMetadata(entries: OfflineTransaction[]): Promise<void> {
  const states = entries
    .filter((entry) =>
      (entry.status === 'DRAFT' && entry.draftSyncState !== 'SYNCED') ||
      entry.deleted === true ||
      entry.draftSyncState === 'DELETE_PENDING',
    )
    .map(metadataForEntry)
    .filter((state): state is NonNullable<typeof state> => Boolean(state));
  if (states.length === 0) return;

  for (let index = 0; index < states.length; index += 200) {
    const response = await fetch('/api/offline/drafts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      cache: 'no-store',
      credentials: 'same-origin',
      body: JSON.stringify({ states: states.slice(index, index + 200) }),
    });
    const result = await readJson<DraftMutationResponse>(response);
    if (!response.ok || !result.success) {
      throw new DraftSyncHttpError(
        result.error || `Draft metadata sync failed (${response.status}).`,
        response.status,
      );
    }
  }
}

interface SyncOptions {
  uploadPayloads?: boolean;
  transactionId?: string;
}

async function syncDraftsForUser(userId: string, options: SyncOptions): Promise<void> {
  if (!navigator.onLine) return;
  const entries = (await getOfflineTransactions(userId))
    .sort((left, right) => left.createdAt.localeCompare(right.createdAt));

  for (const entry of entries) {
    if (entry.deleted && entry.draftSyncState === 'DELETE_PENDING') {
      try {
        await deleteSharedDraft(entry);
        await updateOfflineTransaction(entry.transactionId, {
          draftSyncState: 'SYNCED',
          draftSyncError: undefined,
          isDeleted: true,
        });
      } catch (error) {
        console.error(`Unable to delete shared offline draft ${entry.transactionId}:`, error);
      }
    }
  }

  const currentEntries = await getOfflineTransactions(userId);
  await publishDraftMetadata(currentEntries);

  if (options.uploadPayloads) {
    const uploadCandidates = currentEntries.filter((entry) =>
      entry.status === 'DRAFT' &&
      !entry.deleted &&
      !entry.serverSubmitted &&
      !entry.remotePendingOnly &&
      entry.draftSyncState !== 'SYNCED' &&
      (!options.transactionId || entry.transactionId === options.transactionId),
    );

    for (const entry of uploadCandidates) {
      await updateOfflineTransaction(entry.transactionId, {
        draftSyncState: 'SYNCING',
        draftSyncError: undefined,
      });

      try {
        await publishDraftMetadata([{
          ...entry,
          draftSyncState: 'SYNCING',
        }]);
        const saved = await uploadDraft(entry);
        await updateOfflineTransaction(entry.transactionId, {
          draftSyncState: 'SYNCED',
          draftSyncError: undefined,
          serverRevision: saved.revision,
          serverStatus: saved.status,
          conflictGroupIds: saved.conflictGroupIds || [],
          lotEntries: saved.lotEntries || [],
          createdByDevice: saved.createdByDevice,
          updatedByDevice: saved.updatedByDevice,
          remotePendingOnly: false,
          attempts: 0,
          nextAttemptAt: new Date().toISOString(),
        });
      } catch (error) {
        const attempts = entry.attempts + 1;
        const message = error instanceof Error ? error.message : 'Draft upload failed.';
        await updateOfflineTransaction(entry.transactionId, {
          draftSyncState: 'FAILED',
          draftSyncError: message,
          attempts,
          nextAttemptAt: new Date(
            Date.now() + Math.min(60_000, 1_000 * (2 ** Math.min(attempts - 1, 6))),
          ).toISOString(),
        });
        await publishDraftMetadata([{
          ...entry,
          draftSyncState: 'FAILED',
        }]);
        console.error(`Unable to upload shared offline draft ${entry.transactionId}:`, error);
      }
    }
  }

  await refreshSharedDrafts(userId);
  window.dispatchEvent(new Event('offline-transactions-updated'));
}

async function syncDraftsWithRetry(userId: string, options: SyncOptions): Promise<void> {
  const retryDelays = [500, 1_500];
  for (let attempt = 0; ; attempt += 1) {
    try {
      await syncDraftsForUser(userId, options);
      return;
    } catch (error) {
      if (
        !navigator.onLine ||
        attempt >= retryDelays.length ||
        !isRetryableSyncError(error)
      ) {
        throw error;
      }
      await waitForRetry(retryDelays[attempt]);
    }
  }
}

export async function syncOfflineDrafts(
  userId: string,
  options: SyncOptions = {},
): Promise<void> {
  const existingSync = activeSyncs.get(userId);
  if (existingSync && !options.uploadPayloads) {
    await existingSync;
    return;
  }

  const sync = existingSync
    ? existingSync.catch(() => undefined).then(() => syncDraftsWithRetry(userId, options))
    : syncDraftsWithRetry(userId, options);
  activeSyncs.set(userId, sync);
  try {
    await sync;
  } finally {
    if (activeSyncs.get(userId) === sync) activeSyncs.delete(userId);
  }
}

export async function removeOfflineDraft(entry: OfflineTransaction): Promise<void> {
  await markOfflineDraftDeleted(entry.transactionId);
  if (navigator.onLine) {
    try {
      await deleteSharedDraft(entry);
      await updateOfflineTransaction(entry.transactionId, {
        draftSyncState: 'SYNCED',
        draftSyncError: undefined,
        isDeleted: true,
      });
    } catch (error) {
      window.dispatchEvent(new Event('offline-draft-sync-requested'));
      window.dispatchEvent(new Event('offline-transactions-updated'));
      throw error;
    }
  } else {
    window.dispatchEvent(new Event('offline-draft-sync-requested'));
  }
  window.dispatchEvent(new Event('offline-transactions-updated'));
}

export async function retryOfflineDraftSync(entry: OfflineTransaction): Promise<void> {
  if (!navigator.onLine) {
    throw new Error('Reconnect before retrying Draft synchronization.');
  }
  await updateOfflineTransaction(entry.transactionId, {
    draftSyncState: 'PENDING_SYNC',
    draftSyncError: undefined,
    nextAttemptAt: new Date().toISOString(),
  });
  await syncOfflineDrafts(entry.userId, {
    uploadPayloads: true,
    transactionId: entry.transactionId,
  });
  window.dispatchEvent(new Event('offline-transactions-updated'));
}
