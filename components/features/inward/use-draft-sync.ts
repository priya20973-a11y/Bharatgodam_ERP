'use client';

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'react-hot-toast';
import { useConnectivityStatus } from '@/components/providers/use-connectivity-status';
import {
  getOfflineConflictResolutions,
  getOfflineDeviceId,
  getOfflineTransactions,
  mergeSharedOfflineDrafts,
  type OfflineDraftSyncCounts,
  type SharedOfflinePendingState,
  type SharedOfflineDraft,
  type OfflineTransaction,
  type OfflineConflictResolution,
} from '@/lib/offline-db';
import { syncOfflineConflictResolutions } from '@/lib/offline-conflict-sync';
import { retryOfflineDraftSync, syncOfflineDrafts } from '@/lib/offline-draft-sync';

export interface ColdInwardConflictGroup {
  _id: string;
  lotNo: string;
  version: number;
  status: 'OPEN' | 'RESOLVED';
  members: Array<{
    transactionId: string;
    lineIndex: number;
    version: number;
    clientId: string;
    clientName: string;
    commodityId: string;
    lotNo: string;
    commodity: string;
    variety: string;
    warehouse: string;
    deviceId: string;
    createdAt: string;
    quantityKg: number;
    bags: number;
    grade: string;
    mergeFields: Record<string, unknown>;
    stacks: Array<{
      chamber: string;
      floor: string;
      stack: string;
      quantityKg: number;
      bags: number;
    }>;
  }>;
  resolvedByName?: string;
  resolvedByDevice?: string;
  resolvedAt?: string;
}

interface DraftListResponse {
  allowedTypes?: OfflineTransaction['type'][];
  drafts?: SharedOfflineDraft[];
  pendingSyncStates?: SharedOfflinePendingState[];
  submittedTransactionIds?: string[];
  deletedTransactionIds?: string[];
  conflicts?: ColdInwardConflictGroup[];
  resolvedConflicts?: ColdInwardConflictGroup[];
  countsByType?: Partial<Record<OfflineTransaction['type'], OfflineDraftSyncCounts>>;
}

function isNetworkFailure(error: unknown): boolean {
  return error instanceof TypeError;
}

async function fetchSharedDraftSnapshot(url: string): Promise<DraftListResponse> {
  const response = await fetch(url, {
    cache: 'no-store',
    credentials: 'same-origin',
  });
  const result = await response.json() as DraftListResponse;
  if (
    !response.ok ||
    !Array.isArray(result.allowedTypes) ||
    !Array.isArray(result.drafts) ||
    !Array.isArray(result.pendingSyncStates) ||
    !Array.isArray(result.submittedTransactionIds) ||
    !Array.isArray(result.deletedTransactionIds)
  ) {
    throw new Error(`Shared draft refresh failed (${response.status}).`);
  }
  return result;
}

async function reconcileSharedDraftSnapshot(
  userId: string,
  snapshot: DraftListResponse,
): Promise<void> {
  await mergeSharedOfflineDrafts(
    userId,
    snapshot.drafts || [],
    snapshot.allowedTypes || [],
    snapshot.submittedTransactionIds || [],
    snapshot.pendingSyncStates || [],
    snapshot.deletedTransactionIds || [],
  );
}

