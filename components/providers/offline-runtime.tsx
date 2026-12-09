'use client';

import { useSession } from 'next-auth/react';
import { useCallback, useEffect, useState } from 'react';
import {
  countSavedDrafts,
  countPendingTransactions,
  saveOfflineBootstrapData,
  saveAuthSnapshot,
} from '@/lib/offline-db';
import { syncOfflineDrafts } from '@/lib/offline-draft-sync';
import { isExplicitlyLoggedOut } from '@/lib/offline-auth-state';
import { useConnectivityStatus } from './use-connectivity-status';

export default function OfflineRuntime() {
  const { data: session, status } = useSession();
  const isColdUser = (session?.user as { storagePlan?: string } | undefined)?.storagePlan === 'COLD';
  const online = useConnectivityStatus();
  const [pendingCount, setPendingCount] = useState(0);
  const [draftCount, setDraftCount] = useState(0);
  const [offlineStorageAvailable, setOfflineStorageAvailable] = useState(true);
  const [offlineDataError, setOfflineDataError] = useState<string>();

  const refreshPendingCount = useCallback(async () => {
    const userId = session?.user?.id;
    if (!userId) {
      setPendingCount(0);
      setDraftCount(0);
      return;
    }

    try {
      const [pending, drafts] = await Promise.all([
        countPendingTransactions(userId),
        countSavedDrafts(userId),
      ]);
      setPendingCount(pending);
      setDraftCount(drafts);
      setOfflineStorageAvailable(true);
    } catch (error) {
      console.error('Unable to read pending offline transactions:', error);
      setOfflineStorageAvailable(false);
    }
  }, [session?.user?.id]);

  useEffect(() => {
    const isOfflineRoute = typeof window !== 'undefined' && window.location.pathname === '/offline';
    if (!isColdUser && !isOfflineRoute) {
      return;
    }

    const requestPersistentStorage = async () => {
      if (!navigator.storage?.persisted || !navigator.storage.persist) return;
      try {
        if (await navigator.storage.persisted()) return;
        const granted = await navigator.storage.persist();
        if (!granted) {
          console.warn('The browser did not grant persistent storage; it may clear offline data under storage pressure.');
        }
      } catch (error) {
        console.warn('Unable to request persistent storage for offline data:', error);
      }
    };

    if (window.isSecureContext) void requestPersistentStorage();

    if (!('serviceWorker' in navigator)) {
      window.setTimeout(() => setOfflineStorageAvailable(false), 0);
      return;
    }

    if (!window.isSecureContext) {
      window.setTimeout(() => setOfflineStorageAvailable(false), 0);
      return;
    }

    let active = true;
    let cacheRetryTimeoutId: number | undefined;
    let cacheRetryDelay = 2_000;
    let offlineShellCached = false;

    const scheduleShellCacheRetry = (cacheFn: () => void) => {
      if (!active || offlineShellCached || cacheRetryTimeoutId !== undefined || !navigator.onLine) {
        return;
      }
      cacheRetryTimeoutId = window.setTimeout(() => {
        cacheRetryTimeoutId = undefined;
        cacheFn();
      }, cacheRetryDelay);
      cacheRetryDelay = Math.min(cacheRetryDelay * 2, 30_000);
    };

    const cacheCurrentAppShell = () => {
      if (!active || !navigator.serviceWorker.controller || !navigator.onLine) return;

      const channel = new MessageChannel();
      channel.port1.onmessage = (event) => {
        if (!active) return;
        const results = Array.isArray(event.data?.results)
          ? (event.data.results as Array<{ url?: string; cached?: boolean }>)
          : [];
        const offlineResult = results.find((entry) => entry.url === '/offline');
        if (offlineResult?.cached) {
          offlineShellCached = true;
          cacheRetryDelay = 2_000;
        } else {
          scheduleShellCacheRetry(cacheCurrentAppShell);
        }
      };
      navigator.serviceWorker.controller.postMessage(
        { type: 'CACHE_APP_SHELL', urls: [window.location.pathname] },
        [channel.port2],
      );
    };

    const handleOnlineShellSync = () => {
      if (!offlineShellCached) cacheCurrentAppShell();
    };

    navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' })
      .then(async (registration) => {
        if (!active) return;
        void registration.update().catch(() => undefined);
        await navigator.serviceWorker.ready;
        if (!active) return;

        cacheCurrentAppShell();
        navigator.serviceWorker.addEventListener('controllerchange', cacheCurrentAppShell);
        window.addEventListener('online', handleOnlineShellSync);
      })
      .catch((error) => {
        console.error('Unable to register the offline service worker:', error);
        if (active) setOfflineStorageAvailable(false);
      });

    return () => {
      active = false;
      if (cacheRetryTimeoutId !== undefined) window.clearTimeout(cacheRetryTimeoutId);
      navigator.serviceWorker.removeEventListener('controllerchange', cacheCurrentAppShell);
      window.removeEventListener('online', handleOnlineShellSync);
    };
  }, [isColdUser]);

  useEffect(() => {
    if (status !== 'authenticated' || !isColdUser || !session?.user?.id || !session.expires || isExplicitlyLoggedOut()) return;

    const user = session.user as typeof session.user & {
      isStaff?: boolean;
      permissions?: Record<string, Record<string, boolean>>;
      assignedWarehouseIds?: string[];
      wspPermissions?: Record<string, unknown>;
    };
    const snapshot = {
      userId: user.id,
      email: user.email,
      fullName: user.fullName,
      role: user.role,
      storagePlan: user.storagePlan,
      isStaff: user.isStaff,
      permissions: user.permissions,
      assignedWarehouseIds: user.assignedWarehouseIds,
      wspPermissions: user.wspPermissions,
      expiresAt: session.expires,
      updatedAt: new Date().toISOString(),
    };

    let active = true;
    let retryTimeoutId: number | undefined;
    let retryDelay = 1_000;

    const saveSnapshot = async () => {
      try {
        await saveAuthSnapshot(snapshot);
        if (!active) return;
        setOfflineStorageAvailable(true);
        window.dispatchEvent(new Event('offline-workspace-data-updated'));
        retryDelay = 1_000;
      } catch (error) {
        if (!active) return;
        console.error('Unable to save the offline authorization snapshot:', error);
        setOfflineStorageAvailable(false);
        retryTimeoutId = window.setTimeout(saveSnapshot, retryDelay);
        retryDelay = Math.min(retryDelay * 2, 30_000);
      }
    };

    void saveSnapshot();
    return () => {
      active = false;
      if (retryTimeoutId !== undefined) window.clearTimeout(retryTimeoutId);
    };
  }, [isColdUser, session, status]);

  useEffect(() => {
    const userId = session?.user?.id;
    if (status !== 'authenticated' || !isColdUser || !userId || !online || isExplicitlyLoggedOut()) return;
    const authenticatedUserId = userId;

    const controller = new AbortController();
    let active = true;
    let retryTimeoutId: number | undefined;
    let retryDelay = 1_000;

    async function prepareOfflineData() {
      try {
        const response = await fetch('/api/offline/bootstrap', {
          cache: 'no-store',
          signal: controller.signal,
        });
        if (!response.ok) {
          if (response.status === 403) {
            setOfflineDataError('Your account does not have permission to prepare offline transaction data.');
            return;
          }
          if (response.status >= 500) {
            console.warn(`Offline data download temporarily unavailable (${response.status}).`);
            setOfflineDataError(`Offline data download failed (${response.status}).`);
            setOfflineStorageAvailable(true);
            retryTimeoutId = window.setTimeout(() => {
              if (active) void prepareOfflineData();
            }, retryDelay);
            retryDelay = Math.min(retryDelay * 2, 30_000);
            return;
          }
          throw new Error(`Offline data download failed (${response.status}).`);
        }

        const data = await response.json();
        if (data.userId !== authenticatedUserId) {
          throw new Error('Offline data belongs to a different authenticated user.');
        }
        for (const kind of ['warehouses', 'clients', 'commodities', 'inwards'] as const) {
          if (!Array.isArray(data[kind])) {
            throw new Error(`Offline data response is missing ${kind}.`);
          }
        }
        if (data.outwardStock !== undefined && !Array.isArray(data.outwardStock)) {
          throw new Error('Offline data response is missing outward stock.');
        }

        await saveOfflineBootstrapData(authenticatedUserId, {
          warehouses: data.warehouses,
          clients: data.clients,
          commodities: data.commodities,
          inwards: data.inwards,
          outwardStock: data.outwardStock || [],
        });
        if (!active) return;
        setOfflineStorageAvailable(true);
        setOfflineDataError(undefined);
        window.dispatchEvent(new Event('offline-workspace-data-updated'));
        retryDelay = 1_000;
      } catch (error) {
        if (controller.signal.aborted || !active) return;
        if (error instanceof TypeError) {
          setOfflineDataError(undefined);
          setOfflineStorageAvailable(true);
        } else {
          console.error('Unable to download authorized offline data:', error);
          setOfflineDataError(error instanceof Error ? error.message : 'Offline data download failed.');
          setOfflineStorageAvailable(false);
        }
        retryTimeoutId = window.setTimeout(() => {
          if (active) void prepareOfflineData();
        }, retryDelay);
        retryDelay = Math.min(retryDelay * 2, 30_000);
      }
    }

    const refreshOfflineData = () => {
      if (!active || !online || !navigator.onLine) return;
      if (retryTimeoutId !== undefined) window.clearTimeout(retryTimeoutId);
      retryTimeoutId = undefined;
      retryDelay = 1_000;
      setOfflineDataError(undefined);
      void prepareOfflineData();
    };

    window.addEventListener('offline-data-refresh-requested', refreshOfflineData);
    void prepareOfflineData();
    return () => {
      active = false;
      controller.abort();
      if (retryTimeoutId !== undefined) window.clearTimeout(retryTimeoutId);
      window.removeEventListener('offline-data-refresh-requested', refreshOfflineData);
    };
  }, [isColdUser, online, session?.user?.id, status]);

  useEffect(() => {
    const userId = session?.user?.id;
    if (status !== 'authenticated' || !isColdUser || !userId || !online || isExplicitlyLoggedOut()) return;

    let active = true;
    let retryTimeoutId: number | undefined;
    let retryDelay = 1_000;

    const scheduleRetry = () => {
      if (!active || !online || !navigator.onLine || retryTimeoutId !== undefined) return;
      retryTimeoutId = window.setTimeout(() => {
        retryTimeoutId = undefined;
        void sync();
      }, retryDelay);
      retryDelay = Math.min(retryDelay * 2, 30_000);
    };

    const sync = async () => {
      if (!active || !online || !navigator.onLine) return;
      try {
        await syncOfflineDrafts(userId);
        retryDelay = 1_000;
      } catch (error) {
        console.error('Unable to synchronize shared offline drafts:', error);
        scheduleRetry();
      }
    };

    const wakeSync = () => {
      if (!online || !navigator.onLine) return;
      if (retryTimeoutId !== undefined) {
        window.clearTimeout(retryTimeoutId);
        retryTimeoutId = undefined;
      }
      void sync();
    };
    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') wakeSync();
    };
    const pauseRetry = () => {
      if (retryTimeoutId !== undefined) {
        window.clearTimeout(retryTimeoutId);
        retryTimeoutId = undefined;
      }
    };
    const timeoutId = window.setTimeout(wakeSync, 0);
    const intervalId = window.setInterval(sync, 30_000);
    window.addEventListener('online', wakeSync);
    window.addEventListener('offline', pauseRetry);
    window.addEventListener('focus', wakeSync);
    window.addEventListener('pageshow', wakeSync);
    window.addEventListener('offline-draft-sync-requested', wakeSync);
    document.addEventListener('visibilitychange', refreshWhenVisible);
    return () => {
      active = false;
      window.clearTimeout(timeoutId);
      window.clearInterval(intervalId);
      pauseRetry();
      window.removeEventListener('online', wakeSync);
      window.removeEventListener('offline', pauseRetry);
      window.removeEventListener('focus', wakeSync);
      window.removeEventListener('pageshow', wakeSync);
      window.removeEventListener('offline-draft-sync-requested', wakeSync);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
    };
  }, [isColdUser, online, session?.user?.id, status]);

  useEffect(() => {
    if (!isColdUser) return;
    const startupTimeout = window.setTimeout(() => void refreshPendingCount(), 0);
    const intervalId = window.setInterval(() => void refreshPendingCount(), 5000);
    window.addEventListener('offline-transactions-updated', refreshPendingCount);
    return () => {
      window.clearTimeout(startupTimeout);
      window.clearInterval(intervalId);
      window.removeEventListener('offline-transactions-updated', refreshPendingCount);
    };
  }, [isColdUser, refreshPendingCount]);

  if (!isColdUser) {
    return null;
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className={`fixed bottom-3 right-3 z-[100] flex items-center gap-2 rounded-full px-3 py-2 text-xs font-semibold shadow-lg ${
        online ? 'bg-emerald-700 text-white' : 'bg-amber-700 text-white'
      }`}
    >
      <span className={`h-2 w-2 rounded-full ${online ? 'bg-emerald-200' : 'bg-amber-200'}`} />
      <span>{online ? 'Online' : 'Offline'}</span>
      {pendingCount > 0 && <span>· {pendingCount} pending</span>}
      {!offlineStorageAvailable && <span>· Offline storage unavailable</span>}
      {offlineDataError && <span>· Offline data not ready</span>}
      {status === 'authenticated' && session?.user?.id && !isExplicitlyLoggedOut() && (!online || pendingCount > 0 || draftCount > 0) && (
        <a href="/offline" className="underline underline-offset-2">
          {online ? 'Review drafts' : 'Open offline workspace'}
        </a>
      )}
    </div>
  );
}
