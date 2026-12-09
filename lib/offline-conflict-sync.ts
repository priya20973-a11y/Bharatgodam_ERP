import {
  deleteConflictResolution,
  getOfflineConflictResolutions,
  updateConflictResolution,
  type OfflineConflictResolution,
} from '@/lib/offline-db';

const activeSyncs = new Map<string, Promise<void>>();

async function submitResolution(entry: OfflineConflictResolution): Promise<void> {
  const response = await fetch(`/api/offline/conflicts/${encodeURIComponent(entry.groupId)}/resolve`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    cache: 'no-store',
    credentials: 'same-origin',
    body: JSON.stringify({
      requestId: entry.requestId,
      expectedVersion: entry.expectedVersion,
      action: entry.action,
      newLotNo: entry.newLotNo,
      targetDraftId: entry.targetDraftId,
      targetLineIndex: entry.targetLineIndex,
      confirmDifferences: entry.confirmDifferences,
      deviceId: entry.deviceId,
    }),
  });
  let result: { error?: string; success?: boolean };
  try {
    result = await response.json() as { error?: string; success?: boolean };
  } catch {
    throw new Error(`Conflict resolution returned an invalid response (${response.status}).`);
  }
  if (!response.ok || !result.success) {
    throw new Error(result.error || `Conflict resolution failed (${response.status}).`);
  }
}

async function syncResolutions(userId: string): Promise<void> {
  const resolutions = (await getOfflineConflictResolutions(userId))
    .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  const now = Date.now();
  for (const entry of resolutions) {
    if (entry.status === 'SYNCING' && now - new Date(entry.updatedAt).getTime() < 5 * 60_000) {
      continue;
    }
    if (new Date(entry.nextAttemptAt).getTime() > now) continue;

    await updateConflictResolution(entry.requestId, { status: 'SYNCING', lastError: undefined });
    try {
      await submitResolution(entry);
      await deleteConflictResolution(entry.requestId);
      window.dispatchEvent(new Event('offline-draft-sync-requested'));
    } catch (error) {
      const attempts = entry.attempts + 1;
      const message = error instanceof Error ? error.message : 'Conflict resolution failed.';
      await updateConflictResolution(entry.requestId, {
        status: 'FAILED',
        lastError: message,
        attempts,
        nextAttemptAt: new Date(Date.now() + Math.min(60_000, 1_000 * (2 ** Math.min(attempts - 1, 6)))).toISOString(),
      });
      console.error(`Unable to synchronize Lot No. conflict resolution ${entry.requestId}:`, error);
      break;
    }
  }
}

export function syncOfflineConflictResolutions(userId: string): Promise<void> {
  const existing = activeSyncs.get(userId);
  if (existing) return existing;
  const sync = syncResolutions(userId).finally(() => {
    if (activeSyncs.get(userId) === sync) activeSyncs.delete(userId);
  });
  activeSyncs.set(userId, sync);
  return sync;
}

export async function retryConflictResolution(entry: OfflineConflictResolution): Promise<void> {
  await updateConflictResolution(entry.requestId, {
    status: 'PENDING',
    lastError: undefined,
    nextAttemptAt: new Date().toISOString(),
  });
  window.dispatchEvent(new Event('offline-draft-sync-requested'));
}