export function useDraftSync(userId?: string, warehouseId?: string) {
  const connected = useConnectivityStatus();
  const [transactions, setTransactions] = useState<OfflineTransaction[]>([]);
  const [resolutions, setResolutions] = useState<OfflineConflictResolution[]>([]);
  const [conflicts, setConflicts] = useState<ColdInwardConflictGroup[]>([]);
  const [online, setOnline] = useState(true);
  const [isSyncing, setIsSyncing] = useState(false);
  const [sharedCounts, setSharedCounts] = useState<OfflineDraftSyncCounts>();

  const getDraftListUrl = useCallback(() => {
    const query = warehouseId
      ? `?warehouseId=${encodeURIComponent(warehouseId)}`
      : '';
    return `/api/offline/drafts${query}`;
  }, [warehouseId]);

  const refresh = useCallback(async (sync = false) => {
    if (!userId) {
      setTransactions([]);
      setConflicts([]);
      setSharedCounts(undefined);
      return;
    }

    setOnline(connected);
    if (sync && connected) {
      setIsSyncing(true);
      try {
        await syncOfflineDrafts(userId);
        await syncOfflineConflictResolutions(userId);
      } catch (error) {
        if (isNetworkFailure(error)) setOnline(false);
        else console.error('Unable to synchronize inward Drafts:', error);
      } finally {
        setIsSyncing(false);
      }
    }

    try {
      const [localEntries, localResolutions] = await Promise.all([
        getOfflineTransactions(userId),
        getOfflineConflictResolutions(userId),
      ]);
      setTransactions(localEntries.filter((entry) => entry.type === 'COLD_INWARD'));
      setResolutions(localResolutions);
      if (!connected) return;

      const result = await fetchSharedDraftSnapshot(getDraftListUrl());
      await reconcileSharedDraftSnapshot(userId, result);
      const reconciledEntries = await getOfflineTransactions(userId);
      setTransactions(reconciledEntries.filter((entry) => entry.type === 'COLD_INWARD'));
      setConflicts(result.conflicts || []);
      setSharedCounts(result.countsByType?.COLD_INWARD);
      window.localStorage.setItem(
        `bharatgodam-offline-conflicts:${userId}`,
        JSON.stringify(result.conflicts || []),
      );
    } catch (error) {
      if (isNetworkFailure(error)) setOnline(false);
      else console.error('Unable to refresh inward Drafts:', error);
    }
  }, [connected, getDraftListUrl, userId]);

  useEffect(() => {
    if (!userId) return;

    let firstSnapshotLoaded = false;
    let previousIds = new Set<string>();
    let previousResolved = new Set<string>();
    let refreshRunning = false;
    let refreshQueued = false;
    let syncQueued = false;
    const deviceId = getOfflineDeviceId();
    let cachedConflictTimeout: number | undefined;
    try {
      const cachedConflicts = window.localStorage.getItem(`bharatgodam-offline-conflicts:${userId}`);
      if (cachedConflicts) {
        const parsed = JSON.parse(cachedConflicts) as ColdInwardConflictGroup[];
        if (Array.isArray(parsed)) {
          cachedConflictTimeout = window.setTimeout(() => setConflicts(parsed), 0);
        }
      }
    } catch (error) {
      console.error('Unable to read the cached Lot No. conflicts:', error);
    }
    const refreshIfIdle = async (sync: boolean) => {
      if (refreshRunning) {
        refreshQueued = true;
        syncQueued = syncQueued || sync;
        return;
      }
      refreshRunning = true;
      let shouldSync = sync;
      try {
        do {
          refreshQueued = false;
          if (shouldSync && connected) {
            setIsSyncing(true);
            try {
              await syncOfflineDrafts(userId);
              await syncOfflineConflictResolutions(userId);
            } catch (error) {
              if (isNetworkFailure(error)) setOnline(false);
              else console.error('Unable to synchronize inward Drafts:', error);
            }
          }
          shouldSync = false;

          const [localEntries, localResolutions] = await Promise.all([
            getOfflineTransactions(userId),
            getOfflineConflictResolutions(userId),
          ]);
          setTransactions(localEntries.filter((entry) => entry.type === 'COLD_INWARD'));
          setResolutions(localResolutions);
          setOnline(connected);
          if (connected) {
            const remote = await fetchSharedDraftSnapshot(getDraftListUrl());
            await reconcileSharedDraftSnapshot(userId, remote);
            const reconciledEntries = await getOfflineTransactions(userId);
            const currentIds = new Set([
              ...(remote.drafts || []).map((draft) => draft.transactionId),
              ...(remote.pendingSyncStates || []).map((state) => state.transactionId),
            ]);
            if (firstSnapshotLoaded) {
              for (const draft of remote.drafts || []) {
                if (!previousIds.has(draft.transactionId) && draft.createdByDevice !== deviceId) {
                  toast('New draft added from another device');
                }
              }
              for (const state of remote.pendingSyncStates || []) {
                if (!previousIds.has(state.transactionId) && state.deviceId !== deviceId) {
                  toast('New draft added from another device');
                }
              }
              for (const conflict of remote.resolvedConflicts || []) {
                if (!previousResolved.has(conflict._id)) {
                  toast(`Resolved by ${conflict.resolvedByName || 'another user'} on ${conflict.resolvedByDevice || 'another device'}.`);
                }
              }
            }
            previousIds = currentIds;
            previousResolved = new Set((remote.resolvedConflicts || []).map((conflict) => conflict._id));
            setTransactions(reconciledEntries.filter((entry) => entry.type === 'COLD_INWARD'));
            setConflicts(remote.conflicts || []);
            setSharedCounts(remote.countsByType?.COLD_INWARD);
            window.localStorage.setItem(
              `bharatgodam-offline-conflicts:${userId}`,
              JSON.stringify(remote.conflicts || []),
            );
            firstSnapshotLoaded = true;
          }
          if (refreshQueued) {
            shouldSync = syncQueued;
            syncQueued = false;
          }
        } while (refreshQueued);
      } catch (error) {
        if (isNetworkFailure(error)) setOnline(false);
        else console.error('Unable to refresh inward draft synchronization:', error);
      } finally {
        setIsSyncing(false);
        refreshRunning = false;
      }
    };

    const refreshOnOnline = () => {
      setOnline(connected);
      void refreshIfIdle(connected);
    };
    const refreshOnFocus = () => void refreshIfIdle(true);
    const refreshOnDraftUpdate = () => void refreshIfIdle(false);
    const refreshOnSyncRequest = () => void refreshIfIdle(true);
    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') void refreshIfIdle(true);
    };
    const refreshOnPageShow = () => void refreshIfIdle(true);
    void refreshIfIdle(true);
    const intervalId = window.setInterval(() => void refreshIfIdle(true), 20_000);
    window.addEventListener('online', refreshOnOnline);
    window.addEventListener('offline', refreshOnOnline);
    window.addEventListener('focus', refreshOnFocus);
    window.addEventListener('pageshow', refreshOnPageShow);
    window.addEventListener('offline-transactions-updated', refreshOnDraftUpdate);
    window.addEventListener('offline-draft-sync-requested', refreshOnSyncRequest);
    document.addEventListener('visibilitychange', refreshWhenVisible);
    return () => {
      if (cachedConflictTimeout !== undefined) window.clearTimeout(cachedConflictTimeout);
      window.clearInterval(intervalId);
      window.removeEventListener('online', refreshOnOnline);
      window.removeEventListener('offline', refreshOnOnline);
      window.removeEventListener('focus', refreshOnFocus);
      window.removeEventListener('pageshow', refreshOnPageShow);
      window.removeEventListener('offline-transactions-updated', refreshOnDraftUpdate);
      window.removeEventListener('offline-draft-sync-requested', refreshOnSyncRequest);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
    };
  }, [connected, getDraftListUrl, userId]);

  const retry = useCallback(async (transaction: OfflineTransaction) => {
    await retryOfflineDraftSync(transaction);
    await refresh(true);
  }, [refresh]);

  const syncNow = useCallback(() => refresh(true), [refresh]);

  return { transactions, conflicts, resolutions, online, isSyncing, sharedCounts, refresh, retry, syncNow };
}
